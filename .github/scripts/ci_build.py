#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
ci_build.py — GitHub Actions / 本地 CI 的 wasm32-wasi 统一编排入口

职责：
  1) 调用根目录 build.py 执行全量或分组构建（产物进入 dist/）；
  2) 调用 collect_dist.py 将 dist/ 产物与宿主 JS 桥归包为
     dist/native-libs-wasm-<arch>-<mode>-<libtype>.zip。

用法：
  python .github/scripts/ci_build.py --cjcj-wasm <dir> --emsdk <dir>
  python .github/scripts/ci_build.py --cjcj-wasm <dir> --emsdk <dir> --groups lua,tracy
  python .github/scripts/ci_build.py --cjcj-wasm <dir> --no-package
"""
import argparse
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))            # .github/scripts/
CXX_ROOT = os.path.dirname(os.path.dirname(HERE))            # three.cj-cxx/


def main() -> int:
    ap = argparse.ArgumentParser(description="three.cj-cxx wasm32-wasi CI 构建与归包")
    ap.add_argument("--groups", default=None,
                    help="逗号分隔的构建组（默认全部，见 build.py --help）")
    ap.add_argument("--cjcj-wasm", default=None,
                    help="cjcj-wasm 发行版根目录（默认取环境变量 CJCJ_WASM_HOME）")
    ap.add_argument("--emsdk", default=None,
                    help="Emscripten SDK 根目录（默认取环境变量 EMSDK / EMSDK_HOME）")
    ap.add_argument("--skip-webgl-js", action="store_true",
                    help="跳过 Emscripten JS/WASM 模块生成")
    ap.add_argument("--jobs", type=int, default=os.cpu_count() or 4,
                    help="并行编译任务数")
    ap.add_argument("--arch", default="wasm32-wasi", help="产物包架构标记")
    ap.add_argument("--mode", default="release", help="产物包模式标记")
    ap.add_argument("--libtype", default="static", help="产物包库类型标记")
    ap.add_argument("--out", default=os.path.join(CXX_ROOT, "dist"),
                    help="归包输出目录")
    ap.add_argument("--no-package", action="store_true",
                    help="只构建，不调用 collect_dist.py 归包")
    args = ap.parse_args()

    build_cmd = [sys.executable, os.path.join(CXX_ROOT, "build.py"),
                 "--jobs", str(args.jobs)]
    if args.groups:
        build_cmd += ["--groups", args.groups]
    if args.cjcj_wasm:
        build_cmd += ["--cjcj-wasm", os.path.abspath(args.cjcj_wasm)]
    if args.emsdk:
        build_cmd += ["--emsdk", os.path.abspath(args.emsdk)]
    if args.skip_webgl_js:
        build_cmd.append("--skip-webgl-js")

    print("[ci] RUN " + " ".join(build_cmd), flush=True)
    rc = subprocess.call(build_cmd, cwd=CXX_ROOT)
    if rc != 0:
        print(f"[ci] build.py 失败，exit={rc}", flush=True)
        return rc
    if args.no_package:
        print("[ci] 跳过归包（--no-package）", flush=True)
        return 0

    collect_cmd = [sys.executable, os.path.join(HERE, "collect_dist.py"),
                   "--dist", os.path.join(CXX_ROOT, "dist"),
                   "--out", os.path.abspath(args.out),
                   "--arch", args.arch,
                   "--mode", args.mode,
                   "--libtype", args.libtype]
    print("[ci] RUN " + " ".join(collect_cmd), flush=True)
    rc = subprocess.call(collect_cmd, cwd=CXX_ROOT)
    if rc != 0:
        print(f"[ci] collect_dist.py 失败，exit={rc}", flush=True)
        return rc
    print("[ci] DONE wasm32-wasi 构建与归包完成", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
