/**
 * @file std.net 地址类型（three.cj-cxx wasm32-wasi 实现）
 * @brief 提供引擎与 httpclient4cj 所需的 SocketAddress / IPSocketAddress / IPAddress 面。
 * @explain 纯数据结构实现，不依赖宿主；地址文本格式与标准库一致
 * （IPv4 为 "a.b.c.d:port"，IPv6 为 "[host]:port"）。
 */
package std.net

import std.convert.*

/**
 * @brief IP 地址（最小实现：保留文本形式并支持基础判断）
 */
public class IPAddress <: ToString & Equatable<IPAddress> & Hashable {
    private let _host: String

    public init(host: String) {
        this._host = host
    }

    public static func parse(s: String): IPAddress {
        return IPAddress(s)
    }

    public static func tryParse(s: String): ?IPAddress {
        return Some(IPAddress(s))
    }

    public static func resolve(domain: String): Array<IPAddress> {
        return [IPAddress(domain)]
    }

    public func toString(): String {
        return this._host
    }

    public func isIPv4(): Bool {
        return !this._host.contains(":")
    }

    public func isIPv6(): Bool {
        return this._host.contains(":")
    }

    public func getAddressBytes(): Array<Byte> {
        return Array<Byte>()
    }

    public func hashCode(): Int64 {
        return this._host.hashCode()
    }

    public operator func ==(rhs: IPAddress): Bool {
        return this._host == rhs._host
    }

    public operator func !=(rhs: IPAddress): Bool {
        return !(this == rhs)
    }
}

/**
 * @brief 协议无关的 Socket 地址抽象
 */
sealed abstract class SocketAddress <: ToString & Equatable<SocketAddress> & Hashable {
    public open func toString(): String {
        return ""
    }

    public open func getAddressBytes(): Array<Byte> {
        return Array<Byte>()
    }

    public open func hashCode(): Int64 {
        return this.toString().hashCode()
    }

    public open operator func ==(rhs: SocketAddress): Bool {
        return this.toString() == rhs.toString()
    }

    public open operator func !=(rhs: SocketAddress): Bool {
        return !(this == rhs)
    }
}

/**
 * @brief IP 协议 Socket 地址（IP + 端口）
 */
public class IPSocketAddress <: SocketAddress {
    private let _host: String
    private let _port: UInt16
    private let _address: IPAddress

    public init(address: String, port: UInt16) {
        this._host = address
        this._port = port
        this._address = IPAddress(address)
    }

    public init(address: IPAddress, port: UInt16) {
        this._host = address.toString()
        this._port = port
        this._address = address
    }

    public init(address: Array<Byte>, port: UInt16) {
        var text = ""
        for (i in 0..address.size) {
            if (i > 0) {
                text = text + "."
            }
            text = text + address[i].toString()
        }
        this._host = text
        this._port = port
        this._address = IPAddress(text)
    }

    public prop address: IPAddress {
        get() {
            return this._address
        }
    }

    public prop port: UInt16 {
        get() {
            return this._port
        }
    }

    public prop size: Int64 {
        get() {
            return 0
        }
    }

    internal prop hostText: String {
        get() {
            return this._host
        }
    }

    public static func parse(s: String): IPSocketAddress {
        let addr = parseParts(s)
        return IPSocketAddress(addr[0], UInt16.parse(addr[1]))
    }

    public static func tryParse(s: String): ?IPSocketAddress {
        try {
            return Some(parse(s))
        } catch (_: Exception) {
            return None
        }
    }

    public override func getAddressBytes(): Array<Byte> {
        return this._address.getAddressBytes()
    }

    public override func toString(): String {
        if (this._host.contains(":")) {
            return "[${this._host}]:${this._port}"
        }
        return "${this._host}:${this._port}"
    }

    public override func hashCode(): Int64 {
        return this.toString().hashCode()
    }

    public override operator func ==(rhs: SocketAddress): Bool {
        return this.toString() == rhs.toString()
    }

    public operator func ==(rhs: IPSocketAddress): Bool {
        return this._host == rhs._host && this._port == rhs._port
    }

    public operator func !=(rhs: IPSocketAddress): Bool {
        return !(this == rhs)
    }
}

/**
 * @brief 解析 "host:port" / "[host]:port" 文本
 * @return (host, portText)
 */
func parseParts(s: String): (String, String) {
    let text = s.trimAscii()
    if (text.startsWith("[")) {
        if (let Some(end) <- text.indexOf("]")) {
            let host = text[1..end]
            var portText = ""
            if (let Some(colon) <- text.indexOf("]", end)) {
                if (colon + 1 < text.size && text[colon + 1] == b':') {
                    portText = text[colon + 2..text.size]
                }
            }
            return (host, portText)
        }
    }
    if (let Some(colon) <- text.lastIndexOf(":")) {
        return (text[0..colon], text[colon + 1..text.size])
    }
    return (text, "0")
}
