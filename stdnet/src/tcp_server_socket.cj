/**
 * @file std.net.TcpServerSocket 的 wasm32-wasi 实现
 * @brief 浏览器 / WASI 不能监听 TCP 端口：保留完整公开面与类型，能力调用抛出
 *        SocketException（引擎的 SocketServer.bind 会捕获并返回 false）。
 */
package std.net

import std.core.*

public class TcpServerSocket <: Resource & ToString {
    private let _address: IPSocketAddress
    private var _closed: Bool = false
    private var _bound: Bool = false

    public init(bindAt!: UInt16) {
        this._address = IPSocketAddress("0.0.0.0", bindAt)
    }

    public init(bindAt!: SocketAddress) {
        if (let Some(ip) <- (bindAt as IPSocketAddress)) {
            this._address = ip
        } else {
            this._address = IPSocketAddress("0.0.0.0", 0)
        }
    }

    public prop localAddress: SocketAddress {
        get() {
            return this._address
        }
    }

    public mut prop backlogSize: Int64 {
        get() {
            return 0
        }
        set(_) {}
    }

    public mut prop reuseAddress: Bool {
        get() {
            return false
        }
        set(_) {}
    }

    public mut prop reusePort: Bool {
        get() {
            return false
        }
        set(_) {}
    }

    public mut prop bindToDevice: ?String {
        get() {
            return None
        }
        set(_) {}
    }

    public mut prop receiveBufferSize: Int64 {
        get() {
            return 0
        }
        set(_) {}
    }

    public mut prop sendBufferSize: Int64 {
        get() {
            return 0
        }
        set(_) {}
    }

    public func bind(): Unit {
        throw SocketException("TcpServerSocket.bind is not supported on wasm32-wasi (browsers cannot listen on TCP ports)")
    }

    public func accept(): TcpSocket {
        throw SocketException("TcpServerSocket.accept is not supported on wasm32-wasi (browsers cannot listen on TCP ports)")
    }

    public func accept(timeout!: ?Duration): TcpSocket {
        throw SocketException("TcpServerSocket.accept is not supported on wasm32-wasi (browsers cannot listen on TCP ports)")
    }

    public func close(): Unit {
        this._closed = true
        this._bound = false
    }

    public func isClosed(): Bool {
        return this._closed
    }

    public func toString(): String {
        return "TcpServerSocket(${this._address.toString()})"
    }
}
