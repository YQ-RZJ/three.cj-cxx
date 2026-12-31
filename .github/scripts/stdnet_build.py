#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
stdnet_build.py — 构建 wasm32-wasi 版 std.net（libstd.net.a + std.net.cjo）

为什么由 three.cj-cxx 提供 std.net：
  cjcj-wasm 0.0.9 只在 native / wasip2 / wasip3 提供 std.net，wasm32-wasi 目标
  没有 std.net。three.cj 的 src/network / httpclient4cj 直接 import std.net.*，
  因此这里用仓颉源码实现 std.net 公开面，并在 wasm 下把 TcpSocket 桥接到宿主
  WebSocket（env.three_web_ws_*，与 webnet/webnet.js 的 ABI 一致），使浏览器
  环境也能通过轮询桥获得真实的字节流收发能力。

产物（输出到 out 目录根，不再有 stdshim 子目录）：
  libstd.net.a                 wasm32-wasi 静态库
  std.net.cjo                  编译接口（供 cjc/cjpm 解析 import std.net.*）

用法：
  python .github/scripts/stdnet_build.py --cjcj-wasm <cjcj-wasm> [--out dist]
"""

import argparse
import os
import platform
import shutil
import subprocess
import sys

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except AttributeError:
    pass

HERE = os.path.dirname(os.path.abspath(__file__))            # .github/scripts/
CXX_ROOT = os.path.dirname(os.path.dirname(HERE))            # three.cj-cxx/
SRC_DIR = os.path.join(CXX_ROOT, "stdnet", "src")
DEFAULT_OUT = os.path.join(CXX_ROOT, "dist")


def find_cjc(cjcj_wasm):
    for name in ("cjc.exe", "cjc"):
        cand = os.path.join(cjcj_wasm, "bin", name)
        if os.path.isfile(cand):
            return cand
    return None


def host_platform_dir():
    """cjcj-wasm 宿主运行库目录名（runtime/lib/<host> 与 lib/<host>）。"""
    if os.name == "nt":
        return "windows_x86_64_cjnative"
    machine = platform.machine().lower()
    if machine in ("aarch64", "arm64"):
        return "linux_aarch64_cjnative"
    return "linux_x86_64_cjnative"


def build_env(cjcj_wasm):
    env = os.environ.copy()
    env["CANGJIE_HOME"] = cjcj_wasm
    host_dir = host_platform_dir()
    prepend = [
        os.path.join(cjcj_wasm, "runtime", "lib", host_dir),
        os.path.join(cjcj_wasm, "lib", host_dir),
        os.path.join(cjcj_wasm, "bin"),
        os.path.join(cjcj_wasm, "tools", "bin"),
        os.path.join(cjcj_wasm, "tools", "lib"),
        os.path.join(cjcj_wasm, "third_party", "llvm", "bin"),
        os.path.join(cjcj_wasm, "third_party", "python"),
    ]
    prepend = [p for p in prepend if os.path.isdir(p)]
    env["PATH"] = os.pathsep.join(prepend + [env.get("PATH", "")])
    if os.name != "nt":
        # Linux 下 cjc 依赖 bin/ 内的动态库，需要经 LD_LIBRARY_PATH 暴露
        bin_dir = os.path.join(cjcj_wasm, "bin")
        old = env.get("LD_LIBRARY_PATH", "")
        env["LD_LIBRARY_PATH"] = os.pathsep.join([p for p in (bin_dir, old) if p])
    return env


def main():
    ap = argparse.ArgumentParser(description="build wasm32-wasi std.net")
    ap.add_argument("--cjcj-wasm", default=os.environ.get("CJCJ_WASM_HOME", ""),
                    help="cjcj wasm 发行版根目录（默认取环境变量 CJCJ_WASM_HOME）")
    ap.add_argument("--out", default=DEFAULT_OUT, help="产物输出目录")
    args = ap.parse_args()

    if not args.cjcj_wasm or not os.path.isdir(args.cjcj_wasm):
        sys.exit("[stdnet] 未找到 cjcj-wasm 目录：请用 --cjcj-wasm <dir> 或设置 CJCJ_WASM_HOME")
    cjc = find_cjc(args.cjcj_wasm)
    if not cjc:
        sys.exit("[stdnet] 未找到 cjc：%s/bin/cjc(.exe)" % args.cjcj_wasm)
    files = sorted(
        os.path.join(SRC_DIR, n)
        for n in os.listdir(SRC_DIR)
        if n.endswith(".cj")
    )
    if not files:
        sys.exit("[stdnet] 源码目录为空：%s" % SRC_DIR)

    out_dir = os.path.abspath(args.out)
    os.makedirs(out_dir, exist_ok=True)
    cmd = [
        cjc,
        "--target=wasm32-unknown-wasi",
        "--wasm-threads",
        "--output-type=staticlib",
        "--output-dir", out_dir,
        "-Woff", "unused",
        "-Woff", "parser",
        "-O2",
    ] + files
    print("[stdnet] RUN " + " ".join(cmd), flush=True)
    rc = subprocess.call(cmd, env=build_env(args.cjcj_wasm))
    if rc != 0:
        sys.exit("[stdnet] cjc 编译失败，exit=%d" % rc)

    lib = os.path.join(out_dir, "libstd.net.a")
    cjo = os.path.join(out_dir, "std.net.cjo")
    for path in (lib, cjo):
        if not os.path.isfile(path):
            sys.exit("[stdnet] 缺少产物：%s" % path)

    # 清理旧布局遗留的 stdshim/ 子目录（产物统一平铺在 out 根目录）
    shim_dir = os.path.join(out_dir, "stdshim")
    if os.path.isdir(shim_dir):
        shutil.rmtree(shim_dir, ignore_errors=True)
    print("[stdnet] OK -> %s" % out_dir)
    return 0


if __name__ == "__main__":
    sys.exit(main())
