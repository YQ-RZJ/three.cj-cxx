/**
 * @file webwindow.js
 * @brief 宿主侧「窗口 / 输入 / 显示 / 剪贴板」桥（替代 SDL3）
 * @explain[zh-cn]
 *   three.cj 的 wasm 产物是 wasm32-wasi，无法链接 SDL3（见 three.cj-cxx/README_zh.md），
 *   窗口与输入改由宿主 JS 提供：Cangjie 侧 src/_vendor/sdl4cj/sdl/WebWasm.cj 用
 *   `foreign func three_web_*` 声明这里的函数，本文件按 wasm32 C ABI 读写内存。
 *
 *   与 SDL3 的差异（能力有损，Cangjie 侧对应 @attention[wasm]）：
 *   - 窗口是 DOM `<canvas>`，没有原生窗口句柄，`SDL_GetWindowProperties` 返回 0；
 *   - 事件泵不能阻塞：`three_web_event_poll(timeoutMs)` 忽略 timeout 立即返回，
 *     帧节奏由宿主 requestAnimationFrame 驱动；
 *   - 键盘只映射常用键（字母/数字/方向/功能键/修饰键），其余键返回 0；
 *   - 手柄（Gamepad）暂未接入，枚举结果恒为空；
 *   - 剪贴板为异步 API，`get` 返回最近一次已知值（首次为空串）。
 *
 * @explain[en] Host-side window/input/display/clipboard bridge replacing SDL3.
 *
 * 契约（与 WebWasm.cj 的 @C 结构体一一对应）：
 *   WebMsg: kind@0 i64, windowId@8, i1@16, i2@24, i3@32, i4@40,
 *           f1@48 f64, f2@56, f3@64, f4@72, f5@80, ts@88   共 96 字节
 */

"use strict";

/** 中性事件种类（与 Cangjie 侧 WebEventKind 一致） */
const KIND = {
  QUIT: 1,
  WINDOW_SHOWN: 2,
  WINDOW_HIDDEN: 3,
  WINDOW_RESIZED: 4,
  WINDOW_MOVED: 5,
  WINDOW_MINIMIZED: 6,
  WINDOW_MAXIMIZED: 7,
  WINDOW_RESTORED: 8,
  WINDOW_MOUSE_ENTER: 9,
  WINDOW_MOUSE_LEAVE: 10,
  WINDOW_FOCUS_GAINED: 11,
  WINDOW_FOCUS_LOST: 12,
  WINDOW_CLOSE_REQUESTED: 13,
  WINDOW_DESTROYED: 14,
  KEY_DOWN: 20,
  KEY_UP: 21,
  TEXT_INPUT: 22,
  MOUSE_MOTION: 30,
  MOUSE_BUTTON_DOWN: 31,
  MOUSE_BUTTON_UP: 32,
  MOUSE_WHEEL: 33,
  FINGER_DOWN: 40,
  FINGER_UP: 41,
  FINGER_MOTION: 42,
};

/** 窗口命令 op（与 WebWasm.cj 的 WCMD_* 一致） */
const WCMD = {
  SET_TITLE: 1,
  SET_POSITION: 2,
  SET_SIZE: 3,
  SET_RESIZABLE: 4,
  SHOW: 5,
  HIDE: 6,
  RAISE: 7,
  MAXIMIZE: 8,
  MINIMIZE: 9,
  RESTORE: 10,
  SET_MIN_SIZE: 11,
  SET_MAX_SIZE: 12,
  SET_FULLSCREEN: 13,
  SET_BORDERED: 14,
  SET_OPACITY: 15,
  SET_ALWAYS_ON_TOP: 16,
  SET_FOCUSABLE: 17,
  SET_MODAL: 18,
  SET_ASPECT: 19,
  SET_MOUSE_GRAB: 20,
  SET_KEYBOARD_GRAB: 21,
  WARP_MOUSE: 22,
  SET_RELATIVE_MOUSE: 23,
  SET_CURSOR: 24,
  SHOW_CURSOR: 25,
  HIDE_CURSOR: 26,
  DESTROY: 27,
};

/** 窗口查询 op（与 WebWasm.cj 的 WQRY_* 一致） */
const WQRY = {
  SIZE: 1,
  SIZE_IN_PIXELS: 2,
  POSITION: 3,
  MIN_SIZE: 4,
  MAX_SIZE: 5,
  ASPECT: 6,
  OPACITY: 7,
  MOUSE_GRAB: 8,
  KEYBOARD_GRAB: 9,
  DISPLAY_SCALE: 10,
  PIXEL_DENSITY: 11,
  SAFE_AREA: 12,
  PIXEL_FORMAT: 13,
  RELATIVE_MOUSE: 14,
};

/** SDL3 常用键映射：event.code -> [scancode, keycode]（USB HID 用法码 / SDL keycode） */
const KEYMAP = {
  KeyA: [4, 97], KeyB: [5, 98], KeyC: [6, 99], KeyD: [7, 100], KeyE: [8, 101],
  KeyF: [9, 102], KeyG: [10, 103], KeyH: [11, 104], KeyI: [12, 105], KeyJ: [13, 106],
  KeyK: [14, 107], KeyL: [15, 108], KeyM: [16, 109], KeyN: [17, 110], KeyO: [18, 111],
  KeyP: [19, 112], KeyQ: [20, 113], KeyR: [21, 114], KeyS: [22, 115], KeyT: [23, 116],
  KeyU: [24, 117], KeyV: [25, 118], KeyW: [26, 119], KeyX: [27, 120], KeyY: [28, 121],
  KeyZ: [29, 122],
  Digit1: [30, 49], Digit2: [31, 50], Digit3: [32, 51], Digit4: [33, 52], Digit5: [34, 53],
  Digit6: [35, 54], Digit7: [36, 55], Digit8: [37, 56], Digit9: [38, 57], Digit0: [39, 48],
  Enter: [40, 0x40000058], Escape: [41, 0x40000029], Backspace: [42, 0x4000002a],
  Tab: [43, 0x4000002b], Space: [44, 32], Minus: [45, 45], Equal: [46, 61],
  BracketLeft: [47, 91], BracketRight: [48, 93], Backslash: [49, 92], Semicolon: [51, 59],
  Quote: [52, 39], Backquote: [53, 96], Comma: [54, 44], Period: [55, 46], Slash: [56, 47],
  CapsLock: [57, 0x40000039],
  F1: [58, 0x4000003a], F2: [59, 0x4000003b], F3: [60, 0x4000003c], F4: [61, 0x4000003d],
  F5: [62, 0x4000003e], F6: [63, 0x4000003f], F7: [64, 0x40000040], F8: [65, 0x40000041],
  F9: [66, 0x40000042], F10: [67, 0x40000043], F11: [68, 0x40000044], F12: [69, 0x40000045],
  PrintScreen: [70, 0x40000046], ScrollLock: [71, 0x40000047], Pause: [72, 0x40000048],
  Insert: [73, 0x40000049], Home: [74, 0x4000004a], PageUp: [75, 0x4000004b],
  Delete: [76, 0x4000004c], End: [77, 0x4000004d], PageDown: [78, 0x4000004e],
  ArrowRight: [79, 0x4000004f], ArrowLeft: [80, 0x40000050], ArrowDown: [81, 0x40000051],
  ArrowUp: [82, 0x40000052],
  NumLock: [83, 0x40000053], NumpadDivide: [84, 0x40000054], NumpadMultiply: [85, 0x40000055],
  NumpadSubtract: [86, 0x40000056], NumpadAdd: [87, 0x40000057], NumpadEnter: [88, 0x40000058],
  Numpad1: [89, 0x40000059], Numpad2: [90, 0x4000005a], Numpad3: [91, 0x4000005b],
  Numpad4: [92, 0x4000005c], Numpad5: [93, 0x4000005d], Numpad6: [94, 0x4000005e],
  Numpad7: [95, 0x4000005f], Numpad8: [96, 0x40000060], Numpad9: [97, 0x40000061],
  Numpad0: [98, 0x40000062], NumpadDecimal: [99, 0x40000063],
  ControlLeft: [224, 0x400000e0], ShiftLeft: [225, 0x400000e1], AltLeft: [226, 0x400000e2],
  MetaLeft: [227, 0x400000e3], ControlRight: [228, 0x400000e4], ShiftRight: [229, 0x400000e5],
  AltRight: [230, 0x400000e6], MetaRight: [231, 0x400000e7],
};

/** 鼠标按键：浏览器 0/1/2 -> SDL 1/2/3 */
function sdlButton(b) {
  if (b === 0) return 1;
  if (b === 1) return 2;
  if (b === 2) return 3;
  return b + 1;
}

/** 修饰键位掩码（SDL_Keymod：LSHIFT 0x1, RSHIFT 0x2, LCTRL 0x40, RCTRL 0x80, LALT 0x100, RALT 0x200, LGUI 0x400, RGUI 0x800） */
function sdlMod(e) {
  let m = 0;
  if (e.shiftKey) m |= 0x1;
  if (e.ctrlKey) m |= 0x40;
  if (e.altKey) m |= 0x100;
  if (e.metaKey) m |= 0x400;
  return m;
}

/**
 * 创建宿主窗口/输入桥的 import 对象
 * @param {WebAssembly.Memory} memory 引擎 wasm 的线性内存
 * @param {object} [options] { container?: HTMLElement, canvas?: HTMLCanvasElement }
 * @returns {object} 可直接并入 importObject 的对象
 */
function createWebwindowImports(memory, options) {
  const opts = options || {};
  const dv = () => new DataView(memory.buffer);
  const encoder = new TextEncoder();
  const manageCanvasStyle = opts.manageCanvasStyle !== false;

  let nextId = 1;
  const windows = new Map(); // id -> { canvas, title, w, h, x, y, flags, visible, opacity, cursor, ... }
  const events = []; // 待取事件队列（WebMsg 形态的普通对象）
  let clipboardText = "";
  let cursorVisible = true;

  function readCStr(ptr) {
    if (!ptr) return "";
    const u8 = new Uint8Array(memory.buffer);
    let end = ptr;
    while (u8[end] !== 0) end++;
    // 共享内存视图不能直接传给 TextDecoder.decode，先拷贝到非共享缓冲。
    const copy = new Uint8Array(end - ptr);
    copy.set(u8.subarray(ptr, end));
    return new TextDecoder().decode(copy);
  }

  function writeMsg(ptr, m) {
    const d = dv();
    d.setBigInt64(ptr + 0, BigInt(m.kind | 0), true);
    d.setBigInt64(ptr + 8, BigInt(m.windowId | 0), true);
    d.setBigInt64(ptr + 16, BigInt(m.i1 | 0), true);
    d.setBigInt64(ptr + 24, BigInt(m.i2 | 0), true);
    d.setBigInt64(ptr + 32, BigInt(m.i3 | 0), true);
    d.setBigInt64(ptr + 40, BigInt(m.i4 | 0), true);
    d.setFloat64(ptr + 48, m.f1 || 0, true);
    d.setFloat64(ptr + 56, m.f2 || 0, true);
    d.setFloat64(ptr + 64, m.f3 || 0, true);
    d.setFloat64(ptr + 72, m.f4 || 0, true);
    d.setFloat64(ptr + 80, m.f5 || 0, true);
    d.setBigInt64(ptr + 88, BigInt(m.ts || 0), true);
  }

  function nowNs() {
    const perf = typeof performance !== "undefined" ? performance.now() : Date.now();
    return BigInt(Math.round(perf * 1e6));
  }

  function push(ev) {
    ev.ts = ev.ts || nowNs();
    events.push(ev);
    if (events.length > 4096) events.splice(0, events.length - 4096);
  }

  function doc() {
    return typeof document !== "undefined" ? document : null;
  }

  function win(id) {
    return windows.get(Number(id)) || null;
  }

  function applyStyle(w) {
    if (!manageCanvasStyle) return;
    const c = w.canvas;
    if (!c || !c.style) return;
    c.style.position = "absolute";
    c.style.left = w.x + "px";
    c.style.top = w.y + "px";
    c.style.width = w.w + "px";
    c.style.height = w.h + "px";
    c.style.opacity = String(w.opacity);
    c.style.cursor = w.cursor;
    c.style.display = w.visible ? "block" : "none";
    c.style.outline = w.bordered ? "none" : "none";
  }

  function attach(w) {
    const c = w.canvas;
    if (!c || !c.addEventListener) return;
    c.tabIndex = 0;

    const rel = (e) => {
      const r = c.getBoundingClientRect ? c.getBoundingClientRect() : { left: 0, top: 0 };
      // The canvas backing size is the logical ImGui size, while CSS may
      // scale it to fit the viewport. Convert CSS pixels to backing pixels.
      const rectW = r.width || c.clientWidth || w.w || 1;
      const rectH = r.height || c.clientHeight || w.h || 1;
      const scaleX = c.width / rectW;
      const scaleY = c.height / rectH;
      return {
        x: (e.clientX - r.left) * scaleX,
        y: (e.clientY - r.top) * scaleY,
        scaleX,
        scaleY,
      };
    };

    c.addEventListener("keydown", (e) => {
      const map = KEYMAP[e.code];
      push({ kind: KIND.KEY_DOWN, windowId: w.id, i1: map ? map[0] : 0, i2: map ? map[1] : 0, i3: sdlMod(e) });
      if (e.key && e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
        const bytes = encoder.encode(e.key);
        const buf = new Uint8Array(memory.buffer);
        const at = w.textScratch;
        if (at && bytes.length < w.textCap) {
          buf.set(bytes, at);
          buf[at + bytes.length] = 0;
          push({ kind: KIND.TEXT_INPUT, windowId: w.id, i1: bytes.length });
        }
      }
      if (e.preventDefault) e.preventDefault();
    });
    c.addEventListener("keyup", (e) => {
      const map = KEYMAP[e.code];
      push({ kind: KIND.KEY_UP, windowId: w.id, i1: map ? map[0] : 0, i2: map ? map[1] : 0, i3: sdlMod(e) });
      if (e.preventDefault) e.preventDefault();
    });

    let last = { x: 0, y: 0 };
    c.addEventListener("mousemove", (e) => {
      const p = rel(e);
      const dx = p.x - last.x;
      const dy = p.y - last.y;
      last = p;
      if (w.relativeMouse && w.canvas.requestPointerLock) {
        // 相对模式：浏览器只给 movementX/Y
        const mdx = e.movementX === undefined ? dx : e.movementX * p.scaleX;
        const mdy = e.movementY === undefined ? dy : e.movementY * p.scaleY;
        push({ kind: KIND.MOUSE_MOTION, windowId: w.id, i1: e.buttons, f1: p.x, f2: p.y, f3: mdx, f4: mdy });
      } else {
        push({ kind: KIND.MOUSE_MOTION, windowId: w.id, i1: e.buttons, f1: p.x, f2: p.y, f3: dx, f4: dy });
      }
    });
    c.addEventListener("mousedown", (e) => {
      const p = rel(e);
      push({ kind: KIND.MOUSE_BUTTON_DOWN, windowId: w.id, i1: sdlButton(e.button), i2: 1, f1: p.x, f2: p.y });
      if (c.focus) c.focus();
    });
    c.addEventListener("mouseup", (e) => {
      const p = rel(e);
      push({ kind: KIND.MOUSE_BUTTON_UP, windowId: w.id, i1: sdlButton(e.button), i2: 0, f1: p.x, f2: p.y });
    });
    c.addEventListener("wheel", (e) => {
      push({ kind: KIND.MOUSE_WHEEL, windowId: w.id, f1: e.deltaX ? -e.deltaX / 100 : 0, f2: e.deltaY ? -e.deltaY / 100 : 0 });
      if (e.preventDefault) e.preventDefault();
    }, { passive: false });
    c.addEventListener("mouseenter", () => push({ kind: KIND.WINDOW_MOUSE_ENTER, windowId: w.id }));
    c.addEventListener("mouseleave", () => push({ kind: KIND.WINDOW_MOUSE_LEAVE, windowId: w.id }));
    c.addEventListener("contextmenu", (e) => { if (e.preventDefault) e.preventDefault(); });

    // 触摸：按下/移动/抬起（归一化坐标，SDL 语义）
    const touch = (kind) => (e) => {
      const r = c.getBoundingClientRect ? c.getBoundingClientRect() : { left: 0, top: 0, width: w.w, height: w.h };
      for (const t of e.changedTouches) {
        const x = (t.clientX - r.left) / (r.width || 1);
        const y = (t.clientY - r.top) / (r.height || 1);
        push({ kind, windowId: w.id, i1: t.identifier, f1: x, f2: y, f3: 0, f4: 0, f5: t.force || 0 });
      }
      if (e.preventDefault) e.preventDefault();
    };
    c.addEventListener("touchstart", touch(KIND.FINGER_DOWN), { passive: false });
    c.addEventListener("touchmove", touch(KIND.FINGER_MOTION), { passive: false });
    c.addEventListener("touchend", touch(KIND.FINGER_UP), { passive: false });
    c.addEventListener("touchcancel", touch(KIND.FINGER_UP), { passive: false });

    // 焦点 / 尺寸变化
    c.addEventListener("focus", () => push({ kind: KIND.WINDOW_FOCUS_GAINED, windowId: w.id }));
    c.addEventListener("blur", () => push({ kind: KIND.WINDOW_FOCUS_LOST, windowId: w.id }));
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(() => {
        const rect = c.getBoundingClientRect ? c.getBoundingClientRect() : { width: w.w, height: w.h };
        const nw = Math.round(rect.width);
        const nh = Math.round(rect.height);
        if (nw !== w.w || nh !== w.h) {
          w.w = nw;
          w.h = nh;
          push({ kind: KIND.WINDOW_RESIZED, windowId: w.id, i1: nw, i2: nh });
        }
      });
      ro.observe(c);
      w.resizeObserver = ro;
    }
  }

  // ---------------------------------------------------------------------------
  // 导出：时间
  // ---------------------------------------------------------------------------
  function three_web_ticks_ns() {
    return nowNs();
  }

  // ---------------------------------------------------------------------------
  // 导出：窗口创建 / 命令 / 查询
  // ---------------------------------------------------------------------------
  function three_web_window_create(titlePtr, w0, h0, flags) {
    const d = doc();
    if (!d) return 0n; // 无 DOM 环境（node/headless）：创建失败（i64 返回值必须是 BigInt）
    const id = nextId++;
    const canvas = opts.canvas || d.createElement("canvas");
    canvas.width = w0 > 0 ? w0 : 640;
    canvas.height = h0 > 0 ? h0 : 360;
    if (!opts.canvas) {
      const host = opts.container || d.body;
      if (host && host.appendChild) host.appendChild(canvas);
    }
    const w = {
      id,
      canvas,
      title: readCStr(titlePtr),
      w: canvas.width,
      h: canvas.height,
      x: 0,
      y: 0,
      flags: Number(flags) | 0,
      visible: true,
      opacity: 1,
      bordered: true,
      resizable: true,
      minW: 0,
      minH: 0,
      maxW: 0,
      maxH: 0,
      minAspect: 0,
      maxAspect: 0,
      mouseGrab: false,
      keyboardGrab: false,
      relativeMouse: false,
      cursor: "default",
      textScratch: 0,
      textCap: 0,
    };
    applyStyle(w);
    attach(w);
    windows.set(id, w);
    push({ kind: KIND.WINDOW_SHOWN, windowId: id, i1: w.w, i2: w.h });
    return BigInt(id);
  }

  function three_web_window_cmd(op, winId, a, b, c, sPtr) {
    const w = win(winId);
    if (!w) return 0;
    const av = Number(a) | 0;
    switch (Number(op)) {
      case WCMD.SET_TITLE:
        w.title = readCStr(sPtr);
        if (doc()) doc().title = w.title;
        break;
      case WCMD.SET_POSITION:
        w.x = av;
        w.y = Number(b) | 0;
        push({ kind: KIND.WINDOW_MOVED, windowId: w.id, i1: w.x, i2: w.y });
        break;
      case WCMD.SET_SIZE:
        w.w = Math.max(1, av);
        w.h = Math.max(1, Number(b) | 0);
        w.canvas.width = w.w;
        w.canvas.height = w.h;
        push({ kind: KIND.WINDOW_RESIZED, windowId: w.id, i1: w.w, i2: w.h });
        break;
      case WCMD.SET_RESIZABLE: w.resizable = av !== 0; break;
      case WCMD.SHOW:
        w.visible = true;
        push({ kind: KIND.WINDOW_SHOWN, windowId: w.id });
        break;
      case WCMD.HIDE:
        w.visible = false;
        push({ kind: KIND.WINDOW_HIDDEN, windowId: w.id });
        break;
      case WCMD.RAISE: if (w.canvas.focus) w.canvas.focus(); break;
      case WCMD.MAXIMIZE: push({ kind: KIND.WINDOW_MAXIMIZED, windowId: w.id }); break;
      case WCMD.MINIMIZE: push({ kind: KIND.WINDOW_MINIMIZED, windowId: w.id }); break;
      case WCMD.RESTORE: push({ kind: KIND.WINDOW_RESTORED, windowId: w.id }); break;
      case WCMD.SET_MIN_SIZE: w.minW = av; w.minH = Number(b) | 0; break;
      case WCMD.SET_MAX_SIZE: w.maxW = av; w.maxH = Number(b) | 0; break;
      case WCMD.SET_FULLSCREEN: {
        const on = av !== 0;
        const d = doc();
        if (on && w.canvas.requestFullscreen) {
          w.canvas.requestFullscreen().catch(() => {});
        } else if (!on && d && d.exitFullscreen && d.fullscreenElement) {
          d.exitFullscreen().catch(() => {});
        }
        break;
      }
      case WCMD.SET_BORDERED: w.bordered = av !== 0; break;
      case WCMD.SET_OPACITY: w.opacity = Math.max(0, Math.min(1, Number(b))); break;
      case WCMD.SET_ALWAYS_ON_TOP:
        if (w.canvas.style) w.canvas.style.zIndex = av !== 0 ? "2147483647" : "";
        break;
      case WCMD.SET_FOCUSABLE: w.canvas.tabIndex = av !== 0 ? 0 : -1; break;
      case WCMD.SET_MODAL: break; // @attention[wasm] DOM 无模态窗口语义
      case WCMD.SET_ASPECT: w.minAspect = Number(b); w.maxAspect = Number(c); break;
      case WCMD.SET_MOUSE_GRAB: w.mouseGrab = av !== 0; break;
      case WCMD.SET_KEYBOARD_GRAB: w.keyboardGrab = av !== 0; break;
      case WCMD.WARP_MOUSE: break; // @attention[wasm] 无法移动系统指针
      case WCMD.SET_RELATIVE_MOUSE: {
        w.relativeMouse = av !== 0;
        if (w.canvas.requestPointerLock) {
          if (w.relativeMouse) w.canvas.requestPointerLock();
          else if (doc() && doc().exitPointerLock) doc().exitPointerLock();
        }
        break;
      }
      case WCMD.SET_CURSOR: w.cursor = readCStr(sPtr) || "default"; break;
      case WCMD.SHOW_CURSOR: cursorVisible = true; break;
      case WCMD.HIDE_CURSOR: cursorVisible = false; break;
      case WCMD.DESTROY: {
        if (w.resizeObserver) w.resizeObserver.disconnect();
        // A supplied host canvas is owned by the page/runtime; destroying a
        // logical SDL window must not detach it from the DOM. The same canvas
        // is reused by sequential declarative Window tests.
        if (!opts.canvas && w.canvas.parentNode) w.canvas.parentNode.removeChild(w.canvas);
        windows.delete(w.id);
        push({ kind: KIND.WINDOW_DESTROYED, windowId: w.id });
        return 1;
      }
      default: return 0;
    }
    applyStyle(w);
    return 1;
  }

  function three_web_window_query(op, winId, msgPtr) {
    const w = win(winId);
    if (!w) return 0;
    const m = { kind: 0, windowId: w.id };
    switch (Number(op)) {
      case WQRY.SIZE: m.i1 = w.w; m.i2 = w.h; break;
      case WQRY.SIZE_IN_PIXELS: m.i1 = w.canvas.width; m.i2 = w.canvas.height; break;
      case WQRY.POSITION: m.i1 = w.x; m.i2 = w.y; break;
      case WQRY.MIN_SIZE: m.i1 = w.minW; m.i2 = w.minH; break;
      case WQRY.MAX_SIZE: m.i1 = w.maxW; m.i2 = w.maxH; break;
      case WQRY.ASPECT: m.f1 = w.minAspect; m.f2 = w.maxAspect; break;
      case WQRY.OPACITY: m.f1 = w.opacity; break;
      case WQRY.MOUSE_GRAB: m.i1 = w.mouseGrab ? 1 : 0; break;
      case WQRY.KEYBOARD_GRAB: m.i1 = w.keyboardGrab ? 1 : 0; break;
      case WQRY.DISPLAY_SCALE: m.f1 = (typeof devicePixelRatio === "number" ? devicePixelRatio : 1); break;
      case WQRY.PIXEL_DENSITY: m.f1 = (typeof devicePixelRatio === "number" ? devicePixelRatio : 1); break;
      case WQRY.SAFE_AREA: m.i1 = 0; m.i2 = 0; m.i3 = w.w; m.i4 = w.h; break;
      case WQRY.PIXEL_FORMAT: m.i1 = 0; break; // @attention[wasm] 无 SDL 像素格式
      case WQRY.RELATIVE_MOUSE: m.i1 = w.relativeMouse ? 1 : 0; break;
      default: return 0;
    }
    writeMsg(msgPtr, m);
    return 1;
  }

  /** 显示查询：op 1=主显示器 2=显示器数量 3=显示器边界 */
  function three_web_display_query(op, displayId, msgPtr) {
    const sw = (typeof screen !== "undefined" && screen.width) || 1280;
    const sh = (typeof screen !== "undefined" && screen.height) || 720;
    const m = { kind: 0 };
    switch (Number(op)) {
      case 1: m.i1 = 1; break;
      case 2: m.i1 = 1; break;
      case 3: m.i1 = 0; m.i2 = 0; m.i3 = sw; m.i4 = sh; break;
      default: return 0;
    }
    writeMsg(msgPtr, m);
    return 1;
  }

  // ---------------------------------------------------------------------------
  // 导出：事件泵
  // ---------------------------------------------------------------------------
  function three_web_event_poll(msgPtr, textPtr, textCap, timeoutMs) {
    // @attention[wasm] 不阻塞：timeoutMs 被忽略，无事件时立即返回 0
    void timeoutMs;
    if (events.length === 0) return 0;
    const ev = events.shift();
    if (ev.kind === KIND.TEXT_INPUT) {
      // 文本由 Cangjie 侧提供的缓冲区承载（SDL_TextInputEvent.text 是指针）
      ev.i2 = textPtr;
      ev.i3 = textCap;
    }
    writeMsg(msgPtr, ev);
    return 1;
  }

  /** 由 Cangjie 侧在每次 poll 前登记文本缓冲区（SDL_TextInputEvent.text 需要真实指针） */
  function three_web_window_set_text_buffer(winId, ptr, cap) {
    const w = win(winId);
    if (!w) return 0;
    w.textScratch = ptr;
    w.textCap = Number(cap) | 0;
    return 1;
  }

  // ---------------------------------------------------------------------------
  // 导出：剪贴板 / 打开链接 / 消息框
  // ---------------------------------------------------------------------------
  function three_web_clipboard_cmd(op, sPtr, bufPtr, cap) {
    switch (Number(op)) {
      case 1: { // 写入
        clipboardText = readCStr(sPtr);
        const nav = typeof navigator !== "undefined" ? navigator : null;
        if (nav && nav.clipboard && nav.clipboard.writeText) {
          nav.clipboard.writeText(clipboardText).catch(() => {});
        }
        return 1;
      }
      case 2: { // 读取（返回长度，内容写入 buf）
        const bytes = encoder.encode(clipboardText);
        const n = Math.min(bytes.length, Math.max(0, Number(cap) | 0) - 1);
        const u8 = new Uint8Array(memory.buffer);
        for (let i = 0; i < n; i++) u8[bufPtr + i] = bytes[i];
        u8[bufPtr + n] = 0;
        return n;
      }
      case 3: return clipboardText.length > 0 ? 1 : 0;
      default: return 0;
    }
  }

  function three_web_open_url(sPtr) {
    const url = readCStr(sPtr);
    if (!url) return 0;
    if (typeof window !== "undefined" && window.open) {
      window.open(url, "_blank", "noopener");
      return 1;
    }
    return 0;
  }

  function three_web_message_box(titlePtr, messagePtr) {
    const title = readCStr(titlePtr);
    const msg = readCStr(messagePtr);
    if (typeof alert === "function") {
      alert((title ? title + "\n" : "") + msg);
      return 1;
    }
    return 0;
  }

  // ---------------------------------------------------------------------------
  // 导出：手柄（暂未接入）
  // ---------------------------------------------------------------------------
  function three_web_gamepad_count() {
    // @attention[wasm] 浏览器 Gamepad API 尚未接入，枚举结果恒为空
    return 0;
  }

  return {
    three_web_ticks_ns,
    three_web_window_create,
    three_web_window_cmd,
    three_web_window_query,
    three_web_display_query,
    three_web_event_poll,
    three_web_window_set_text_buffer,
    three_web_clipboard_cmd,
    three_web_open_url,
    three_web_message_box,
    three_web_gamepad_count,
  };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { createWebwindowImports, KIND, WCMD, WQRY };
}

export { createWebwindowImports, KIND, WCMD, WQRY };
