#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
build.py — three.cj-cxx wasm32-wasi 全库统一构建入口（跨平台）

编排 wasm32-wasi 构建脚本（.github/scripts/*.py 与 webgl/webgl_build.py），
支持全量或局部构建：

    python build.py                              # 全部 9 组（bgfx/jolt/imgui/miniaudio/lua/stdnet/tracy/webgl/webgpu）
    python build.py --groups bgfx,jolt            # 局部：只编指定组
    python build.py --groups lua --clean          # 清理该组 build 目录后重编
    python build.py --groups webgl --skip-webgl-js # 跳过 Emscripten JS 模块（仅编译 C++ 转发层）
    python build.py --groups webgpu               # WebGPU 宿主桥（无需 Emscripten）
    python build.py --cjcj-wasm D:/venv/cjcj-wasm --emsdk D:/venv/emsdk

工具链也可以通过环境变量指定：
    CJCJ_WASM_HOME  cjcj-wasm 发行版根目录（含 third_party/llvm 与 wasi-sysroot）
    EMSDK / EMSDK_HOME  Emscripten SDK 根目录（仅 webgl 组的 JS 模块需要）

产物：本仓库 dist/（静态库、WebGL 运行时产物）；
中间目录：build/wasm-*；
日志：logs/<group>.log，结束时打印汇总表。
清理产物请用 clean.py。
"""
import argparse
import os
import shutil
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))            # three.cj-cxx/
SCRIPTS = os.path.join(HERE, ".github", "scripts")

# 组 → 构建脚本 / 产物中间目录
GROUPS = ["bgfx", "jolt", "imgui", "miniaudio", "lua", "stdnet", "tracy", "webgl", "webgpu"]

# 组 → 构建中间目录（--clean 时删除）
GROUP_BUILD_DIRS = {
    "bgfx": "wasm-bgfx",
    "jolt": "wasm-jolt",
    "imgui": "wasm-imgui",
    "miniaudio": "wasm-miniaudio",
    "lua": "wasm-lua",
    "stdnet": "wasm-stdnet",
    "tracy": "wasm-tracy",
    "webgl": "wasm-webgl",
    "webgpu": "wasm-webgpu",
}

# 使用 wasi_libs_build.py 的组
BGFX_FAMILY = {"bgfx", "jolt", "imgui", "miniaudio"}


def script_path(group: str) -> str:
    """返回组对应的构建脚本路径。"""
    if group == "lua":
        return os.path.join(SCRIPTS, "lua_wasi_build.py")
    if group == "stdnet":
        return os.path.join(SCRIPTS, "stdnet_build.py")
    if group == "tracy":
        return os.path.join(SCRIPTS, "tracy_wasi_build.py")
    if group == "webgl":
        return os.path.join(HERE, "webgl", "webgl_build.py")
    if group == "webgpu":
        return os.path.join(HERE, "webgpu", "webgpu_build.py")
    return os.path.join(SCRIPTS, "wasi_libs_build.py")


def resolve_cjcj_wasm(args) -> str:
    path = args.cjcj_wasm or os.environ.get("CJCJ_WASM_HOME", "")
    if not path:
        sys.exit("[build] 未指定 cjcj-wasm 目录：请用 --cjcj-wasm <dir> 或设置环境变量 CJCJ_WASM_HOME")
    path = os.path.abspath(path)
    if not os.path.isdir(path):
        sys.exit(f"[build] cjcj-wasm 目录不存在: {path}")
    return path


def resolve_emsdk(args) -> str:
    path = (args.emsdk or os.environ.get("EMSDK")
            or os.environ.get("EMSDK_HOME") or "")
    return os.path.abspath(path) if path else ""


def clean_group(group: str) -> None:
    d = os.path.join(HERE, "build", GROUP_BUILD_DIRS[group])
    if os.path.isdir(d):
        shutil.rmtree(d, ignore_errors=True)
        print(f"    [clean] {os.path.relpath(d, HERE)}", flush=True)


def build_command(group: str, args, cjcj_wasm: str, emsdk: str) -> list:
    """构造单组构建命令。"""
    script = script_path(group)
    dist = os.path.join(HERE, "dist")
    if group in BGFX_FAMILY:
        return [sys.executable, script,
                "--libs", group,
                "--out", dist,
                "--cjcj-wasm", cjcj_wasm,
                "-j", str(args.jobs)]
    if group == "lua":
        return [sys.executable, script,
                "--wasm-home", cjcj_wasm,
                "--out", dist,
                "--objdir", os.path.join(HERE, "build", "wasm-lua")]
    if group == "stdnet":
        return [sys.executable, script,
                "--cjcj-wasm", cjcj_wasm,
                "--out", dist]
    if group == "tracy":
        return [sys.executable, script,
                "--cjcj-wasm", cjcj_wasm,
                "--dist", dist]
    if group == "webgl":
        cmd = [sys.executable, script,
               "--dist", dist,
               "--cjcj-wasm", cjcj_wasm]
        if args.skip_webgl_js:
            cmd.append("--skip-js")
        else:
            cmd += ["--emsdk", emsdk]
        return cmd
    if group == "webgpu":
        return [sys.executable, script,
                "--dist", dist,
                "--cjcj-wasm", cjcj_wasm]
    raise ValueError(f"unknown group: {group}")


def run_group(group: str, args, cjcj_wasm: str, emsdk: str, log_dir: str) -> bool:
    """调用单组构建脚本；返回是否成功。"""
    if args.clean:
        clean_group(group)
    cmd = build_command(group, args, cjcj_wasm, emsdk)
    log_file = os.path.join(log_dir, f"{group}.log")
    env = os.environ.copy()
    env["CMAKE_BUILD_PARALLEL_LEVEL"] = str(args.jobs)
    env["CJCJ_WASM_HOME"] = cjcj_wasm
    if emsdk:
        env.setdefault("EMSDK", emsdk)
        env.setdefault("EMSDK_HOME", emsdk)
    print(f"\n>>> [{group}]  (log: {os.path.relpath(log_file, HERE)})", flush=True)
    print(f"    $ {' '.join(os.path.relpath(c, HERE) if os.path.isabs(c) and c.startswith(HERE) else c for c in cmd)}",
          flush=True)
    t0 = time.time()
    with open(log_file, "w", encoding="utf-8", errors="replace") as log:
        proc = subprocess.run(cmd, cwd=HERE, env=env, stdout=log,
                              stderr=subprocess.STDOUT)
    dt = time.time() - t0
    ok = proc.returncode == 0
    print(f"<<< [{'OK' if ok else 'FAIL'}] {group}  {dt:.0f}s", flush=True)
    if not ok:
        try:
            with open(log_file, encoding="utf-8", errors="replace") as f:
                tail = f.readlines()[-30:]
            print("    ---- log tail ----")
            for line in tail:
                print("    " + line.rstrip())
        except OSError:
            pass
    return ok


def main():
    ap = argparse.ArgumentParser(
        description="three.cj-cxx wasm32-wasi 全库统一构建（详见文件头 docstring）",
        formatter_class=argparse.ArgumentDefaultsHelpFormatter)
    ap.add_argument("--groups", default=None,
                    help=f"逗号分隔，可选 {','.join(GROUPS)}（默认全部）")
    ap.add_argument("--cjcj-wasm", default=None,
                    help="cjcj-wasm 发行版根目录（默认取环境变量 CJCJ_WASM_HOME）")
    ap.add_argument("--emsdk", default=None,
                    help="Emscripten SDK 根目录（默认取环境变量 EMSDK / EMSDK_HOME）")
    ap.add_argument("--skip-webgl-js", action="store_true",
                    help="webgl 组跳过 Emscripten JS/WASM 模块生成（仅编译 libwebgl_glue.a）")
    ap.add_argument("--jobs", type=int, default=os.cpu_count() or 4,
                    help="并行编译任务数")
    ap.add_argument("--clean", action="store_true",
                    help="编译前清空所选组的 build/wasm-* 中间目录")
    args = ap.parse_args()

    groups = ([g.strip() for g in args.groups.split(",") if g.strip()]
              if args.groups else list(GROUPS))
    if not groups:
        sys.exit("[build] --groups 不能为空")
    for g in groups:
        if g not in GROUPS:
            sys.exit(f"[build] 未知组: {g}（可选 {','.join(GROUPS)}）")

    cjcj_wasm = resolve_cjcj_wasm(args)
    emsdk = ""
    if "webgl" in groups and not args.skip_webgl_js:
        emsdk = resolve_emsdk(args)
        if not emsdk:
            sys.exit("[build] webgl 组需要 Emscripten SDK：请用 --emsdk <dir>、设置 EMSDK/EMSDK_HOME，"
                     "或加 --skip-webgl-js 跳过 JS 模块")

    log_dir = os.path.join(HERE, "logs")
    os.makedirs(log_dir, exist_ok=True)

    results = []
    for g in groups:
        ok = run_group(g, args, cjcj_wasm, emsdk, log_dir)
        results.append((g, ok))

    print("\n" + "=" * 52)
    print(f"{'group':<12}{'result'}")
    print("-" * 52)
    fail = 0
    for g, ok in results:
        if not ok:
            fail += 1
        print(f"{g:<12}{'OK' if ok else 'FAIL'}")
    print("=" * 52)
    print(f"total: {len(results)} built, {fail} failed; logs in logs/")
    sys.exit(1 if fail else 0)


if __name__ == "__main__":
    main()
