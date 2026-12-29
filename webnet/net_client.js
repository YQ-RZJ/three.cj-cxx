/**
 * @file net_client.js
 * @brief 浏览器侧网络桥的共享同步 RPC 客户端（主线程与 wasm pthread 共用）
 *
 * 设计：
 *   - webnet_worker.js 运行在独立 Worker 中，宿主异步事件循环（WebSocket/fetch）
 *     完全留在 Worker 内；
 *   - 每个调用方线程（页面主线程 = slot 0，每个 wasm pthread Worker = slot 1..N）
 *     独占一个 slot：在 SharedArrayBuffer 控制区写入 op/参数，通过 BroadcastChannel
 *     唤醒网络 Worker，然后用 Atomics 等待响应；
 *   - 主线程浏览器不允许 Atomics.wait（会抛 TypeError），此时退化为自旋等待，
 *     仍保持严格的同步阻塞语义；在 Worker 内（wasm pthread）则使用 Atomics.wait。
 *
 * 控制区布局（Int32Array，每 slot 16 字）：
 *   [0] 请求序号（客户端原子写）
 *   [1] 响应序号（Worker 原子写，等于请求序号即响应就绪）
 *   [2] op
 *   [3..9] 参数 a0..a6
 *   [10..13] 结果 r0..r3
 */

export const SLOT_COUNT = 8;
export const SLOT_WORDS = 16;

export const OP_WS_OPEN = 1;
export const OP_WS_CLOSE = 2;
export const OP_WS_DISPOSE = 3;
export const OP_WS_STATE = 4;
export const OP_WS_SEND = 5;
export const OP_WS_RECV = 6;
export const OP_WS_ERROR = 7;
export const OP_HTTP_REQUEST = 8;
export const OP_HTTP_COMMIT = 9;
export const OP_TRACY_LISTEN = 10;
export const OP_TRACY_ACCEPT = 11;
export const OP_TRACY_CONNECT = 12;
export const OP_TRACY_SEND = 13;
export const OP_TRACY_RECV = 14;
export const OP_TRACY_HAS_DATA = 15;
export const OP_TRACY_CLOSE = 16;

/** 创建共享控制区（由页面运行时创建后传给网络 Worker 与各线程客户端） */
export function createNetSharedControl() {
  return new SharedArrayBuffer(SLOT_COUNT * SLOT_WORDS * 4);
}

/**
 * 构造同步客户端桥：返回可直接作为 wasm env 导入的对象。
 *
 * @param {object} config
 * @param {SharedArrayBuffer} config.ctrl 共享控制区
 * @param {string} config.channelName 唤醒 Worker 用的 BroadcastChannel 名
 * @param {number} config.slot 本线程独占的 slot 编号
 * @param {(size: number) => number} config.malloc 分配 guest 缓冲（three_host_malloc）
 * @param {(ptr: number) => void} config.free 释放 guest 缓冲（three_host_free）
 */
export function createNetBridgeEnv(config) {
  const view = new Int32Array(config.ctrl);
  const slot = config.slot | 0;
  const base = slot * SLOT_WORDS;
  const channel = new BroadcastChannel(config.channelName);
  const malloc = config.malloc;
  const free = config.free;
  let seq = 0;
  let spinOnly = false;

  function waitUntil(index, expected) {
    if (!spinOnly) {
      try {
        while (Atomics.load(view, index) !== expected) {
          const current = Atomics.load(view, index);
          if (current === expected) break;
          Atomics.wait(view, index, current);
        }
        return;
      } catch (_) {
        // 浏览器主线程禁止 Atomics.wait：退化为自旋等待
        spinOnly = true;
      }
    }
    while (Atomics.load(view, index) !== expected) {
      // 自旋：Worker 在独立线程推进，Atomics.store 后此处可见
    }
  }

  function call(op, args) {
    for (let i = 0; i < 7; i++) {
      view[base + 3 + i] = i < args.length ? (args[i] | 0) : 0;
    }
    view[base + 2] = op | 0;
    seq += 1;
    const mySeq = seq;
    Atomics.store(view, base + 0, mySeq);
    channel.postMessage({ slot });
    waitUntil(base + 1, mySeq);
    return [view[base + 10], view[base + 11], view[base + 12], view[base + 13]];
  }

  return {
    three_web_ws_open(urlPtr, protocolsPtr) {
      return call(OP_WS_OPEN, [urlPtr | 0, protocolsPtr | 0])[0] | 0;
    },
    three_web_ws_close(handle, code, reasonPtr) {
      call(OP_WS_CLOSE, [handle | 0, code | 0, reasonPtr | 0]);
    },
    three_web_ws_dispose(handle) {
      call(OP_WS_DISPOSE, [handle | 0]);
    },
    three_web_ws_state(handle) {
      return call(OP_WS_STATE, [handle | 0])[0] | 0;
    },
    three_web_ws_send(handle, dataPtr, len, isBinary) {
      return call(OP_WS_SEND, [handle | 0, dataPtr | 0, len | 0, isBinary | 0])[0] | 0;
    },
    three_web_ws_recv(handle, bufPtr, cap) {
      // 阻塞直到有数据或连接关闭（返回字节数 / -1）
      return call(OP_WS_RECV, [handle | 0, bufPtr | 0, cap | 0])[0] | 0;
    },
    three_web_ws_error(handle, bufPtr, cap) {
      return call(OP_WS_ERROR, [handle | 0, bufPtr | 0, cap | 0])[0] | 0;
    },
    three_web_http_request(urlPtr, methodPtr, headersPtr, bodyPtr, bodyLen, timeoutMs, outPtr) {
      const bodyLenNum = Number(bodyLen || 0);
      const timeoutNum = Number(timeoutMs || 0);
      const [r0, r1, r2, r3] = call(OP_HTTP_REQUEST, [
        urlPtr | 0, methodPtr | 0, headersPtr | 0, bodyPtr | 0,
        bodyLenNum | 0, timeoutNum | 0, outPtr | 0,
      ]);
      const hLen = r0 | 0;
      const bLen = r1 | 0;
      let error = r2 | 0;
      const status = r3 | 0;
      let headersPtrOut = hLen > 0 ? (malloc(hLen) >>> 0) : 0;
      let bodyPtrOut = bLen > 0 ? (malloc(bLen) >>> 0) : 0;
      if (error === 0 && ((hLen > 0 && !headersPtrOut) || (bLen > 0 && !bodyPtrOut))) {
        error = 1;
      }
      if (error !== 0) {
        if (headersPtrOut) free(headersPtrOut);
        if (bodyPtrOut) free(bodyPtrOut);
        headersPtrOut = 0;
        bodyPtrOut = 0;
      }
      call(OP_HTTP_COMMIT, [
        headersPtrOut | 0, bodyPtrOut | 0, outPtr | 0,
        status, error, hLen, bLen,
      ]);
      return error === 0 ? 0 : 1;
    },
    three_web_free(ptr) {
      if (ptr) free(ptr | 0);
    },

    // ---- Tracy WASI socket 桥（经 Worker WebSocket 连 tracy_wasm_bridge.py）----
    three_tracy_listen(port) {
      return call(OP_TRACY_LISTEN, [port | 0])[0] | 0;
    },
    three_tracy_accept(listenId) {
      return call(OP_TRACY_ACCEPT, [listenId | 0])[0] | 0;
    },
    three_tracy_connect(addrPtr, port) {
      return call(OP_TRACY_CONNECT, [addrPtr | 0, port | 0])[0] | 0;
    },
    three_tracy_send(connId, dataPtr, len) {
      return call(OP_TRACY_SEND, [connId | 0, dataPtr | 0, len | 0])[0] | 0;
    },
    three_tracy_recv(connId, bufPtr, len, timeoutMs) {
      return call(OP_TRACY_RECV, [connId | 0, bufPtr | 0, len | 0, timeoutMs | 0])[0] | 0;
    },
    three_tracy_has_data(connId) {
      return call(OP_TRACY_HAS_DATA, [connId | 0])[0] | 0;
    },
    three_tracy_close(handle) {
      call(OP_TRACY_CLOSE, [handle | 0]);
    },
  };
}
