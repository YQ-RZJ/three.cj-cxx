/**
 * @file webnet_worker.js
 * @brief 浏览器侧网络桥专用 Worker：在独立线程持有 WebSocket / fetch 并直接读写 wasm 线性内存
 *
 * 同时服务三类宿主桥：
 *   - three_web_ws_*       把 std.net.TcpSocket 桥接到浏览器 WebSocket；
 *   - three_web_http_*     把 three.network.http 桥接到 fetch；
 *   - three_tracy_*        把 Tracy WASI 客户端的 TCP socket 桥接到 tracy_wasm_bridge.py
 *                          （WebSocket 通道，对端由该脚本持有 TCP 8086 监听）。
 *
 * 与主线程的契约：
 *   - 初始化 postMessage：{ type: "init", memory, ctrl, channelName, tracyBridgeUrl }
 *       memory 为共享的 WebAssembly.Memory（threaded 构建）
 *       ctrl 为 createNetSharedControl() 创建的 SharedArrayBuffer
 *     初始化完成后回 { type: "ready" }
 *   - 客户端（主线程 / wasm pthread）通过 BroadcastChannel 发送 { slot } 唤醒本 Worker，
 *     随后在对应 slot 的控制字等待响应（见 net_client.js 的布局与 op 定义）
 *   - 本 Worker 直接通过 memory.buffer 读写字符串/字节缓冲，因此无需额外数据拷贝区；
 *     阻塞语义（ws_open 等握手、ws_recv 等数据/关闭、HTTP fetch 完成）都在本 Worker
 *     的异步事件循环内完成后再写响应并 Atomics.notify。
 */

import {
  SLOT_COUNT,
  SLOT_WORDS,
  OP_WS_OPEN,
  OP_WS_CLOSE,
  OP_WS_DISPOSE,
  OP_WS_STATE,
  OP_WS_SEND,
  OP_WS_RECV,
  OP_WS_ERROR,
  OP_HTTP_REQUEST,
  OP_HTTP_COMMIT,
  OP_TRACY_LISTEN,
  OP_TRACY_ACCEPT,
  OP_TRACY_CONNECT,
  OP_TRACY_SEND,
  OP_TRACY_RECV,
  OP_TRACY_HAS_DATA,
  OP_TRACY_CLOSE,
} from "./net_client.js";

const decoder = new TextDecoder("utf-8");
const encoder = new TextEncoder();

let memory = null;
let ctrl = null;
let channel = null;
let tracyBridgeUrl = "";
let nextHandle = 1;
const conns = new Map();
/** 每个 slot 最近处理过的请求序号，避免重复唤醒时重复执行 */
const lastSeen = new Int32Array(SLOT_COUNT);
/** HTTP 响应暂存（按 slot；同一 slot 同一时刻只有一个在途请求） */
const httpResults = new Map();

function memU8() {
  return new Uint8Array(memory.buffer);
}

function memDV() {
  return new DataView(memory.buffer);
}

function readCString(ptr) {
  const p = ptr >>> 0;
  if (!p) return "";
  const u8 = memU8();
  let end = p;
  while (end < u8.length && u8[end] !== 0) end++;
  const copy = new Uint8Array(end - p);
  copy.set(u8.subarray(p, end));
  return decoder.decode(copy);
}

function reply(slot, seq, r0 = 0, r1 = 0, r2 = 0, r3 = 0) {
  const base = slot * SLOT_WORDS;
  ctrl[base + 10] = r0 | 0;
  ctrl[base + 11] = r1 | 0;
  ctrl[base + 12] = r2 | 0;
  ctrl[base + 13] = r3 | 0;
  Atomics.store(ctrl, base + 1, seq | 0);
  Atomics.notify(ctrl, base + 1);
}

// =============================================================================
// WebSocket 桥
// =============================================================================

function serveWaiter(conn, waiter) {
  if (conn.queue.length === 0) {
    if (conn.closed || conn.ws.readyState >= 2) return -1;
    return null; // 仍打开但暂无数据：继续等待
  }
  const cap = waiter.cap | 0;
  if (cap <= 0) return 0;
  const chunk = conn.queue[0];
  const remaining = chunk.data.length - chunk.offset;
  const n = Math.min(cap, remaining);
  memU8().set(chunk.data.subarray(chunk.offset, chunk.offset + n), waiter.bufPtr >>> 0);
  chunk.offset += n;
  if (chunk.offset >= chunk.data.length) conn.queue.shift();
  return n;
}

function flushRecvWaiters(conn) {
  while (conn.recvWaiters.length > 0) {
    const waiter = conn.recvWaiters[0];
    const n = serveWaiter(conn, waiter);
    if (n === null) return;
    conn.recvWaiters.shift();
    reply(waiter.slot, waiter.seq, n);
  }
}

function handleWsOpen(slot, seq, args) {
  const url = readCString(args[0]);
  const protoText = readCString(args[1]);
  if (typeof WebSocket === "undefined") {
    reply(slot, seq, 0);
    return;
  }
  let settled = false;
  const finish = (value) => {
    if (settled) return;
    settled = true;
    reply(slot, seq, value | 0);
  };
  let handle = 0;
  try {
    const protocols = protoText
      ? protoText.split(",").map((s) => s.trim()).filter(Boolean)
      : [];
    const ws = protocols.length ? new WebSocket(url, protocols) : new WebSocket(url);
    ws.binaryType = "arraybuffer";
    handle = nextHandle++;
    const conn = {
      ws,
      queue: [],
      sendQueue: [],
      error: null,
      errorPending: false,
      closed: false,
      recvWaiters: [],
    };
    conns.set(handle, conn);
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
      finish(handle);
    });
    ws.addEventListener("message", (event) => {
      const payload = event.data;
      let bytes = null;
      if (typeof payload === "string") bytes = encoder.encode(payload);
      else if (payload instanceof ArrayBuffer) bytes = new Uint8Array(payload);
      else if (ArrayBuffer.isView(payload)) {
        bytes = new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
      }
      if (bytes && bytes.length) {
        conn.queue.push({ data: bytes, offset: 0 });
        flushRecvWaiters(conn);
      }
    });
    ws.addEventListener("error", () => {
      conn.error = conn.error || "WebSocket error";
      conn.errorPending = true;
      if (!settled) {
        finish(0);
        conns.delete(handle);
        try {
          ws.close();
        } catch (_) {
          // ignore
        }
      } else {
        flushRecvWaiters(conn);
      }
    });
    ws.addEventListener("close", (event) => {
      conn.closed = true;
      if (event && event.code && event.code !== 1000 && !conn.error) {
        conn.error = `WebSocket closed (${event.code}${event.reason ? ": " + event.reason : ""})`;
        conn.errorPending = true;
      }
      if (!settled) {
        finish(0);
        conns.delete(handle);
      }
      flushRecvWaiters(conn);
    });
  } catch (_) {
    finish(0);
  }
}

function handleWsClose(slot, seq, args) {
  const handle = args[0] | 0;
  const code = args[1] || 1000;
  const reason = readCString(args[2]);
  const conn = conns.get(handle);
  if (conn) {
    try {
      const state = conn.ws.readyState;
      if (state === 0 || state === 1) {
        if (reason && state === 1) conn.ws.close(code, reason);
        else conn.ws.close(code);
      }
    } catch (_) {
      // already closing/closed
    }
    conn.closed = true;
    flushRecvWaiters(conn);
  }
  reply(slot, seq, 1);
}

function handleWsDispose(slot, seq, args) {
  const handle = args[0] | 0;
  const conn = conns.get(handle);
  if (conn) {
    conns.delete(handle);
    conn.closed = true;
    try {
      const state = conn.ws.readyState;
      if (state === 0 || state === 1) conn.ws.close();
    } catch (_) {
      // ignore
    }
    flushRecvWaiters(conn);
  }
  reply(slot, seq, 1);
}

function handleWsState(slot, seq, args) {
  const conn = conns.get(args[0] | 0);
  reply(slot, seq, conn ? conn.ws.readyState : 4);
}

function handleWsSend(slot, seq, args) {
  const handle = args[0] | 0;
  const dataPtr = args[1] | 0;
  const len = args[2] | 0;
  const isBinary = args[3] | 0;
  const conn = conns.get(handle);
  if (!conn || conn.closed || conn.ws.readyState >= 2) {
    reply(slot, seq, 0);
    return;
  }
  let payload;
  if (len > 0) {
    const bytes = memU8().slice(dataPtr >>> 0, (dataPtr >>> 0) + len);
    payload = isBinary ? bytes.buffer : decoder.decode(bytes);
  } else {
    payload = isBinary ? new ArrayBuffer(0) : "";
  }
  try {
    if (conn.ws.readyState === 0) {
      conn.sendQueue.push(payload);
      reply(slot, seq, 1);
    } else {
      conn.ws.send(payload);
      reply(slot, seq, 1);
    }
  } catch (e) {
    conn.error = String((e && e.message) || e);
    conn.errorPending = true;
    reply(slot, seq, 0);
  }
}

function handleWsRecv(slot, seq, args) {
  const handle = args[0] | 0;
  const bufPtr = args[1] | 0;
  const cap = args[2] | 0;
  const conn = conns.get(handle);
  if (!conn) {
    reply(slot, seq, -1);
    return;
  }
  const waiter = { slot, seq, bufPtr, cap };
  conn.recvWaiters.push(waiter);
  flushRecvWaiters(conn);
}

function handleWsError(slot, seq, args) {
  const handle = args[0] | 0;
  const bufPtr = args[1] | 0;
  const cap = args[2] | 0;
  const conn = conns.get(handle);
  if (!conn || !conn.errorPending) {
    reply(slot, seq, 0);
    return;
  }
  conn.errorPending = false;
  const bytes = encoder.encode(conn.error || "WebSocket error");
  const maxCap = cap > 0 ? cap : 0;
  const n = Math.max(0, Math.min(bytes.length, maxCap - 1));
  if (bufPtr && maxCap > 0) {
    const u8 = memU8();
    const p = bufPtr >>> 0;
    u8.set(bytes.subarray(0, n), p);
    u8[p + n] = 0;
  }
  reply(slot, seq, 1);
}

// =============================================================================
// HTTP fetch 桥
// =============================================================================

function handleHttpRequest(slot, seq, args) {
  const urlPtr = args[0] | 0;
  const methodPtr = args[1] | 0;
  const headersPtr = args[2] | 0;
  const bodyPtr = args[3] | 0;
  const bodyLen = args[4] | 0;
  const timeoutMs = args[5] | 0;

  const url = readCString(urlPtr);
  const method = readCString(methodPtr) || "GET";
  const headersText = readCString(headersPtr);
  const headers = {};
  for (const line of headersText.split("\n")) {
    if (!line) continue;
    const tab = line.indexOf("\t");
    if (tab > 0) headers[line.slice(0, tab)] = line.slice(tab + 1);
  }
  const body = bodyLen > 0 ? memU8().slice(bodyPtr >>> 0, (bodyPtr >>> 0) + bodyLen) : undefined;

  const fail = () => {
    httpResults.set(slot, { headerBytes: new Uint8Array(0), bodyBytes: new Uint8Array(0) });
    reply(slot, seq, 0, 0, 1, 0);
  };
  if (typeof fetch !== "function") {
    fail();
    return;
  }
  const init = { method, headers };
  if (body && body.length) init.body = body;
  if (timeoutMs > 0 && typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    try {
      init.signal = AbortSignal.timeout(timeoutMs);
    } catch (_) {
      // ignore unsupported timeout
    }
  }
  fetch(url, init)
    .then(async (resp) => {
      const bodyBytes = new Uint8Array(await resp.arrayBuffer());
      let outHeaders = "";
      for (const [k, v] of resp.headers.entries()) outHeaders += `${k}\t${v}\n`;
      const headerBytes = encoder.encode(outHeaders);
      httpResults.set(slot, { headerBytes, bodyBytes });
      reply(slot, seq, headerBytes.length, bodyBytes.length, 0, resp.status | 0);
    })
    .catch(() => {
      fail();
    });
}

function handleHttpCommit(slot, seq, args) {
  const headersPtr = args[0] | 0;
  const bodyPtr = args[1] | 0;
  const outPtr = args[2] | 0;
  let status = args[3] | 0;
  let error = args[4] | 0;
  let hLen = args[5] | 0;
  let bLen = args[6] | 0;
  const result = httpResults.get(slot);
  httpResults.delete(slot);

  let hPtr = headersPtr;
  let bPtr = bodyPtr;
  if (error !== 0) {
    status = 0;
    hPtr = 0;
    bPtr = 0;
    hLen = 0;
    bLen = 0;
  } else if (result) {
    if (hPtr && hLen > 0) {
      memU8().set(result.headerBytes.subarray(0, hLen), hPtr >>> 0);
    }
    if (bPtr && bLen > 0) {
      memU8().set(result.bodyBytes.subarray(0, bLen), bPtr >>> 0);
    }
  }
  if (outPtr) {
    const dv = memDV();
    const o = outPtr >>> 0;
    dv.setInt32(o + 0, status, true);
    dv.setInt32(o + 4, error, true);
    dv.setInt32(o + 8, hPtr, true);
    dv.setBigInt64(o + 16, BigInt(hLen || 0), true);
    dv.setInt32(o + 24, bPtr, true);
    dv.setBigInt64(o + 32, BigInt(bLen || 0), true);
  }
  reply(slot, seq, 1);
}

// =============================================================================
// Tracy TCP <-> WebSocket 桥
//   浏览器 / wasm 无原始 TCP；Tracy 客户端的 ListenSocket/Accept/Send/Recv
//   全部经 WebSocket 连到 tracy_wasm_bridge.py（该脚本持有 TCP 8086 监听，
//   tracy_receiver.py 连到它），二进制帧承载原始字节流。
// =============================================================================

const tracyListeners = new Map(); // listenId -> channel
const tracyConns = new Map();     // connId -> { channel, closed }
let nextTracyHandle = 1;

function tracyWsUrl(pathSuffix) {
  if (!tracyBridgeUrl) return "";
  let base = String(tracyBridgeUrl).trim();
  if (!base) return "";
  base = base.replace(/^http:\/\//i, "ws://").replace(/^https:\/\//i, "wss://");
  if (!/^wss?:\/\//i.test(base)) base = "ws://" + base;
  base = base.replace(/\/+$/, "");
  return base + pathSuffix;
}

function tracyCreateConn(ch) {
  const connId = nextTracyHandle++;
  tracyConns.set(connId, { channel: ch, closed: false });
  return connId;
}

// 读取缓冲区：返回字节数；0 表示 cap 为 0；null 表示暂无数据；-1 表示 EOF/关闭
function tracyDrain(ch, bufPtr, cap) {
  if (ch.queue.length === 0) {
    if (ch.peerClosed || ch.wsClosed) return -1;
    return null;
  }
  if (cap <= 0) return 0;
  const chunk = ch.queue[0];
  const remaining = chunk.data.length - chunk.offset;
  const n = Math.min(cap, remaining);
  memU8().set(chunk.data.subarray(chunk.offset, chunk.offset + n), bufPtr >>> 0);
  chunk.offset += n;
  if (chunk.offset >= chunk.data.length) ch.queue.shift();
  return n;
}

function tracyFlushRecv(ch, eof) {
  while (ch.recvWaiters.length > 0) {
    const waiter = ch.recvWaiters[0];
    const n = tracyDrain(ch, waiter.bufPtr, waiter.cap);
    if (n === null) {
      if (!eof) return;
      ch.recvWaiters.shift();
      if (waiter.timer) clearTimeout(waiter.timer);
      reply(waiter.slot, waiter.seq, 0);
      continue;
    }
    ch.recvWaiters.shift();
    if (waiter.timer) clearTimeout(waiter.timer);
    reply(waiter.slot, waiter.seq, n < 0 ? 0 : n);
  }
}

function tracyOnAccept(ch) {
  ch.peerClosed = false;
  ch.queue = [];
  const waiter = ch.acceptWaiters.shift();
  if (waiter) {
    const conn = tracyCreateConn(ch);
    ch.currentConn = conn;
    reply(waiter.slot, waiter.seq, conn);
  } else {
    ch.acceptReady = true;
  }
}

function tracyOnPeerClose(ch) {
  ch.peerClosed = true;
  ch.acceptReady = false;
  if (ch.currentConn) {
    const conn = tracyConns.get(ch.currentConn);
    if (conn) conn.closed = true;
  }
  tracyFlushRecv(ch, true);
}

function tracyOnWsClosed(ch) {
  if (ch.wsClosed) return;
  ch.wsClosed = true;
  ch.peerClosed = true;
  if (ch.listenWaiter) {
    const w = ch.listenWaiter;
    ch.listenWaiter = null;
    reply(w.slot, w.seq, -1);
  }
  if (ch.connectWaiter) {
    const w = ch.connectWaiter;
    ch.connectWaiter = null;
    reply(w.slot, w.seq, -1);
  }
  while (ch.acceptWaiters.length > 0) {
    const w = ch.acceptWaiters.shift();
    reply(w.slot, w.seq, -1);
  }
  tracyFlushRecv(ch, true);
  if (ch.listenId) tracyListeners.delete(ch.listenId);
  for (const conn of tracyConns.values()) {
    if (conn.channel === ch) conn.closed = true;
  }
}

function tracyOnWsMessage(ch, event) {
  const data = event.data;
  if (typeof data === "string") {
    let msg = null;
    try {
      msg = JSON.parse(data);
    } catch (_) {
      return;
    }
    if (!msg) return;
    if (msg.event === "accept") {
      tracyOnAccept(ch);
    } else if (msg.event === "close") {
      tracyOnPeerClose(ch);
    } else if (msg.event === "connect") {
      const waiter = ch.connectWaiter;
      if (waiter) {
        ch.connectWaiter = null;
        if (msg.ok) {
          ch.peerClosed = false;
          const conn = tracyCreateConn(ch);
          ch.currentConn = conn;
          reply(waiter.slot, waiter.seq, conn);
        } else {
          reply(waiter.slot, waiter.seq, -1);
        }
      } else if (!msg.ok) {
        ch.peerClosed = true;
      }
    }
    return;
  }
  let bytes = null;
  if (data instanceof ArrayBuffer) {
    bytes = new Uint8Array(data);
  } else if (ArrayBuffer.isView(data)) {
    bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (bytes && bytes.length) {
    ch.queue.push({ data: bytes, offset: 0 });
    tracyFlushRecv(ch, false);
  }
}

function tracyOpenChannel(url, kind) {
  let ws;
  try {
    ws = new WebSocket(url);
  } catch (_) {
    return null;
  }
  ws.binaryType = "arraybuffer";
  const ch = {
    kind,
    ws,
    opened: false,
    wsClosed: false,
    peerClosed: false,
    acceptReady: false,
    listenId: 0,
    listenWaiter: null,
    connectWaiter: null,
    currentConn: 0,
    queue: [],
    acceptWaiters: [],
    recvWaiters: [],
  };
  ws.addEventListener("message", (event) => tracyOnWsMessage(ch, event));
  ws.addEventListener("error", () => tracyOnWsClosed(ch));
  ws.addEventListener("close", () => tracyOnWsClosed(ch));
  return ch;
}

function handleTracyListen(slot, seq) {
  const url = tracyWsUrl("/tracy");
  if (!url) {
    reply(slot, seq, -1);
    return;
  }
  const ch = tracyOpenChannel(url, "listen");
  if (!ch) {
    reply(slot, seq, -1);
    return;
  }
  const listenId = nextTracyHandle++;
  ch.listenId = listenId;
  ch.listenWaiter = { slot, seq };
  tracyListeners.set(listenId, ch);
  ch.ws.addEventListener("open", () => {
    ch.opened = true;
    const waiter = ch.listenWaiter;
    ch.listenWaiter = null;
    if (waiter) reply(waiter.slot, waiter.seq, listenId);
  });
}

function handleTracyAccept(slot, seq, args) {
  const listenId = args[0] | 0;
  const ch = tracyListeners.get(listenId);
  if (!ch || ch.wsClosed) {
    reply(slot, seq, -1);
    return;
  }
  if (ch.acceptReady) {
    ch.acceptReady = false;
    const conn = tracyCreateConn(ch);
    ch.currentConn = conn;
    reply(slot, seq, conn);
    return;
  }
  ch.acceptWaiters.push({ slot, seq });
}

function handleTracyConnect(slot, seq, args) {
  const host = readCString(args[0]);
  const port = args[1] | 0;
  const url = tracyWsUrl(
    `/tracy-connect?host=${encodeURIComponent(host || "127.0.0.1")}&port=${port}`,
  );
  if (!url) {
    reply(slot, seq, -1);
    return;
  }
  const ch = tracyOpenChannel(url, "connect");
  if (!ch) {
    reply(slot, seq, -1);
    return;
  }
  ch.connectWaiter = { slot, seq };
}

function handleTracySend(slot, seq, args) {
  const connId = args[0] | 0;
  const dataPtr = args[1] | 0;
  const len = args[2] | 0;
  const conn = tracyConns.get(connId);
  if (!conn || conn.closed) {
    reply(slot, seq, -1);
    return;
  }
  const ch = conn.channel;
  if (ch.wsClosed || ch.ws.readyState !== 1) {
    reply(slot, seq, -1);
    return;
  }
  try {
    if (len > 0) {
      const bytes = memU8().slice(dataPtr >>> 0, (dataPtr >>> 0) + len);
      ch.ws.send(bytes);
    }
    reply(slot, seq, len);
  } catch (_) {
    reply(slot, seq, -1);
  }
}

function handleTracyRecv(slot, seq, args) {
  const connId = args[0] | 0;
  const bufPtr = args[1] | 0;
  const len = args[2] | 0;
  const timeoutMs = args[3] | 0;
  const conn = tracyConns.get(connId);
  if (!conn || len <= 0) {
    reply(slot, seq, 0);
    return;
  }
  const ch = conn.channel;
  const n = tracyDrain(ch, bufPtr, len);
  if (n !== null) {
    reply(slot, seq, n < 0 ? 0 : n);
    return;
  }
  if (timeoutMs === 0) {
    // 非阻塞查询（ReadUpTo）
    reply(slot, seq, 0);
    return;
  }
  const waiter = { slot, seq, bufPtr, cap: len, timer: null };
  if (timeoutMs > 0) {
    waiter.timer = setTimeout(() => {
      const idx = ch.recvWaiters.indexOf(waiter);
      if (idx >= 0) {
        ch.recvWaiters.splice(idx, 1);
        reply(waiter.slot, waiter.seq, 0);
      }
    }, timeoutMs);
  }
  ch.recvWaiters.push(waiter);
}

function handleTracyHasData(slot, seq, args) {
  const connId = args[0] | 0;
  const conn = tracyConns.get(connId);
  if (!conn) {
    reply(slot, seq, 0);
    return;
  }
  const ch = conn.channel;
  const has = ch.queue.length > 0 || conn.closed || ch.peerClosed || ch.wsClosed;
  reply(slot, seq, has ? 1 : 0);
}

function handleTracyClose(slot, seq, args) {
  const id = args[0] | 0;
  const listener = tracyListeners.get(id);
  if (listener) {
    tracyListeners.delete(id);
    listener.listenId = 0;
    try {
      listener.ws.close();
    } catch (_) {
      // ignore
    }
    tracyOnWsClosed(listener);
    reply(slot, seq, 1);
    return;
  }
  const conn = tracyConns.get(id);
  if (conn) {
    conn.closed = true;
    tracyConns.delete(id);
    const ch = conn.channel;
    if (ch.currentConn === id) ch.currentConn = 0;
    if (ch.kind === "listen" && !ch.wsClosed) {
      // 监听通道保持打开以便下次 accept；仅关闭当前接收端连接
      try {
        ch.ws.send(JSON.stringify({ op: "close-conn" }));
      } catch (_) {
        // ignore
      }
      ch.peerClosed = true;
      tracyFlushRecv(ch, true);
    } else if (!ch.wsClosed) {
      try {
        ch.ws.close();
      } catch (_) {
        // ignore
      }
      tracyOnWsClosed(ch);
    }
    reply(slot, seq, 1);
    return;
  }
  reply(slot, seq, 0);
}

// =============================================================================
// 分发
// =============================================================================

function dispatch(op, slot, seq, args) {
  switch (op) {
    case OP_WS_OPEN:
      handleWsOpen(slot, seq, args);
      break;
    case OP_WS_CLOSE:
      handleWsClose(slot, seq, args);
      break;
    case OP_WS_DISPOSE:
      handleWsDispose(slot, seq, args);
      break;
    case OP_WS_STATE:
      handleWsState(slot, seq, args);
      break;
    case OP_WS_SEND:
      handleWsSend(slot, seq, args);
      break;
    case OP_WS_RECV:
      handleWsRecv(slot, seq, args);
      break;
    case OP_WS_ERROR:
      handleWsError(slot, seq, args);
      break;
    case OP_HTTP_REQUEST:
      handleHttpRequest(slot, seq, args);
      break;
    case OP_HTTP_COMMIT:
      handleHttpCommit(slot, seq, args);
      break;
    case OP_TRACY_LISTEN:
      handleTracyListen(slot, seq);
      break;
    case OP_TRACY_ACCEPT:
      handleTracyAccept(slot, seq, args);
      break;
    case OP_TRACY_CONNECT:
      handleTracyConnect(slot, seq, args);
      break;
    case OP_TRACY_SEND:
      handleTracySend(slot, seq, args);
      break;
    case OP_TRACY_RECV:
      handleTracyRecv(slot, seq, args);
      break;
    case OP_TRACY_HAS_DATA:
      handleTracyHasData(slot, seq, args);
      break;
    case OP_TRACY_CLOSE:
      handleTracyClose(slot, seq, args);
      break;
    default:
      reply(slot, seq, -1);
      break;
  }
}

function wakeSlot(slot) {
  if (!ctrl || slot < 0 || slot >= SLOT_COUNT) return;
  const base = slot * SLOT_WORDS;
  const seq = Atomics.load(ctrl, base + 0);
  if (!seq || lastSeen[slot] === seq) return;
  lastSeen[slot] = seq;
  const op = ctrl[base + 2] | 0;
  const args = [
    ctrl[base + 3], ctrl[base + 4], ctrl[base + 5],
    ctrl[base + 6], ctrl[base + 7], ctrl[base + 8], ctrl[base + 9],
  ];
  dispatch(op, slot, seq, args);
}

self.onmessage = (event) => {
  const data = (event && event.data) || {};
  if (data.type !== "init") return;
  try {
    memory = data.memory;
    ctrl = new Int32Array(data.ctrl);
    tracyBridgeUrl = data.tracyBridgeUrl || "";
    channel = new BroadcastChannel(data.channelName);
    channel.onmessage = (ev) => {
      const msg = ev && ev.data;
      if (msg && typeof msg.slot === "number") wakeSlot(msg.slot);
    };
    self.postMessage({ type: "ready" });
  } catch (e) {
    self.postMessage({ type: "error", message: String((e && e.message) || e) });
  }
};
