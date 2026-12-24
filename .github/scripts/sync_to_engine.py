#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Synchronize cxx dist artifacts into the sibling three.cj engine.

The cxx repository owns dist/; the engine compiles against
three.cj/three/libs-wasm/. This script copies the rebuilt native archives to
that compile-time location. It does not copy the generated WebGL JS/WASM,
which the browser host loads directly from dist/.

Layout rules:
  dist/*.a                    -> three/libs-wasm/       (except std shims)
  dist/libstd.*.a             -> three/libs-wasm/stdshim/
  dist/libthree_regex.a       -> three/libs-wasm/stdshim/
  dist/std.*.cjo              -> three/libs-wasm/stdshim/
"""

import argparse
import os
import shutil
import sys


CXX_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DEFAULT_DIST = os.path.join(CXX_ROOT, "dist")
DEFAULT_ENGINE_LIBS = os.path.join(os.path.dirname(CXX_ROOT), "three", "libs-wasm")


def copy_file(src, dst_dir, dry_run):
    if not os.path.isfile(src):
        print("[WARN] missing " + src)
        return
    if not os.path.isdir(dst_dir):
        print("[ERROR] missing target directory: " + dst_dir)
        raise SystemExit(2)
    dst = os.path.join(dst_dir, os.path.basename(src))
    print(("[DRY-RUN] " if dry_run else "[COPY] ") + src + " -> " + dst)
    if not dry_run:
        shutil.copy2(src, dst)


def main():
    ap = argparse.ArgumentParser(description="Sync cxx dist into three/libs-wasm")
    ap.add_argument("--dist", default=DEFAULT_DIST)
    ap.add_argument("--engine-libs", default=DEFAULT_ENGINE_LIBS)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    dist = os.path.abspath(args.dist)
    engine_libs = os.path.abspath(args.engine_libs)
    stdshim = os.path.join(engine_libs, "stdshim")
    if not os.path.isdir(engine_libs):
        print("[ERROR] engine libs-wasm directory not found: " + engine_libs)
        return 2
    os.makedirs(stdshim, exist_ok=True)

    for name in sorted(os.listdir(dist)):
        src = os.path.join(dist, name)
        if not os.path.isfile(src):
            continue
        if name.startswith("libstd.") or name == "libthree_regex.a" or name.startswith("std.") and name.endswith(".cjo"):
            copy_file(src, stdshim, args.dry_run)
        elif name.endswith(".a"):
            copy_file(src, engine_libs, args.dry_run)

    print("[OK] dist synchronized into " + engine_libs)
    return 0


if __name__ == "__main__":
    sys.exit(main())
