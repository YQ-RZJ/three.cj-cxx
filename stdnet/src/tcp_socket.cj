/**
 * @file std.net.TcpSocket 的 wasm32-wasi 实现
 * @brief 浏览器环境没有原始 TCP，通过宿主 WebSocket 桥（env.three_web_ws_*）提供
 *        TCP 字节流语义：一次 write 对应一条二进制 WebSocket 消息，read 按到达顺序
 *        从字节队列分片读出。
 *
 * 阻塞策略：
 *   - Node 测试宿主把宿主导入实现为同步阻塞（open 等握手完成、recv 等数据/关闭），
 *     此时代码层面表现为标准库的阻塞语义；
 *   - 浏览器宿主为异步事件循环，open 立即返回句柄、recv 无数据返回 0，
 *     调用方需按轮询方式使用（与 three.cj 原 wasm 后端的非阻塞约定一致）。
 */
package std.net

import std.core.*
import std.time.*

public class TcpSocket <: Resource & Equatable<TcpSocket> & Hashable & ToString {
    private var _host: String
    private var _port: UInt16
    private var _handle: Int32 = 0
    private var _closed: Bool = false
    private var _eof: Bool = false
    private var _readTimeout: ?Duration = None
    private var _writeTimeout: ?Duration = None

    public init(address: SocketAddress) {
        if (let Some(ip) <- (address as IPSocketAddress)) {
            this._host = ip.hostText
            this._port = ip.port
        } else {
            throw SocketException("TcpSocket: unsupported socket address")
        }
    }

    public init(address: SocketAddress, localAddress!: ?SocketAddress) {
        if (let Some(ip) <- (address as IPSocketAddress)) {
            this._host = ip.hostText
            this._port = ip.port
        } else {
            throw SocketException("TcpSocket: unsupported socket address")
        }
    }

    public init(address: String, port: UInt16) {
        this._host = address
        this._port = port
    }

    public mut prop readTimeout: ?Duration {
        get() {
            return this._readTimeout
        }
        set(value) {
            this._readTimeout = value
        }
    }

    public mut prop writeTimeout: ?Duration {
        get() {
            return this._writeTimeout
        }
        set(value) {
            this._writeTimeout = value
        }
    }

    public prop localAddress: SocketAddress {
        get() {
            return IPSocketAddress("0.0.0.0", 0)
        }
    }

    public prop remoteAddress: SocketAddress {
        get() {
            return IPSocketAddress(this._host, this._port)
        }
    }

    public func connect(timeout!: ?Duration = None): Unit {
        if (this._closed) {
            throw SocketException("TcpSocket is closed")
        }
        if (this._handle > 0) {
            return
        }
        let url = _wsBuildUrl(this._host, this._port)
        let h = _wsOpen(url)
        if (h <= 0) {
            throw SocketException("Failed to connect to ${this._host}:${this._port}")
        }
        this._handle = h
        this._eof = false
    }

    public func read(buffer: Array<Byte>): Int64 {
        if (buffer.size <= 0) {
            throw SocketException("TcpSocket.read: buffer is empty")
        }
        if (this._closed || this._handle <= 0) {
            throw SocketException("TcpSocket is not connected")
        }
        let n = _wsRecv(this._handle, buffer)
        if (n < 0) {
            // 对端关闭 / 读取失败：按标准库流语义返回 0 表示 EOF
            this._eof = true
            return 0
        }
        return n
    }

    public func write(payload: Array<Byte>): Unit {
        if (this._closed || this._handle <= 0) {
            throw SocketException("TcpSocket is not connected")
        }
        if (payload.size <= 0) {
            return
        }
        if (!_wsSend(this._handle, payload)) {
            let detail = _wsLastError(this._handle)
            if (detail.size > 0) {
                throw SocketException("TcpSocket.write failed: ${detail}")
            }
            throw SocketException("TcpSocket.write failed")
        }
    }

    public func close(): Unit {
        let h = this._handle
        this._handle = 0
        this._closed = true
        if (h > 0) {
            _wsClose(h)
        }
    }

    public func isClosed(): Bool {
        return this._closed || this._eof
    }

    public func hashCode(): Int64 {
        return this.toString().hashCode()
    }

    public func toString(): String {
        return "TcpSocket(${this._host}:${this._port})"
    }

    public operator func ==(other: TcpSocket): Bool {
        return refEq(this, other)
    }

    public operator func !=(other: TcpSocket): Bool {
        return !(this == other)
    }
}
