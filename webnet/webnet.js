/**
 * @file webnet.js
 * @brief three.cj 引擎 wasm 版的 HTTP 桥（wasi 宿主侧实现）
 *
 * ## 作用
 * 引擎在 wasm32-wasi 下不能直接用 socket/OpenSSL，`three.network.http` 的
 * `HttpClient` 改为调用两个 wasi import（见
 * `three.cj/src/network/http/NetworkHttpWeb.cj`）：
 *
 *   three_web_http_request(url, method, headersText, body, bodyLen, timeoutMs, out) -> i32
 *   three_web_free(ptr)
 *
 * 本文件在 JS 宿主里实现这两个 import：用浏览器 `fetch`（或同步 XHR）取回响应，
 * 把 status / 响应头 / 正文写进 wasm 线性内存，返回 0 表示请求已完成。
 *
 * ## 为什么是同步
 * wasm32-wasi 的 import 调用是同步的，`await fetch(...)` 无法在其中挂起
 * （除非启用 Asyncify/JSPI 等额外机制）。因此 MVP 采用**同步 XHR**：
 * 浏览器主线程可用，会有 "Synchronous XMLHttpRequest" 弃用警告，但语义正确。
 * 需要真正异步时，可改为 Worker + Atomics.wait 阻塞方案，接口契约不变。
 *
 * ## WebSocket 桥（TCP 流式通信的浏览器替代）
 * 浏览器没有原始 TCP/UDP socket。本文件同时导出 `three_web_ws_*` 一组 import，
 * 把引擎的字节流客户端（`SocketClient` / `Connection`）映射到浏览器 `WebSocket`：
 * 发送写成二进制消息，收到消息排入字节队列由 guest 轮询读取（状态/收包/错误）。
 * 连接建立是异步的，宿主在 JS 事件循环里推进，guest 每次调用时轮询即可。
 *
 * ## 响应布局（与 Cangjie 侧 WebHttpResult 的 @C 布局一致）
 *   offset 0  : i32 status
 *   offset 4  : i32 error
 *   offset 8  : i32 headersPtr
 *   offset 12 : (padding)
 *   offset 16 : i64 headersLen
 *   offset 24 : i32 bodyPtr
 *   offset 28 : (padding)
 *   offset 32 : i64 bodyLen
 *   （结构体总大小 40 字节）
 *
 * 注意：wasm32 的 C ABI 要求 i64 按 8 字节对齐，所以 headersLen / bodyLen 落在
 * 16 / 32，而不是紧凑的 12 / 20。下面的 writeResult 显式按该偏移写入。
 *
 * 响应头文本格式：`name\tvalue\n` 逐行（与 Cangjie 侧 joinHeaders/parseHeaders 对齐）。
 *
 * @attention 能力丢失（相对原生 httpclient4cj）：
 *   - 只保留整体超时，连接/读取/写入超时不再区分；
 *   - 连接池 / 缓存 / Cookie / HTTP2 协商 / 代理全部交给浏览器；
 *   - 跨域响应头受 CORS 限制；
 *   - 证书校验与重定向策略由浏览器决定，无法自定义。
 */

import { createNetBridgeEnv } from "./net_client.js";

const TEXT_DECODER = new TextDecoder("utf-8");
const TEXT_ENCODER = new TextEncoder();

/**
 * 构造 wasi 宿主的 import 对象。
 *
 * @param {WebAssembly.Memory} memory wasm 线性内存
 * @param {Object} wasiExports 需要提供 `_malloc` / `_free`（cjc 产物导出名可能带下划线，
 *                             调用方按实际导出名传入）
 * @param {Object} [options] 可选配置：
 *   - `options.net = { ctrl, channelName, slot }`：共享内存 threaded 构建下，把网络桥
 *     委托给 webnet_worker.js（Worker + SharedArrayBuffer），使主线程上的
 *     TcpSocket/HTTP 调用严格同步阻塞；未提供时退化为本文件内的主线程实现。
 * @returns {Object} 可直接放进 `importObject` 的对象（模块名 `env`）
 */
export function createWebnetImports(memory, wasiExports, options = {}) {
  const malloc = wasiExports._malloc || wasiExports.malloc;
  const free = wasiExports._free || wasiExports.free;
  if (typeof malloc !== "function" || typeof free !== "function") {
    throw new Error("webnet: 需要 wasm 导出 _malloc/_free");
  }

  if (options && options.net) {
    const env = createNetBridgeEnv({
      ctrl: options.net.ctrl,
      channelName: options.net.channelName,
      slot: options.net.slot | 0,
      malloc: (size) => malloc(size),
      free: (ptr) => free(ptr),
    });
    return { env };
  }


  /** 从 wasm 内存读以 \\0 结尾的 UTF-8 字符串 */
  function readCString(ptr) {
    if (!ptr) return "";
    const u8 = new Uint8Array(memory.buffer);
    let end = ptr;
    while (end < u8.length && u8[end] !== 0) end++;
    // 共享内存视图不能直接传给 TextDecoder.decode，先拷贝到非共享缓冲。
    const copy = new Uint8Array(end - ptr);
    copy.set(u8.subarray(ptr, end));
    return TEXT_DECODER.decode(copy);
  }

  /** 把字符串写进 wasm 堆，返回指针（调用方负责 free） */
  function writeBytes(bytes) {
    const ptr = malloc(bytes.length);
    if (!ptr) return 0;
    new Uint8Array(memory.buffer, ptr, bytes.length).set(bytes);
    return ptr;
  }

  /** 同步请求：优先同步 XHR（主线程可用的同步语义） */
  function syncRequest(url, method, headersText, bodyBytes, timeoutMs) {
    const xhr = new XMLHttpRequest();
    xhr.open(method || "GET", url, false);
    // Chromium forbids responseType on synchronous XHR. x-user-defined keeps
    // every response byte in the 0..255 character range so it can be restored
    // losslessly for audio/image/zip bodies.
    xhr.overrideMimeType("text/plain; charset=x-user-defined");
    if (timeoutMs > 0) {
      // 同步 XHR 不支持 timeout 属性，只能依赖宿主/浏览器默认超时
    }
    for (const line of headersText.split("\n")) {
      if (!line) continue;
      const tab = line.indexOf("\t");
      if (tab > 0) xhr.setRequestHeader(line.slice(0, tab), line.slice(tab + 1));
    }
    xhr.send(bodyBytes && bodyBytes.length ? bodyBytes : null);
    // 拼响应头文本
    let headers = "";
    const raw = xhr.getAllResponseHeaders() || "";
    for (const line of raw.split(/\r?\n/)) {
      if (!line) continue;
      const idx = line.indexOf(":");
      if (idx > 0) {
        headers += line.slice(0, idx).trim() + "\t" + line.slice(idx + 1).trim() + "\n";
      }
    }
    const respText = xhr.responseText || "";
    const respBody = new Uint8Array(respText.length);
    for (let i = 0; i < respText.length; i++) {
      respBody[i] = respText.charCodeAt(i) & 0xff;
    }
    return { status: xhr.status, headers, body: respBody };
  }

  function threeWebHttpRequest(urlPtr, methodPtr, headersPtr, bodyPtr, bodyLen, timeoutMs, outPtr) {
    const url = readCString(urlPtr);
    const method = readCString(methodPtr) || "GET";
    const headersText = readCString(headersPtr);
    const body = bodyLen > 0 ? new Uint8Array(memory.buffer, bodyPtr, bodyLen).slice() : null;

    let result;
    try {
      result = syncRequest(url, method, headersText, body, timeoutMs);
    } catch (e) {
      console.error("webnet: request failed", url, e);
      // 网络错误 / CORS / 中止：只填 error 字段
      writeResult(outPtr, 0, 1, null, null);
      return 1;
    }
    const headerBytes = TEXT_ENCODER.encode(result.headers);
    const headerPtr = writeBytes(headerBytes);
    const bodyPtrOut = writeBytes(result.body);
    writeResult(outPtr, result.status, 0, headerPtr, headerBytes.length, bodyPtrOut, result.body.length);
    return 0;
  }

  /** 按 Cangjie @C 布局写 WebHttpResult */
  function writeResult(outPtr, status, error, headersPtr, headersLen, bodyPtr, bodyLen) {
    const view = new DataView(memory.buffer);
    view.setInt32(outPtr + 0, status | 0, true);
    view.setInt32(outPtr + 4, error | 0, true);
    view.setInt32(outPtr + 8, headersPtr | 0, true);
    view.setBigInt64(outPtr + 16, BigInt(headersLen || 0), true);
    view.setInt32(outPtr + 24, bodyPtr | 0, true);
    view.setBigInt64(outPtr + 32, BigInt(bodyLen || 0), true);
  }

  // ==========================================================================
  // WebSocket 桥（浏览器 WASI 下 TCP 流式通信的替代传输）
  //
  // 浏览器不能创建原始 TCP/UDP socket，WebSocket 是浏览器提供的双向传输。
  // 引擎把字节流 API（SocketClient / Connection）映射到本桥：
  //   - 发送：一次 write() 写成一条二进制 WebSocket 消息；
  //   - 接收：文本/二进制消息都按到达顺序排入字节队列，按 cap 分片读出，
  //     因此上层按长度前缀组帧（Connection）无需感知消息边界；
  //   - 状态：readyState（0 CONNECTING / 1 OPEN / 2 CLOSING / 3 CLOSED），
  //     句柄不存在返回 4。
  // 连接建立是异步的：JS 事件循环在 wasm 调用返回后才派发 open/message，
  // guest 侧每次调用状态/收发接口时轮询即可，不能阻塞等待。
  //
  //   three_web_ws_open(urlPtr, protocolPtr) -> handle (>0) | 0
  //   three_web_ws_close(handle, code, reasonPtr) -> void
  //   three_web_ws_dispose(handle) -> void
  //   three_web_ws_state(handle) -> i32
  //   three_web_ws_send(handle, ptr, len, isBinary) -> i32  // 1 成功/已排队，0 失败
  //   three_web_ws_recv(handle, bufPtr, cap) -> i32         // >0 字节数，0 暂无数据，-1 已关闭
  //   three_web_ws_error(handle, bufPtr, cap) -> i32        // 1 取到错误文本（NUL 结尾），0 无
  // ==========================================================================
  const wsConnections = new Map();
  let nextWsHandle = 1;

  function wsBytes(ptr, len) {
    return len > 0 ? new Uint8Array(memory.buffer, ptr, len).slice() : new Uint8Array(0);
  }

  function wsOpen(urlPtr, protocolPtr) {
    const url = readCString(urlPtr);
    const protoText = readCString(protocolPtr);
    if (typeof WebSocket === "undefined") return 0;
    try {
      const protocols = protoText
        ? protoText.split(",").map((s) => s.trim()).filter(Boolean)
        : [];
      const ws = protocols.length ? new WebSocket(url, protocols) : new WebSocket(url);
      ws.binaryType = "arraybuffer";
      const conn = { ws, queue: [], sendQueue: [], error: null, errorPending: false };
      ws.addEventListener("open", () => {
        const pending = conn.sendQueue;
        conn.sendQueue = [];
        for (const item of pending) {
          try {
            ws.send(item);
          } catch (e) {
            conn.error = String((e && e.message) || e);
            conn.errorPending = true;
          }
        }
      });
      ws.addEventListener("message", (event) => {
        const data = event.data;
        let bytes = null;
        if (typeof data === "string") {
          bytes = TEXT_ENCODER.encode(data);
        } else if (data instanceof ArrayBuffer) {
          bytes = new Uint8Array(data);
        } else if (ArrayBuffer.isView(data)) {
          bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        }
        if (bytes && bytes.length) {
          conn.queue.push({ data: bytes, offset: 0 });
        }
      });
      ws.addEventListener("error", () => {
        conn.error = conn.error || "WebSocket error";
        conn.errorPending = true;
      });
      ws.addEventListener("close", (event) => {
        if (event && event.code && event.code !== 1000 && !conn.error) {
          conn.error = `WebSocket closed (${event.code}${event.reason ? ": " + event.reason : ""})`;
          conn.errorPending = true;
        }
      });
      const handle = nextWsHandle++;
      wsConnections.set(handle, conn);
      return handle;
    } catch (_) {
      return 0;
    }
  }

  function wsClose(handle, code, reasonPtr) {
    const conn = wsConnections.get(handle);
    if (!conn) return;
    try {
      const reason = readCString(reasonPtr);
      const state = conn.ws.readyState;
      if (state === 0 || state === 1) {
        if (reason && state === 1) conn.ws.close(code || 1000, reason);
        else conn.ws.close(code || 1000);
      }
    } catch (_) {
      // already closing/closed
    }
  }

  function wsDispose(handle) {
    const conn = wsConnections.get(handle);
    if (!conn) return;
    wsConnections.delete(handle);
    try {
      const state = conn.ws.readyState;
      if (state === 0 || state === 1) conn.ws.close();
    } catch (_) {
      // ignore
    }
  }

  function wsState(handle) {
    const conn = wsConnections.get(handle);
    return conn ? conn.ws.readyState : 4;
  }

  function wsSend(handle, ptr, len, isBinary) {
    const conn = wsConnections.get(handle);
    if (!conn) return 0;
    const state = conn.ws.readyState;
    if (state >= 2) return 0;
    const bytes = wsBytes(ptr, len);
    const payload = isBinary ? bytes.buffer : TEXT_DECODER.decode(bytes);
    if (state === 0) {
      // 仍在建连：先排队，open 后补发（上层 connect() 后可立即 write）
      conn.sendQueue.push(payload);
      return 1;
    }
    try {
      conn.ws.send(payload);
      return 1;
    } catch (e) {
      conn.error = String((e && e.message) || e);
      conn.errorPending = true;
      return 0;
    }
  }

  function wsRecv(handle, bufPtr, cap) {
    const conn = wsConnections.get(handle);
    if (!conn) return -1;
    if (conn.queue.length === 0) {
      const state = conn.ws.readyState;
      if (state === 2 || state === 3 || state === 4) return -1;
      return 0;
    }
    if (cap <= 0) return 0;
    const chunk = conn.queue[0];
    const remaining = chunk.data.length - chunk.offset;
    const n = Math.min(cap, remaining);
    new Uint8Array(memory.buffer, bufPtr, n).set(
      chunk.data.subarray(chunk.offset, chunk.offset + n),
    );
    chunk.offset += n;
    if (chunk.offset >= chunk.data.length) conn.queue.shift();
    return n;
  }

  function wsError(handle, bufPtr, cap) {
    const conn = wsConnections.get(handle);
    if (!conn || !conn.errorPending) return 0;
    conn.errorPending = false;
    const bytes = TEXT_ENCODER.encode(conn.error || "WebSocket error");
    const n = Math.max(0, Math.min(bytes.length, cap - 1));
    const view = new Uint8Array(memory.buffer);
    view.set(bytes.subarray(0, n), bufPtr);
    if (cap > 0) view[bufPtr + n] = 0;
    return 1;
  }

  return {
    env: {
      three_web_http_request: threeWebHttpRequest,
      three_web_free: (ptr) => free(ptr),
      three_web_ws_open: wsOpen,
      three_web_ws_close: wsClose,
      three_web_ws_dispose: wsDispose,
      three_web_ws_state: wsState,
      three_web_ws_send: wsSend,
      three_web_ws_recv: wsRecv,
      three_web_ws_error: wsError,
    },
  };
}
