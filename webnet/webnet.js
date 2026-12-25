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

const TEXT_DECODER = new TextDecoder("utf-8");
const TEXT_ENCODER = new TextEncoder();

/**
 * 构造 wasi 宿主的 import 对象。
 *
 * @param {WebAssembly.Memory} memory wasm 线性内存
 * @param {Object} wasiExports 需要提供 `_malloc` / `_free`（cjc 产物导出名可能带下划线，
 *                             调用方按实际导出名传入）
 * @returns {Object} 可直接放进 `importObject` 的对象（模块名 `env`）
 */
export function createWebnetImports(memory, wasiExports) {
  const malloc = wasiExports._malloc || wasiExports.malloc;
  const free = wasiExports._free || wasiExports.free;
  if (typeof malloc !== "function" || typeof free !== "function") {
    throw new Error("webnet: 需要 wasm 导出 _malloc/_free");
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

  return {
    env: {
      three_web_http_request: threeWebHttpRequest,
      three_web_free: (ptr) => free(ptr),
    },
  };
}
