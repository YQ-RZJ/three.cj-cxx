#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Build the WASI WebGL2 bridge artifacts.

Outputs:
  generated/gl_wrappers.cpp       GL C entry points used by bgfx
  generated/gl_proc.cpp           three_webgl_get_proc_address
  dist/emscripten_gl_module.js/.wasm
                                  Emscripten GL JS imports, exposed via Module
  dist/libwebgl_glue.a
                                  C++ forwarding layer for the final engine link
"""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parent
CXX_ROOT = ROOT.parent
# 工具链目录仅来自外部参数/环境变量，脚本不含任何本机绝对路径
DEFAULT_CJCJ = os.environ.get("CJCJ_WASM_HOME", "")
DEFAULT_EMSDK = os.environ.get("EMSDK") or os.environ.get("EMSDK_HOME") or ""


def run(cmd: list[str], cwd: Path) -> int:
    print("[RUN] " + " ".join(str(x) for x in cmd))
    return subprocess.run([str(x) for x in cmd], cwd=str(cwd)).returncode


def main() -> int:
    ap = argparse.ArgumentParser(description="Build three.cj WASI WebGL2 bridge")
    ap.add_argument("--dist", default=str(CXX_ROOT / "dist"))
    ap.add_argument("--cjcj-wasm", default=DEFAULT_CJCJ,
                    help="cjcj-wasm 安装根目录（默认取环境变量 CJCJ_WASM_HOME）")
    ap.add_argument("--emsdk", default=DEFAULT_EMSDK,
                    help="emsdk 安装根目录（默认取环境变量 EMSDK / EMSDK_HOME）")
    ap.add_argument("--skip-js", action="store_true")
    args = ap.parse_args()

    if not args.cjcj_wasm:
        print("[ERROR] 未指定 cjcj-wasm 目录：请用 --cjcj-wasm <dir> 或设置 CJCJ_WASM_HOME")
        return 2
    if not args.emsdk:
        print("[ERROR] 未指定 emsdk 目录：请用 --emsdk <dir> 或设置 EMSDK / EMSDK_HOME")
        return 2

    dist_dir = Path(args.dist).resolve()
    cjcj = Path(args.cjcj_wasm)
    emsdk = Path(args.emsdk)
    generated = ROOT / "generated"
    generated.mkdir(parents=True, exist_ok=True)
    dist_dir.mkdir(parents=True, exist_ok=True)

    exe = ".exe" if os.name == "nt" else ""
    clang = cjcj / "third_party" / "llvm" / "bin" / ("clang" + exe)
    ar = cjcj / "third_party" / "llvm" / "bin" / ("llvm-ar" + exe)
    sysroot = cjcj / "third_party" / "wasi-sysroot"
    em_include = emsdk / "upstream" / "emscripten" / "cache" / "sysroot" / "include"
    emcc = emsdk / "upstream" / "emscripten" / ("emcc" + exe)
    for path in (clang, ar, sysroot, emcc):
        if not path.exists():
            print(f"[ERROR] missing {path}")
            return 2
    if not em_include.exists():
        # 新装的 emsdk 可能尚未生成 sysroot 缓存，调用一次 emcc --version 触发
        run([emcc, "--version"], CXX_ROOT)
    if not em_include.exists():
        print(f"[ERROR] missing {em_include}")
        return 2

    rc = run([
        sys.executable, ROOT / "gen_gl_bridge.py",
        "--out-dir", generated,
        "--webgl-include", em_include / "webgl",
    ], ROOT)
    if rc != 0:
        return rc

    wrappers = generated / "gl_wrappers.cpp"
    names = sorted(set(re.findall(r"\bemscripten_(gl\w+)", wrappers.read_text(encoding="utf-8"))))
    probe = generated / "gl_probe.c"
    lines = [
        "#include <webgl/webgl1.h>",
        "#include <webgl/webgl1_ext.h>",
        "#include <webgl/webgl2.h>",
        "#include <webgl/webgl2_ext.h>",
        "void* fns[] = {",
    ]
    lines.extend(f"  (void*)emscripten_{name}," for name in names)
    lines.extend(["};", "int main(void) { return (int)(long)fns[0]; }", ""])
    probe.write_text("\n".join(lines), encoding="ascii")

    js_module = dist_dir / "emscripten_gl_module.js"
    js_wasm = dist_dir / "emscripten_gl_module.wasm"
    if not args.skip_js:
        rc = run([
            emcc, probe,
            "-o", js_module,
            "-sMAX_WEBGL_VERSION=2",
            "-sMIN_WEBGL_VERSION=2",
            "-sFULL_ES3=1",
            "-sGL_ENABLE_GET_PROC_ADDRESS=1",
            "-sMODULARIZE=1",
            "-sEXPORT_ES6=1",
            "-sASSERTIONS=0",
            "-O0",
        ], ROOT)
        if rc != 0:
            return rc

        text = js_module.read_text(encoding="utf-8")
        # 宿主 wasm 使用共享内存（--wasm-threads），Emscripten 生成的
        # UTF8ArrayToString 会把 SharedArrayBuffer 视图直接交给
        # TextDecoder.decode，浏览器会抛 TypeError；改为先拷贝到非共享缓冲。
        decode_expr = "UTF8Decoder.decode(heapOrArray.subarray(idx, endPtr))"
        if decode_expr not in text:
            print("[ERROR] cannot find TextDecoder call in generated JS")
            return 3
        text = text.replace(
            decode_expr,
            "UTF8Decoder.decode(heapOrArray.buffer instanceof SharedArrayBuffer "
            "? new Uint8Array(heapOrArray.subarray(idx, endPtr)) "
            ": heapOrArray.subarray(idx, endPtr))",
        )
        marker = "  return Module;"
        pos = text.rfind(marker)
        if pos < 0:
            print("[ERROR] cannot find MODULARIZE return point in generated JS")
            return 3
        inject = (
            "  Module['__wasmImports'] = wasmImports;\n"
            "  Module['__GL'] = GL;\n"
            "  Module['__rebindMemory'] = (mem, mallocFn, freeFn) => {\n"
            "    memory = wasmMemory = mem;\n"
            "    _malloc = mallocFn;\n"
            "    _free = freeFn;\n"
            "    updateMemoryViews();\n"
            "  };\n"
        )
        js_module.write_text(text[:pos] + inject + text[pos:], encoding="utf-8")

    build_dir = CXX_ROOT / "build" / "wasm-webgl"
    build_dir.mkdir(parents=True, exist_ok=True)
    objects: list[str] = []
    # imgui_impl_web.cpp：wasm32-wasi 的 ImGui 平台后端（替代 imgui_impl_sdl3），
    # 需与 cimgui 的 wasi 构建保持相同的宏与头文件路径。
    cimgui = CXX_ROOT / "cimgui"
    extra_flags = {
        "imgui_impl_web": [
            "-std=c++20",
            "-I", cimgui, "-I", cimgui / "imgui",
            "-DIMGUI_DISABLE_MULTI_VIEWPORTS",
            "-DCIMGUI_VARGS0",
            "-DIMGUI_DISABLE_DEFAULT_SHELL_FUNCTIONS",
        ],
        "bgfx_debug_text": [
            "-I", CXX_ROOT / "bgfx.cmake" / "bgfx" / "include",
        ],
    }
    for src in (wrappers, generated / "gl_proc.cpp",
                ROOT / "webgl_context_wasi.cpp", ROOT / "imgui_impl_web.cpp",
                ROOT / "bgfx_debug_text.cpp"):
        obj = build_dir / (src.stem + ".o")
        rc = run([
            clang, "--target=wasm32-wasi-threads", "-pthread",
            f"--sysroot={sysroot}",
            "-I", em_include, "-I", ROOT,
            "-Wno-nullability-completeness", "-Wno-shift-op-parentheses",
            "-Wno-return-type",
            "-std=c++17", "-O2", "-c", src, "-o", obj,
            *extra_flags.get(src.stem, []),
        ], CXX_ROOT)
        if rc != 0:
            return rc
        objects.append(str(obj))

    glue = build_dir / "libwebgl_glue.a"
    if glue.exists():
        glue.unlink()
    rc = run([ar, "rcs", glue, *objects], CXX_ROOT)
    if rc != 0:
        return rc

    dist_dir.mkdir(parents=True, exist_ok=True)
    (dist_dir / "libwebgl_glue.a").write_bytes(glue.read_bytes())
    print(f"[OK] WebGL bridge -> {glue}")
    print(f"[OK] installed -> {dist_dir / 'libwebgl_glue.a'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
