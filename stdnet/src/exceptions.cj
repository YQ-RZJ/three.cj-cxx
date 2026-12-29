/**
 * @file std.net 异常类型（three.cj-cxx wasm32-wasi 实现）
 * @brief 与仓颉标准库 std.net 对齐的异常面，供引擎网络子系统直接捕获。
 */
package std.net

import std.io.*

/**
 * @brief 套接字相关异常
 */
public class SocketException <: IOException {
    public init() {
        super("SocketException")
    }

    public init(message: String) {
        super(message)
    }
}

/**
 * @brief 套接字操作超时异常
 */
public class SocketTimeoutException <: Exception {
    public init() {
        super("SocketTimeoutException")
    }

    public init(message: String) {
        super(message)
    }
}
