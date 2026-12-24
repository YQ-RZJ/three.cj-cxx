#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Build the WASI std shims owned by three.cj-cxx-hub.

The cjcj WASI distribution does not ship std.net or std.regex. This command
builds the Cangjie packages from ``wasm-std/std`` and the C++ regex bridge
from ``wasm-std/three_regex.cpp``. All artifacts go to ``dist/`` in this
repository; nothing is written into the separate three.cj checkout.
"""

import argparse
import os
import subprocess
import sys


CXX_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DEFAULT_DIST = os.path.join(CXX_ROOT, "dist")
DEFAULT_OBJ = os.path.join(CXX_ROOT, "build", "wasm-std")
DEFAULT_WASM_HOME = r"C:\venv\cjcj-wasm"
STD_ROOT = os.path.join(CXX_ROOT, "wasm-std", "std")


def run(cmd, env, cwd):
    print("[RUN] " + " ".join(cmd))
    return subprocess.run(cmd, cwd=cwd, env=env).returncode


def main() -> int:
    ap = argparse.ArgumentParser(description="Build three.cj WASI std shims")
    ap.add_argument("--wasm-home", default=os.environ.get("CJCJ_WASM_HOME", DEFAULT_WASM_HOME))
    ap.add_argument("--dist", default=DEFAULT_DIST, help="artifact output directory")
    ap.add_argument("--obj-dir", default=DEFAULT_OBJ, help="intermediate object directory")
    args = ap.parse_args()

    dist_dir = os.path.abspath(args.dist)
    obj_dir = os.path.abspath(args.obj_dir)
    clang = os.path.join(args.wasm_home, "third_party", "llvm", "bin", "clang.exe")
    ar = os.path.join(args.wasm_home, "third_party", "llvm", "bin", "llvm-ar.exe")
    cjc = os.path.join(args.wasm_home, "bin", "cjc.exe")
    sysroot = os.path.join(args.wasm_home, "third_party", "wasi-sysroot")

    for path in (clang, ar, cjc, sysroot, STD_ROOT):
        if not os.path.exists(path):
            print("[ERROR] missing " + path)
            return 2

    os.makedirs(dist_dir, exist_ok=True)
    os.makedirs(obj_dir, exist_ok=True)

    env = os.environ.copy()
    env["CANGJIE_HOME"] = args.wasm_home
    env["cjHeapSize"] = "4GB"
    env["PATH"] = os.pathsep.join([
        os.path.join(args.wasm_home, "runtime", "lib", "windows_x86_64_cjnative"),
        os.path.join(args.wasm_home, "lib", "windows_x86_64_cjnative"),
        os.path.join(args.wasm_home, "bin"),
        os.path.join(args.wasm_home, "tools", "bin"),
        os.path.join(args.wasm_home, "tools", "lib"),
        os.path.join(args.wasm_home, "third_party", "llvm", "bin"),
        os.path.join(args.wasm_home, "third_party", "python"),
        env.get("PATH", ""),
    ])

    regex_obj = os.path.join(obj_dir, "three_regex.o")
    regex_src = os.path.join(CXX_ROOT, "wasm-std", "three_regex.cpp")
    rc = run([
        clang, "--target=wasm32-wasi", f"--sysroot={sysroot}",
        "-std=c++17", "-fexceptions", "-fno-rtti", "-O2", "-DNDEBUG",
        "-c", regex_src, "-o", regex_obj,
    ], env, CXX_ROOT)
    if rc != 0:
        return rc

    regex_lib = os.path.join(dist_dir, "libthree_regex.a")
    if os.path.exists(regex_lib):
        os.remove(regex_lib)
    rc = run([ar, "rcs", regex_lib, regex_obj], env, CXX_ROOT)
    if rc != 0:
        return rc

    packages = [
        ("net", os.path.join(STD_ROOT, "net"), "libstd.net.a"),
        ("regex", os.path.join(STD_ROOT, "regex"), "libstd.regex.a"),
        ("collection.concurrent", os.path.join(STD_ROOT, "collection", "concurrent"),
         "libstd.collection.concurrent.a"),
    ]
    for name, source_dir, output_name in packages:
        output = os.path.join(dist_dir, output_name)
        if os.path.exists(output):
            os.remove(output)
        rc = run([
            cjc, "-p", source_dir,
            "--target=wasm32-unknown-wasi",
            "--output-dir", dist_dir,
            "--dy-std", "-O0", "-Woff", "unused",
            "--output-type=staticlib",
            "-o", output_name,
        ], env, CXX_ROOT)
        if rc != 0:
            print("[ERROR] failed to build std." + name)
            return rc

    print("[OK] WASI std shims -> " + dist_dir)
    return 0


if __name__ == "__main__":
    sys.exit(main())
