#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Install three.cj WASI std shims into the cjcj-wasm toolchain.

cjcj-wasm does not ship std.net / std.regex / std.collection.concurrent for
wasm32-wasi. ``std_wasi_build.py`` builds those std packages into ``dist/``,
but cjc only accepts std packages from its own std module directory. This
script copies the shim .cjo/.a files into that directory. It never deletes
toolchain files.
"""

import argparse
import os
import shutil
import sys


CXX_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DEFAULT_WASM_HOME = r"C:\venv\cjcj-wasm"
DEFAULT_SOURCE = os.path.join(CXX_ROOT, "dist")

CJO_NAMES = ["std.net.cjo", "std.regex.cjo", "std.collection.concurrent.cjo"]

# The cjcj std module uses libcangjie-<package>.a names. libs-wasm/stdshim
# uses libstd.*.a names because they are also passed through -l: explicitly.
LIB_NAMES = [
    ("libstd.net.a", "libcangjie-std-net.a"),
    ("libstd.regex.a", "libcangjie-std-regex.a"),
    ("libstd.collection.concurrent.a", "libcangjie-std-collection.concurrent.a"),
    ("libthree_regex.a", "libthree_regex.a"),
]


def copy_one(src, dst_dir, dry_run, dst_name=None):
    if not os.path.isfile(src):
        print("[ERROR] missing source: " + src)
        return False
    if not os.path.isdir(dst_dir):
        print("[ERROR] missing target directory: " + dst_dir)
        return False
    dst = os.path.join(dst_dir, dst_name or os.path.basename(src))
    print(("[DRY-RUN] " if dry_run else "[COPY] ") + src + " -> " + dst)
    if not dry_run:
        shutil.copy2(src, dst)
    return True


def main():
    ap = argparse.ArgumentParser(description="Install WASI std shims into cjcj-wasm")
    ap.add_argument("--wasm-home", default=os.environ.get("CJCJ_WASM_HOME", DEFAULT_WASM_HOME))
    ap.add_argument("--source", default=DEFAULT_SOURCE)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    wasm_home = os.path.abspath(args.wasm_home)
    source = os.path.abspath(args.source)
    cjo_dir = os.path.join(wasm_home, "modules", "wasm32_wasi_cjnative", "std")
    lib_dir = os.path.join(wasm_home, "lib", "wasm32_wasi_cjnative")

    if not os.path.isdir(cjo_dir):
        print("[ERROR] WASI std module directory not found: " + cjo_dir)
        return 2
    if not os.path.isdir(lib_dir):
        print("[ERROR] WASI std library directory not found: " + lib_dir)
        return 2

    ok = True
    for name in CJO_NAMES:
        ok = copy_one(os.path.join(source, name), cjo_dir, args.dry_run) and ok
    for src_name, dst_name in LIB_NAMES:
        ok = copy_one(os.path.join(source, src_name), lib_dir, args.dry_run, dst_name) and ok
    if not ok:
        return 1
    print("[OK] WASI std shims installed into " + wasm_home)
    return 0


if __name__ == "__main__":
    sys.exit(main())
