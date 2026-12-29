/**
 * @file std.net.UdpSocket 的 wasm32-wasi 实现
 * @brief 浏览器 / WASI 没有原始 UDP：保留完整公开面与类型，能力调用抛出
 *        SocketException（引擎的 SocketUdp / ReliableChannel 会捕获并返回 false）。
 */
package std.net

import std.core.*

public class UdpSocket <: Resource & ToString {
    private let _address: IPSocketAddress
    private var _closed: Bool = false
    private var _remote: ?SocketAddress = None
    private var _receiveTimeout: ?Duration = None
    private var _sendTimeout: ?Duration = None

    public init(bindAt!: UInt16 = 0) {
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

    public prop remoteAddress: ?SocketAddress {
        get() {
            return this._remote
        }
    }

    public mut prop receiveTimeout: ?Duration {
        get() {
            return this._receiveTimeout
        }
        set(value) {
            this._receiveTimeout = value
        }
    }

    public mut prop sendTimeout: ?Duration {
        get() {
            return this._sendTimeout
        }
        set(value) {
            this._sendTimeout = value
        }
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
        throw SocketException("UdpSocket.bind is not supported on wasm32-wasi (browsers provide no raw UDP)")
    }

    public func connect(remote: SocketAddress): Unit {
        throw SocketException("UdpSocket.connect is not supported on wasm32-wasi (browsers provide no raw UDP)")
    }

    public func disconnect(): Unit {
        this._remote = None
    }

    public func sendTo(recipient: SocketAddress, payload: Array<Byte>): Unit {
        throw SocketException("UdpSocket.sendTo is not supported on wasm32-wasi (browsers provide no raw UDP)")
    }

    public func receiveFrom(buffer: Array<Byte>): (SocketAddress, Int64) {
        throw SocketException("UdpSocket.receiveFrom is not supported on wasm32-wasi (browsers provide no raw UDP)")
    }

    public func send(payload: Array<Byte>): Unit {
        throw SocketException("UdpSocket.send is not supported on wasm32-wasi (browsers provide no raw UDP)")
    }

    public func receive(buffer: Array<Byte>): Int64 {
        throw SocketException("UdpSocket.receive is not supported on wasm32-wasi (browsers provide no raw UDP)")
    }

    public func close(): Unit {
        this._closed = true
    }

    public func isClosed(): Bool {
        return this._closed
    }

    public func toString(): String {
        return "UdpSocket(${this._address.toString()})"
    }
}
