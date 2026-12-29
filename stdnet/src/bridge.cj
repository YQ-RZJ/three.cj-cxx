/**
 * @file wasm 宿主 WebSocket 桥声明（与 three.cj-cxx/webnet/webnet.js 的 env 导入 ABI 一致）
 * @brief std.net 的 wasm 实现把 TcpSocket 桥接到宿主 WebSocket。
 *
 * 宿主提供以下 env 导入（浏览器侧由 web-runtime/vendor/webnet.js 实现，
 * Node 测试宿主由 test/wasm_smoke/run_wasi.mjs 实现）：
 *   three_web_ws_open(url, protocols) -> handle(>0) | 0
 *   three_web_ws_close(handle, code, reason) -> void
 *   three_web_ws_dispose(handle) -> void
 *   three_web_ws_state(handle) -> i32 (0 CONNECTING / 1 OPEN / 2 CLOSING / 3 CLOSED / 4 无效)
 *   three_web_ws_send(handle, data, len, isBinary) -> i32 (1 成功/已排队，0 失败)
 *   three_web_ws_recv(handle, buf, cap) -> i32 (>0 字节数，0 暂无数据，-1 已关闭/失败)
 *   three_web_ws_error(handle, buf, cap) -> i32 (1 取到 NUL 结尾错误文本，0 无)
 *
 * 阻塞语义由宿主自行决定：
 *   - 浏览器宿主为异步轮询桥（open 立即返回、recv 无数据返回 0）；
 *   - Node 宿主实现同步阻塞（open 等到握手完成、recv 等到数据或关闭），
 *     因此面向 native 语义编写的引擎代码在同一份 std.net 源码上保持阻塞行为。
 */
package std.net

foreign func three_web_ws_open(url: CString, protocols: CString): Int32
foreign func three_web_ws_close(handle: Int32, code: Int32, reason: CString): Unit
foreign func three_web_ws_dispose(handle: Int32): Unit
foreign func three_web_ws_state(handle: Int32): Int32
foreign func three_web_ws_send(handle: Int32, data: CPointer<UInt8>, len: Int32, isBinary: Int32): Int32
foreign func three_web_ws_recv(handle: Int32, buf: CPointer<UInt8>, cap: Int32): Int32
foreign func three_web_ws_error(handle: Int32, buf: CPointer<UInt8>, cap: Int32): Int32

/**
 * @brief 构造要打开的 WebSocket URL
 * @explain host 以 ws:// 或 wss:// 开头时直接作为 URL（port 忽略），
 * 否则拼成 ws://<host>:<port>/；host 内可带路径（如 "example.com/ws"）。
 */
func _wsBuildUrl(host: String, port: UInt16): String {
    if (host.startsWith("ws://") || host.startsWith("wss://")) {
        return host
    }
    var authority = host
    var path = "/"
    if (let Some(pos) <- host.indexOf("/")) {
        authority = host[0..pos]
        path = host[pos..host.size]
    }
    return "ws://${authority}:${port}${path}"
}

/**
 * @brief 打开宿主 WebSocket 连接
 * @return 句柄（>0 成功；0 失败）
 */
func _wsOpen(url: String): Int32 {
    let cUrl = unsafe { LibC.mallocCString(url) }
    let cProto = unsafe { LibC.mallocCString("") }
    let h = unsafe { three_web_ws_open(cUrl, cProto) }
    unsafe {
        LibC.free(cUrl)
        LibC.free(cProto)
    }
    return h
}

func _wsClose(handle: Int32): Unit {
    if (handle <= 0) {
        return
    }
    let cReason = unsafe { LibC.mallocCString("") }
    unsafe {
        three_web_ws_close(handle, 1000, cReason)
        three_web_ws_dispose(handle)
        LibC.free(cReason)
    }
}

func _wsState(handle: Int32): Int32 {
    return unsafe { three_web_ws_state(handle) }
}

func _wsSend(handle: Int32, data: Array<Byte>): Bool {
    let len = data.size
    if (len <= 0) {
        return true
    }
    let h = unsafe { acquireArrayRawData(data) }
    let rc = unsafe { three_web_ws_send(handle, h.pointer, Int32(len), 1) }
    unsafe { releaseArrayRawData(h) }
    return rc != 0
}

func _wsRecv(handle: Int32, buffer: Array<Byte>): Int64 {
    if (buffer.size <= 0) {
        return 0
    }
    let h = unsafe { acquireArrayRawData(buffer) }
    let n = unsafe { three_web_ws_recv(handle, h.pointer, Int32(buffer.size)) }
    unsafe { releaseArrayRawData(h) }
    if (n < 0) {
        return -1
    }
    return Int64(n)
}

func _wsLastError(handle: Int32): String {
    let cap: Int64 = 256
    let ptr = unsafe { LibC.malloc<UInt8>(count: cap) }
    if (ptr.isNull()) {
        return ""
    }
    let has = unsafe { three_web_ws_error(handle, ptr, Int32(cap)) }
    var out = ""
    if (has != 0) {
        var len: Int64 = 0
        while (len < cap - 1) {
            let b = unsafe { (ptr + len).read() }
            if (b == 0u8) {
                break
            }
            len += 1
        }
        if (len > 0) {
            let arr = Array<UInt8>(len, repeat: 0u8)
            for (i in 0..len) {
                arr[i] = unsafe { (ptr + i).read() }
            }
            out = String.fromUtf8(arr)
        }
    }
    unsafe { LibC.free(ptr) }
    return out
}
