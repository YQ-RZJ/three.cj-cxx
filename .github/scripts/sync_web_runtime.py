#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Publish the cxx browser host bridges into three.cj/web-runtime/vendor."""

import argparse
import os
import shutil
import sys


CXX_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def _default_engine():
    parent = os.path.dirname(CXX_ROOT)
    for name in ("three.cj", "three"):
        cand = os.path.join(parent, name)
        if os.path.isdir(cand):
            return cand
    return os.path.join(parent, "three.cj")


DEFAULT_ENGINE = _default_engine()
DEFAULT_DIST = os.path.join(CXX_ROOT, "dist")

# 复制后需要把 dist 相对路径改写为 vendor 同目录引用的宿主桥 JS
PATH_REWRITES = {
    "webgl.js": [("../dist/emscripten_gl_module.js", "./emscripten_gl_module.js")],
    "webgpu.js": [("../dist/wgpu_schema.js", "./wgpu_schema.js")],
}


def copy_one(src, dst, dry_run):
    if not os.path.isfile(src):
        print("[ERROR] missing source: " + src)
        raise SystemExit(2)
    print(("[DRY-RUN] " if dry_run else "[COPY] ") + src + " -> " + dst)
    if not dry_run:
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copy2(src, dst)


def main():
    ap = argparse.ArgumentParser(description="Sync cxx web bridges into three.cj/web-runtime/vendor")
    ap.add_argument("--engine", default=DEFAULT_ENGINE)
    ap.add_argument("--dist", default=DEFAULT_DIST)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    engine = os.path.abspath(args.engine)
    dist = os.path.abspath(args.dist)
    vendor = os.path.join(engine, "web-runtime", "vendor")
    if not os.path.isdir(engine):
        print("[ERROR] engine directory not found: " + engine)
        return 2

    copy_one(os.path.join(dist, "emscripten_gl_module.js"),
             os.path.join(vendor, "emscripten_gl_module.js"), args.dry_run)
    copy_one(os.path.join(dist, "emscripten_gl_module.wasm"),
             os.path.join(vendor, "emscripten_gl_module.wasm"), args.dry_run)
    copy_one(os.path.join(CXX_ROOT, "webgl", "webgl.js"),
             os.path.join(vendor, "webgl.js"), args.dry_run)
    copy_one(os.path.join(CXX_ROOT, "webgpu", "webgpu.js"),
             os.path.join(vendor, "webgpu.js"), args.dry_run)
    copy_one(os.path.join(dist, "wgpu_schema.js"),
             os.path.join(vendor, "wgpu_schema.js"), args.dry_run)
    copy_one(os.path.join(CXX_ROOT, "webwindow", "webwindow.js"),
             os.path.join(vendor, "webwindow.js"), args.dry_run)
    copy_one(os.path.join(CXX_ROOT, "webaudio", "webaudio.js"),
             os.path.join(vendor, "webaudio.js"), args.dry_run)
    copy_one(os.path.join(CXX_ROOT, "webnet", "webnet.js"),
             os.path.join(vendor, "webnet.js"), args.dry_run)
    copy_one(os.path.join(CXX_ROOT, "webnet", "net_client.js"),
             os.path.join(vendor, "net_client.js"), args.dry_run)
    copy_one(os.path.join(CXX_ROOT, "webnet", "webnet_worker.js"),
             os.path.join(vendor, "webnet_worker.js"), args.dry_run)

    if not args.dry_run:
        for name, rewrites in PATH_REWRITES.items():
            path = os.path.join(vendor, name)
            text = open(path, "r", encoding="utf-8").read()
            for old, new in rewrites:
                text = text.replace(old, new)
            open(path, "w", encoding="utf-8", newline="\n").write(text)
    print("[OK] web runtime vendor synchronized into " + vendor)
    return 0


if __name__ == "__main__":
    sys.exit(main())
