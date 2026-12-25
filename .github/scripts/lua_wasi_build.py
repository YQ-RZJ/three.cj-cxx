#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
lua_wasi_build.py —— 用 cjcj-wasm 自带 clang + wasi-sysroot 产出 wasm32-wasi 版 liblua.a

版本：Lua 5.5.1（替代 LuaJIT；本仓库只保留 5.5.1 源码树 lua-5.5.1/）

为什么不用 emscripten：
  本方案的目标是 cjcj 的 wasm32-wasi 目标（cjc 产物目录 wasm32-unknown-wasi），
  与 emscripten ABI 不同；cjcj-wasm 自带完整 wasi-sysroot（libc++/libc/crt），
  可直接用同一套 sysroot 编译 C/C++ 原生库，保证与仓颉 wasm 产物 ABI 一致。

为什么按 C++ 编译 Lua：
  wasi-libc 没有 setjmp.h，Lua 默认用 setjmp/longjmp 实现 LUAI_THROW/LUAI_TRY。
  Lua 官方支持按 C++ 编译（luaconf.h 对 __cplusplus 走 C 链接 API），
  但 cjcj-wasm 的 wasi-sysroot 未编入 C++ 异常运行时（无 __cxa_throw 等），
  因此按 C++ 编译时必须关闭异常（-fno-exceptions），并由
  lua-5.5.1/src/ldo.c 的 __wasi__ 分支提供无异常的 LUAI_THROW/LUAI_TRY 兜底。
  配套补丁：lua-5.5.1/src/luaconf.h 中 C++ 分支把 LUA_API 定义为 extern "C"
  （5.5.1 上游默认仍是 extern，按 C++ 编译会改名），使公开 API 保持 C 链接，
  仓颉 FFI 可按 C 名字链接。

产物：
  three.cj-cxx-hub/dist/liblua.a   （wasm32-wasi 静态库，C 链接 API）
默认按 wasm32-wasi-threads 变体编译（与引擎 cjpm --wasm-threads 配套）；
可用 --no-threads 回退到单线程 wasm32-wasi 变体。

用法：
  python .github/scripts/lua_wasi_build.py
  python .github/scripts/lua_wasi_build.py --no-threads  # wasm32-wasi 变体
"""
import argparse
import os
import subprocess
import sys

SCRIPT_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))  # three.cj-cxx
LUA_SRC = os.path.join(SCRIPT_DIR, "lua-5.5.1", "src")
COMPAT_SRC = os.path.join(SCRIPT_DIR, "lua-compat", "lua_compat.cpp")
# 仅来自外部参数/环境变量，脚本不含本机绝对路径
DEFAULT_WASM_HOME = os.environ.get("CJCJ_WASM_HOME", "")
DEFAULT_OUT = os.path.join(SCRIPT_DIR, "dist")
EXCLUDE = {"lua.c", "luac.c", "onelua.c"}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--wasm-home", default=DEFAULT_WASM_HOME,
                    help="cjcj-wasm 安装根目录（默认取环境变量 CJCJ_WASM_HOME）")
    ap.add_argument("--out", default=DEFAULT_OUT, help="liblua.a 输出目录")
    ap.add_argument("--objdir", default=os.path.join(os.environ.get("TEMP", "/tmp"), "lua551obj"))
    ap.add_argument("--no-threads", action="store_true", help="回退到单线程 wasm32-wasi 变体")
    args = ap.parse_args()

    if not args.wasm_home:
        print("missing: --wasm-home <cjcj-wasm>（或设置环境变量 CJCJ_WASM_HOME）")
        return 2

    triple = "wasm32-wasi" if args.no_threads else "wasm32-wasi-threads"
    cc = os.path.join(args.wasm_home, "third_party", "llvm", "bin", "clang.exe")
    ar = os.path.join(args.wasm_home, "third_party", "llvm", "bin", "llvm-ar.exe")
    sysroot = os.path.join(args.wasm_home, "third_party", "wasi-sysroot")
    for p in (cc, ar, sysroot, LUA_SRC, COMPAT_SRC):
        if not os.path.exists(p):
            print(f"missing: {p}")
            return 2

    os.makedirs(args.objdir, exist_ok=True)
    os.makedirs(args.out, exist_ok=True)

    cflags = [
        f"--target={triple}", f"--sysroot={sysroot}",
        *([] if args.no_threads else ["-pthread"]),
        f"-I{LUA_SRC}",
        "-x", "c++", "-std=c++17", "-fno-exceptions", "-fno-rtti",
        "-O2", "-DNDEBUG",
        # wasi-libc 缺信号/进程时钟/临时名支持，用 wasi 提供的仿真库（链接期需 -lwasi-emulated-*）
        "-D_WASI_EMULATED_SIGNAL", "-D_WASI_EMULATED_PROCESS_CLOCKS", "-DL_tmpnam=32",
    ]

    objs = []
    failed = []
    for name in sorted(os.listdir(LUA_SRC)):
        if not name.endswith(".c") or name in EXCLUDE:
            continue
        obj = os.path.join(args.objdir, name[:-2] + ".o")
        r = subprocess.run([cc, *cflags, "-c", os.path.join(LUA_SRC, name), "-o", obj],
                           capture_output=True, text=True)
        if r.returncode != 0:
            failed.append(name)
            print(f"FAILED {name}\n{r.stderr[:600]}")
        else:
            objs.append(obj)

    compat_obj = os.path.join(args.objdir, "lua_compat.o")
    r = subprocess.run([cc, *cflags, "-c", COMPAT_SRC, "-o", compat_obj],
                       capture_output=True, text=True)
    if r.returncode != 0:
        failed.append("lua_compat.cpp")
        print(f"FAILED lua_compat.cpp\n{r.stderr[:1200]}")
    else:
        objs.append(compat_obj)

    lib = os.path.join(args.out, "liblua.a")
    if os.path.exists(lib):
        os.remove(lib)
    subprocess.run([ar, "rcs", lib, *objs], check=True)
    print(f"compiled={len(objs)} failed={len(failed)} -> {lib} ({os.path.getsize(lib)} bytes)")
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(main())
