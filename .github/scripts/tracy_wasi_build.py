#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Build the Tracy client for wasm32-wasi-threads into this repo's dist/.

The engine consumes the result as three/libs/libtracyc.a after a
manual sync.  The socket layer is replaced by three_tracy_* host imports
(WebSocket channel); the browser host lives in
three.cj-cxx/webnet/net_client.js + webnet_worker.js (Worker +
SharedArrayBuffer) and the TCP<->WebSocket relay is
three.cj/scripts/tracy_wasm_bridge.py.
"""

import argparse
import os
import subprocess
import sys


CXX_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
TRACY_ROOT = os.path.join(CXX_ROOT, "tracy")
PUBLIC = os.path.join(TRACY_ROOT, "public")
DIST_DIR = os.path.join(CXX_ROOT, "dist")
BUILD_DIR = os.path.join(CXX_ROOT, "build", "wasm-tracy")


def exe(name):
    return name + (".exe" if os.name == "nt" else "")


def main():
    ap = argparse.ArgumentParser(description="构建 wasm32-wasi Tracy 客户端静态库")
    ap.add_argument("--cjcj-wasm", default=os.environ.get("CJCJ_WASM_HOME", ""))
    ap.add_argument("--dist", default=DIST_DIR)
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args()

    if not args.cjcj_wasm:
        sys.exit("[ERROR] 需要 --cjcj-wasm 或 CJCJ_WASM_HOME")
    cjcj = os.path.abspath(args.cjcj_wasm)
    clang = os.path.join(cjcj, "third_party", "llvm", "bin", exe("clang++"))
    ar = os.path.join(cjcj, "third_party", "llvm", "bin", exe("llvm-ar"))
    sysroot = os.path.join(cjcj, "third_party", "wasi-sysroot")
    source = os.path.join(PUBLIC, "TracyClient.cpp")
    out = os.path.abspath(os.path.join(args.dist, "libtracyc.a"))
    obj = os.path.join(BUILD_DIR, "TracyClient.o")

    for path in (clang, ar, source, sysroot):
        if not os.path.exists(path):
            sys.exit("[ERROR] 缺少构建依赖: %s" % path)

    if os.path.isfile(out) and not args.force:
        source_mtime = max(
            os.path.getmtime(os.path.join(PUBLIC, "TracyClient.cpp")),
            os.path.getmtime(os.path.join(PUBLIC, "wasi", "TracyWasi.hpp")),
            os.path.getmtime(os.path.join(PUBLIC, "wasi", "TracySocketWasi.cpp")),
        )
        if os.path.getmtime(out) >= source_mtime:
            print("[SKIP] %s 已是最新" % out)
            return 0

    os.makedirs(BUILD_DIR, exist_ok=True)
    os.makedirs(os.path.dirname(out), exist_ok=True)

    common = [
        "--target=wasm32-wasip1",
        "--sysroot=%s" % sysroot,
        "-std=c++17",
        "-O2",
        "-pthread",
        "-I%s" % PUBLIC,
        "-I%s" % os.path.join(PUBLIC, "common"),
        "-I%s" % os.path.join(PUBLIC, "client"),
        "-I%s" % os.path.join(PUBLIC, "wasi"),
        "-DTRACY_ENABLE",
        "-DTRACY_NO_BROADCAST",
        "-DTRACY_NO_EXIT",
        "-DTRACY_NO_SAMPLING",
        "-DTRACY_NO_CALLSTACK",
        "-DTRACY_NO_SYSTEM_TRACING",
        "-DTRACY_NO_FRAME_IMAGE",
        "-DTRACY_NO_CODE_TRANSFER",
        "-DTRACY_NO_CRASH_HANDLER",
        "-DTRACY_NO_CONTEXT_SWITCH",
        "-DTRACY_NO_WAIT_STACKS",
        "-DTRACY_DELAYED_INIT",
        "-DTRACY_MANUAL_LIFETIME",
        "-DTRACY_PLATFORM_HEADER=\"TracyWasi.hpp\"",
        "-D_WASI_EMULATED_GETPID",
    ]

    print("[BUILD] TracyClient.cpp -> %s" % out)
    result = subprocess.run(
        [clang] + common + ["-c", source, "-o", obj],
        cwd=CXX_ROOT,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if result.returncode != 0:
        print(result.stdout[-8000:])
        sys.exit("[ERROR] Tracy wasm 编译失败，exit=%d" % result.returncode)

    result = subprocess.run(
        [ar, "rcs", out, obj],
        cwd=CXX_ROOT,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if result.returncode != 0:
        print(result.stdout[-4000:])
        sys.exit("[ERROR] Tracy 静态库归档失败，exit=%d" % result.returncode)

    print("[OK] %s (%d bytes)" % (out, os.path.getsize(out)))
    print("[NEXT] python .github/scripts/sync_to_engine.py  # 复制 dist/*.a 到 three/libs/")
    return 0


if __name__ == "__main__":
    sys.exit(main())
