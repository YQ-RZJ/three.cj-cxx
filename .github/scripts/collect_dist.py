#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
collect_dist.py — 将 wasm32-wasi 构建产物归包为 GitHub Actions 可发布的压缩包

从 dist/ 收集静态库与接口文件（*.a、*.cjo）以及 WebGL 宿主桥运行时，生成：

  <out>/native-libs-wasm-<arch>-<mode>-<libtype>.zip

包内结构：
  LICENSE
  wasm/<arch>/<mode>/<libtype>/   # dist/ 根目录下的静态库与接口文件（*.a / *.cjo，含 std.net）
  web-runtime/vendor/             # 浏览器宿主桥：
                                  #   emscripten_gl_module.js/.wasm、
                                  #   webgl.js、webgpu.js、wgpu_schema.js、
                                  #   webwindow.js、webaudio.js、webnet.js

使用方式：
  - wasm/<arch>/<mode>/<libtype>/* 可同步到引擎 three/libs/；
  - web-runtime/vendor/* 可同步到引擎 three/web-runtime/vendor/。
"""
import argparse
import glob
import os
import sys
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))            # .github/scripts/
CXX_ROOT = os.path.dirname(os.path.dirname(HERE))            # three.cj-cxx/

# 静态库与接口产物后缀
LIB_EXTS = (".a", ".cjo")

# 宿主桥 JS 源文件（仓库内 → 包内扁平文件名）
WEB_BRIDGES = [
    ("webgl/webgl.js", "webgl.js"),
    ("webgpu/webgpu.js", "webgpu.js"),
    ("webgpu/generated/wgpu_schema.js", "wgpu_schema.js"),
    ("webwindow/webwindow.js", "webwindow.js"),
    ("webaudio/webaudio.js", "webaudio.js"),
    ("webnet/webnet.js", "webnet.js"),
    ("webnet/net_client.js", "net_client.js"),
    ("webnet/webnet_worker.js", "webnet_worker.js"),
]

# 宿主桥 JS 内需要改写到同目录引用的 dist 路径（与 sync_web_runtime.py 一致）
INLINE_PATH_REWRITES = [
    ("../dist/emscripten_gl_module.js", "./emscripten_gl_module.js"),
    ("../dist/wgpu_schema.js", "./wgpu_schema.js"),
]


def main() -> int:
    ap = argparse.ArgumentParser(description="Collect/package three.cj-cxx wasm build artifacts")
    ap.add_argument("--dist", default=os.path.join(CXX_ROOT, "dist"),
                    help="构建产物目录（build.py 的 dist/）")
    ap.add_argument("--out", default=os.path.join(CXX_ROOT, "dist"),
                    help="zip 输出目录")
    ap.add_argument("--arch", default="wasm32-wasi", help="架构标记")
    ap.add_argument("--mode", default="release", help="模式标记")
    ap.add_argument("--libtype", default="static", help="库类型标记")
    args = ap.parse_args()

    dist = os.path.abspath(args.dist)
    out_dir = os.path.abspath(args.out)
    if not os.path.isdir(dist):
        sys.exit(f"[collect] 未找到构建产物目录: {dist}")
    os.makedirs(out_dir, exist_ok=True)

    pkg_name = f"native-libs-wasm-{args.arch}-{args.mode}-{args.libtype}.zip"
    pkg_path = os.path.join(out_dir, pkg_name)
    lib_member_root = f"wasm/{args.arch}/{args.mode}/{args.libtype}"

    entries = []
    # 1) dist/ 根目录下的静态库与接口文件（统一平铺，不再有 stdshim 子目录）
    for name in sorted(os.listdir(dist)):
        full = os.path.join(dist, name)
        if os.path.isfile(full) and name.lower().endswith(LIB_EXTS):
            entries.append((full, f"{lib_member_root}/{name}"))
    if not any(m.startswith(lib_member_root + "/") for _s, m in entries):
        sys.exit(f"[collect] dist/ 中没有可归包的库文件: {dist}")

    # 2) WebGL 运行时（Emscripten GL 模块 + 宿主桥 JS）
    em_js = os.path.join(dist, "emscripten_gl_module.js")
    em_wasm = os.path.join(dist, "emscripten_gl_module.wasm")
    web_members = []
    for src, name in WEB_BRIDGES:
        src_path = os.path.join(CXX_ROOT, src)
        if src in ("webgl/webgl.js", "webgpu/webgpu.js"):
            # 与 sync_web_runtime.py 保持一致：包内使用同目录引用
            with open(src_path, "r", encoding="utf-8") as f:
                text = f.read()
            for old, new in INLINE_PATH_REWRITES:
                text = text.replace(old, new)
            entries.append((text, f"web-runtime/vendor/{name}", True))
            web_members.append(name)
        else:
            entries.append((src_path, f"web-runtime/vendor/{name}"))
            web_members.append(name)
    if os.path.isfile(em_js):
        entries.append((em_js, "web-runtime/vendor/emscripten_gl_module.js"))
        web_members.append("emscripten_gl_module.js")
    if os.path.isfile(em_wasm):
        entries.append((em_wasm, "web-runtime/vendor/emscripten_gl_module.wasm"))
        web_members.append("emscripten_gl_module.wasm")

    # 3) 仓库 LICENSE
    license_path = os.path.join(CXX_ROOT, "LICENSE")
    if os.path.isfile(license_path):
        entries.append((license_path, "LICENSE"))

    # 写入 zip（校验所有源文件存在）
    missing = []
    for item in entries:
        src, _member = item[0], item[1]
        if isinstance(src, str) and src and not os.path.isfile(src) and len(item) < 3:
            missing.append(src)
    if missing:
        sys.exit("[collect] 缺少归包源文件: " + ", ".join(sorted(set(missing))))

    if os.path.isfile(pkg_path):
        os.remove(pkg_path)
    with zipfile.ZipFile(pkg_path, "w", zipfile.ZIP_DEFLATED) as z:
        for item in entries:
            src, member = item[0], item[1]
            inline = len(item) > 2 and item[2]
            if inline:
                z.writestr(member, src)
            else:
                z.write(src, member)

    libs = sum(1 for item in entries if item[1].startswith(lib_member_root + "/"))
    print(f"[collect] {libs} libs/files + {len(web_members)} web runtime files -> {pkg_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
