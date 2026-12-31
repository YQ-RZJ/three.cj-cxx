#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Build the WASI WebGPU bridge artifacts.

Outputs:
  generated/wgpu_schema.js        enum values + wasm32 struct layouts (from webgpu.h)
  generated/wgpu_layout_check.cpp static_assert verification of the layouts
  dist/libwebgpu_glue.a           callback trampoline + surface/availability shim
  dist/wgpu_schema.js             schema copy loaded by webgpu.js

The WebGPU C API entry points themselves are implemented in `webgpu.js` on top
of the browser WebGPU JS API; this script only needs the cjcj-wasm toolchain
(no Emscripten).
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parent
CXX_ROOT = ROOT.parent
DEFAULT_CJCJ = os.environ.get("CJCJ_WASM_HOME", "")
DEFAULT_HEADER = CXX_ROOT / "bgfx.cmake" / "bgfx" / "3rdparty" / "dawn" / "include" / "webgpu" / "webgpu.h"


def run(cmd: list, cwd: Path) -> int:
    print("[RUN] " + " ".join(str(x) for x in cmd))
    return subprocess.run([str(x) for x in cmd], cwd=str(cwd)).returncode


def main() -> int:
    ap = argparse.ArgumentParser(description="Build three.cj WASI WebGPU bridge")
    ap.add_argument("--dist", default=str(CXX_ROOT / "dist"))
    ap.add_argument("--cjcj-wasm", default=DEFAULT_CJCJ,
                    help="cjcj-wasm 安装根目录（默认取环境变量 CJCJ_WASM_HOME）")
    args = ap.parse_args()

    if not args.cjcj_wasm:
        print("[ERROR] 未指定 cjcj-wasm 目录：请用 --cjcj-wasm <dir> 或设置环境变量 CJCJ_WASM_HOME")
        return 2

    dist_dir = Path(args.dist).resolve()
    cjcj = Path(args.cjcj_wasm)
    generated = ROOT / "generated"
    generated.mkdir(parents=True, exist_ok=True)
    dist_dir.mkdir(parents=True, exist_ok=True)

    exe = ".exe" if os.name == "nt" else ""
    clang = cjcj / "third_party" / "llvm" / "bin" / ("clang" + exe)
    ar = cjcj / "third_party" / "llvm" / "bin" / ("llvm-ar" + exe)
    sysroot = cjcj / "third_party" / "wasi-sysroot"
    for path in (clang, ar, sysroot):
        if not path.exists():
            print(f"[ERROR] missing {path}")
            return 2
    if not DEFAULT_HEADER.exists():
        print(f"[ERROR] missing {DEFAULT_HEADER}")
        return 2

    # 1) schema generation + C layout verification
    rc = run([
        sys.executable, ROOT / "gen_wgpu_schema.py",
        "--header", DEFAULT_HEADER,
        "--out-dir", generated,
    ], ROOT)
    if rc != 0:
        return rc

    rc = run([
        clang, "--target=wasm32-wasi", f"--sysroot={sysroot}",
        "-std=c++20", "-I", CXX_ROOT / "bgfx.cmake" / "bgfx" / "3rdparty",
        "-fsyntax-only", generated / "wgpu_layout_check.cpp",
    ], CXX_ROOT)
    if rc != 0:
        print("[ERROR] generated wgpu schema layout does not match webgpu.h")
        return rc

    # 2) C++ shim (callback trampolines + surface/availability)
    build_dir = CXX_ROOT / "build" / "wasm-webgpu"
    build_dir.mkdir(parents=True, exist_ok=True)
    obj = build_dir / "webgpu_context_wasi.o"
    rc = run([
        clang, "--target=wasm32-wasi-threads", "-pthread",
        f"--sysroot={sysroot}",
        "-I", CXX_ROOT / "bgfx.cmake" / "bgfx" / "3rdparty",
        "-I", ROOT,
        "-std=c++17", "-O2", "-c", ROOT / "webgpu_context_wasi.cpp", "-o", obj,
    ], CXX_ROOT)
    if rc != 0:
        return rc

    glue = build_dir / "libwebgpu_glue.a"
    if glue.exists():
        glue.unlink()
    rc = run([ar, "rcs", glue, obj], CXX_ROOT)
    if rc != 0:
        return rc

    (dist_dir / "libwebgpu_glue.a").write_bytes(glue.read_bytes())
    (dist_dir / "wgpu_schema.js").write_bytes((generated / "wgpu_schema.js").read_bytes())
    print(f"[OK] WebGPU bridge -> {glue}")
    print(f"[OK] installed -> {dist_dir / 'libwebgpu_glue.a'}")
    print(f"[OK] schema -> {dist_dir / 'wgpu_schema.js'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
