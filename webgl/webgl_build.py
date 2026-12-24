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
DEFAULT_CJCJ = Path(r"C:\venv\cjcj-wasm")
DEFAULT_EMSDK = Path(r"C:\venv\emsdk")


def run(cmd: list[str], cwd: Path) -> int:
    print("[RUN] " + " ".join(str(x) for x in cmd))
    return subprocess.run([str(x) for x in cmd], cwd=str(cwd)).returncode


def main() -> int:
    ap = argparse.ArgumentParser(description="Build three.cj WASI WebGL2 bridge")
    ap.add_argument("--dist", default=str(CXX_ROOT / "dist"))
    ap.add_argument("--cjcj-wasm", default=str(DEFAULT_CJCJ))
    ap.add_argument("--emsdk", default=str(DEFAULT_EMSDK))
    ap.add_argument("--skip-js", action="store_true")
    args = ap.parse_args()

    dist_dir = Path(args.dist).resolve()
    cjcj = Path(args.cjcj_wasm)
    emsdk = Path(args.emsdk)
    generated = ROOT / "generated"
    generated.mkdir(parents=True, exist_ok=True)
    dist_dir.mkdir(parents=True, exist_ok=True)

    rc = run([sys.executable, ROOT / "gen_gl_bridge.py", "--out-dir", generated], ROOT)
    if rc != 0:
        return rc

    clang = cjcj / "third_party" / "llvm" / "bin" / "clang.exe"
    ar = cjcj / "third_party" / "llvm" / "bin" / "llvm-ar.exe"
    sysroot = cjcj / "third_party" / "wasi-sysroot"
    em_include = emsdk / "upstream" / "emscripten" / "cache" / "sysroot" / "include"
    emcc = emsdk / "upstream" / "emscripten" / "emcc.exe"
    for path in (clang, ar, sysroot, em_include, emcc):
        if not path.exists():
            print(f"[ERROR] missing {path}")
            return 2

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
    for src in (wrappers, generated / "gl_proc.cpp", ROOT / "webgl_context_wasi.cpp"):
        obj = build_dir / (src.stem + ".o")
        rc = run([
            clang, "--target=wasm32-wasi", f"--sysroot={sysroot}",
            "-I", em_include, "-I", ROOT,
            "-Wno-nullability-completeness", "-Wno-shift-op-parentheses",
            "-Wno-return-type",
            "-std=c++17", "-O2", "-c", src, "-o", obj,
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
