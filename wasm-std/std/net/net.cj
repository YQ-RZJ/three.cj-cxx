package std.net

import std.core.*
import std.collection.*
import std.time.*

public open class SocketAddress <: ToString {
    public open func toString(): String {
        return ""
    }

    public operator func ==(other: SocketAddress): Bool {
        return refEq(this, other)
    }
}

public class IPSocketAddress <: SocketAddress {
    public let host: String
    public let port: UInt16

    public init(host: String, port: UInt16) {
        this.host = host
        this.port = port
    }

    public init(address: IPAddress, port: UInt16) {
        this.host = address.toString()
        this.port = port
    }

    public override func toString(): String {
        return "${this.host}:${this.port}"
    }
}

public class IPAddress <: ToString {
    private let value: String

    public init(value: String) {
        this.value = value
    }

    public static func resolve(domain: String): Array<IPAddress> {
        throw SocketException("DNS resolution is not supported by the WebAssembly/WASI target")
    }

    public func toString(): String {
        return this.value
    }
}

public open class SocketException <: Exception {
    public init(message: String) {
        super(message)
    }
}

public class SocketTimeoutException <: SocketException {
    public init(message: String) {
        super(message)
    }
}

public class TcpSocket {
    private var _closed: Bool = false
    private var _readTimeout: Option<Duration> = None
    private var _writeTimeout: Option<Duration> = None

    public mut prop readTimeout: Option<Duration> {
        get() {
            return this._readTimeout
        }
        set(value) {
            this._readTimeout = value
        }
    }

    public mut prop writeTimeout: Option<Duration> {
        get() {
            return this._writeTimeout
        }
        set(value) {
            this._writeTimeout = value
        }
    }

    public init(host: String, port: UInt16) {
    }

    public init(address: SocketAddress) {
    }

    public func connect(): Unit {
        throw SocketException("TCP connect is not supported by the WebAssembly/WASI target")
    }

    public func connect(timeout!: Option<Duration>): Unit {
        throw SocketException("TCP connect is not supported by the WebAssembly/WASI target")
    }

    public func read(buffer: Array<Byte>): Int64 {
        throw SocketException("TCP read is not supported by the WebAssembly/WASI target")
    }

    public func write(buffer: Array<Byte>): Unit {
        throw SocketException("TCP write is not supported by the WebAssembly/WASI target")
    }

    public func close(): Unit {
        this._closed = true
    }

    public func isClosed(): Bool {
        return this._closed
    }
}

public class TcpServerSocket {
    private var _closed: Bool = false

    public init(bindAt!: UInt16) {
    }

    public func bind(): Unit {
        throw SocketException("TCP server bind is not supported by the WebAssembly/WASI target")
    }

    public func accept(): TcpSocket {
        throw SocketException("TCP server accept is not supported by the WebAssembly/WASI target")
    }

    public func close(): Unit {
        this._closed = true
    }
}

public class UdpSocket {
    private var _closed: Bool = false

    public init(bindAt!: UInt16) {
    }

    public func bind(): Unit {
        throw SocketException("UDP bind is not supported by the WebAssembly/WASI target")
    }

    public func sendTo(address: SocketAddress, data: Array<Byte>): Unit {
        throw SocketException("UDP send is not supported by the WebAssembly/WASI target")
    }

    public func receiveFrom(buffer: Array<Byte>): (SocketAddress, Int64) {
        throw SocketException("UDP receive is not supported by the WebAssembly/WASI target")
    }

    public func close(): Unit {
        this._closed = true
    }
}
