#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
lua4cj 编译 + 打包脚本
========================================
把 Lua 5.5.x 源码（cxx/lua-5.5.1/src）编译为静态库并打包 zip。

矩阵：
  平台   EMSCRIPTEN（wasm） / LINUX / WINDOWS / OSX（本机原生）
  架构   x86_64 / arm64（原生仅本机架构；EMSCRIPTEN 固定 wasm32，忽略架构）
  模式   release / debug
  库类型 static（shared 暂不支持，自动跳过）

产物：
  output/lua/<platform>-<arch>-<mode>-<libtype>/liblua.a
  dist/lua4cj-<platform>-<arch>-<mode>-<libtype>.zip  (include/ + lib/liblua.a)

说明：
  - 源码排除 lua.c / luac.c / onelua.c（含 main 的独立程序），仅编
    核心 + 标准库，产出 liblua.a 供仓颉侧 FFI 链接；
  - EMSCRIPTEN 用 emsdk 的 emcc / emar；native 用本机 cc / ar；
  - generic 配置（不定义 LUA_USE_POSIX/DLOPEN/READLINE），因此
    package.loadlib（dlopen）在 wasm 下自动禁用，符合浏览器环境。

用法：
  python lua_build.py --platforms EMSCRIPTEN --emsdk C:/venv/emsdk \
      --modes release --libtype static --batch
  python lua_build.py --platforms WINDOWS --modes release --libtype static
"""

import argparse
import os
import platform as _platform
import shutil
import subprocess
import sys
import zipfile

# CI-PATCH: GitHub Windows runner 默认 cp1252 stdout，中文输出会 UnicodeEncodeError
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except AttributeError:
    pass

# --libs 选择性构建（ci_build.py 扫描 _ALLOWED_LIBS 分发）
_ALLOWED_LIBS = ["lua"]

# ---------------------------------------------------------------------------
# 常量
# ---------------------------------------------------------------------------
SCRIPT_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))  # cxx 根
LUA_SRC    = os.path.join(SCRIPT_DIR, "lua-5.5.1", "src")
OUTPUT_DIR = os.path.join(SCRIPT_DIR, "output", "lua")
DIST_DIR   = os.path.join(SCRIPT_DIR, "dist")

ALL_PLATFORMS = ["EMSCRIPTEN", "LINUX", "WINDOWS", "OSX"]
ALL_MODES     = ["release", "debug"]
ALL_ARCHES    = ["x86_64", "arm64"]
ALL_LIBTYPES  = ["static"]

# 公开头文件（打包 include/）
HEADERS = ["lua.h", "luaconf.h", "lauxlib.h", "lualib.h", "lua.hpp"]
# 含 main 的独立程序，不编入库
EXCLUDE_SRC = {"lua.c", "luac.c", "onelua.c"}


# ---------------------------------------------------------------------------
# 小工具
# ---------------------------------------------------------------------------
def is_windows():
    return os.name == "nt"


def exe_suffix():
    return ".exe" if is_windows() else ""


def find_tool(name):
    p = shutil.which(name)
    return os.path.abspath(p) if p else None


def detect_host():
    s = _platform.system().lower()
    if "windows" in s:
        return "WINDOWS"
    if "darwin" in s:
        return "OSX"
    if "linux" in s:
        return "LINUX"
    return "OTHER"


def machine_arch():
    m = _platform.machine().lower()
    if m in ("aarch64", "arm64"):
        return "arm64"
    if m in ("x86_64", "amd64"):
        return "x86_64"
    return m


def _fwd(p):
    return p.replace("\\", "/") if p else p


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------
def parse_args():
    ap = argparse.ArgumentParser(
        prog="lua_build.py",
        description="lua4cj 编译 + 打包脚本（Lua 5.5.x 源码 → 静态库 → zip）",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    ap.add_argument("--platforms", default=",".join(ALL_PLATFORMS),
                    help="编译平台清单，逗号分隔: " + ",".join(ALL_PLATFORMS))
    ap.add_argument("--modes", default=",".join(ALL_MODES),
                    help="编译模式清单，逗号分隔: release,debug")
    ap.add_argument("--arches", default=",".join(ALL_ARCHES),
                    help="架构清单，逗号分隔: x86_64,arm64（原生仅本机架构）")
    ap.add_argument("--libtype", default=",".join(ALL_LIBTYPES),
                    help="库类型清单：static（shared 暂不支持，自动跳过）")
    ap.add_argument("--emsdk", default=None,
                    help="Emscripten SDK 路径（EMSCRIPTEN 平台，或环境变量 EMSDK）")
    # ci_build.py 会无条件透传以下两个参数，需接受（本脚本不使用）
    ap.add_argument("--ndk", default=None, help=argparse.SUPPRESS)
    ap.add_argument("--ohos-sdk", default=None, help=argparse.SUPPRESS)
    ap.add_argument("--jobs", type=int, default=os.cpu_count() or 4,
                    help="并行编译任务数（当前顺序编译，参数保留）")
    ap.add_argument("--dist", default=DIST_DIR, help="zip 输出目录（默认 cxx/dist/）")
    ap.add_argument("--clean", action="store_true",
                    help="编译前清空 output/lua/")
    ap.add_argument("--batch", "--no-interactive", dest="batch", action="store_true",
                    help="非交互模式：缺 SDK 的平台直接跳过并告警")
    ap.add_argument("--stop-on-error", action="store_true",
                    help="任一组合编译失败即停止")
    ap.add_argument("--skip-package", action="store_true",
                    help="只编译，不打包 zip")
    ap.add_argument("--libs", default=None,
                    help="逗号分隔的库清单：lua（默认=编译）")
    return ap.parse_args()


def parse_libs_arg(libs_str):
    if not libs_str:
        return list(_ALLOWED_LIBS)
    wanted = [s.strip().lower() for s in libs_str.split(",") if s.strip()]
    unknown = [w for w in wanted if w not in _ALLOWED_LIBS]
    if unknown:
        sys.exit("[lua] --libs 未知库名: %s（可选：%s）"
                 % (",".join(unknown), ",".join(_ALLOWED_LIBS)))
    return [w for w in _ALLOWED_LIBS if w in set(wanted)]


# ---------------------------------------------------------------------------
# SDK / 工具链探测
# ---------------------------------------------------------------------------
def resolve_emsdk(args):
    v = args.emsdk or os.environ.get("EMSDK")
    return os.path.normpath(v) if v else None


def probe_emsdk(emsdk):
    """返回 (emcc, emar)。兼容新版 emsdk 的 .exe 包装器。"""
    suffixes = [".exe", ".bat", ""] if is_windows() else ["", ".exe"]
    for base in (os.path.join(emsdk, "upstream", "emscripten"), emsdk):
        for s in suffixes:
            emcc = os.path.join(base, "emcc" + s)
            if not os.path.exists(emcc):
                continue
            for ar_name in ("emar", "llvm-ar"):
                ar = os.path.join(base, ar_name + s)
                if os.path.exists(ar):
                    return emcc, ar
            return emcc, None
    raise RuntimeError("无法在 emsdk 中找到 emcc/emar: %s" % emsdk)


def probe_native_cc(platform):
    """返回 (cc, ar) 或 (None, None)。native 仅本机架构。"""
    if platform == "OSX":
        cc = find_tool("clang") or find_tool("cc")
        ar = find_tool("ar") or find_tool("llvm-ar")
    elif platform == "LINUX":
        cc = find_tool("cc") or find_tool("gcc") or find_tool("clang")
        ar = find_tool("ar") or find_tool("llvm-ar")
    else:  # WINDOWS：优先 MinGW 风格（clang/gcc），不支持纯 MSVC
        cc = find_tool("clang") or find_tool("gcc")
        ar = find_tool("llvm-ar") or find_tool("ar")
    return (cc, ar) if (cc and ar) else (None, None)


def can_build(platform, host, ctx):
    if platform == "EMSCRIPTEN":
        if ctx.get("emsdk"):
            return True, ""
        return False, "缺少 Emscripten SDK 路径（--emsdk / EMSDK）"
    if platform == "LINUX":
        if host != "LINUX":
            return False, "LINUX 目标需要在 Linux 主机上编译"
        cc, ar = probe_native_cc(platform)
        return (True, "") if cc else (False, "未找到 cc/ar")
    if platform == "OSX":
        if host != "OSX":
            return False, "OSX 必须在 macOS 上编译"
        cc, ar = probe_native_cc(platform)
        return (True, "") if cc else (False, "未找到 clang/ar")
    if platform == "WINDOWS":
        if host != "WINDOWS":
            return False, "WINDOWS 目标需要在 Windows 主机上编译"
        cc, ar = probe_native_cc(platform)
        return (True, "") if cc else (False, "未找到 clang/gcc（不支持纯 MSVC）")
    return False, "未知平台: %s" % platform


# ---------------------------------------------------------------------------
# 编译
# ---------------------------------------------------------------------------
def source_files():
    if not os.path.isdir(LUA_SRC):
        raise RuntimeError("Lua 源码目录不存在: %s" % LUA_SRC)
    files = sorted(f for f in os.listdir(LUA_SRC)
                   if f.endswith(".c") and f not in EXCLUDE_SRC)
    if not files:
        raise RuntimeError("未找到可编译的 .c 文件: %s" % LUA_SRC)
    return files


def mode_flags(mode):
    return ["-g", "-O0"] if mode == "debug" else ["-O2"]


def out_dir(platform, arch, mode, libtype):
    return os.path.join(OUTPUT_DIR, "%s-%s-%s-%s"
                        % (platform.lower(), arch, mode, libtype))


def build_one(platform, arch, mode, libtype, host, ctx, log_path):
    """编译 liblua.a。返回 (ok, lib_path)"""
    odir = out_dir(platform, arch, mode, libtype)
    os.makedirs(odir, exist_ok=True)

    if platform == "EMSCRIPTEN":
        cc, ar = probe_emsdk(ctx["emsdk"])
        flags = mode_flags(mode) + ["-std=gnu99"]
    else:
        cc, ar = probe_native_cc(platform)
        if not cc or not ar:
            raise RuntimeError("native 工具链不可用")
        flags = mode_flags(mode) + ["-std=gnu99"]
        if platform in ("LINUX", "OSX"):
            flags.append("-fPIC")

    objs = []
    with open(log_path, "w", encoding="utf-8", errors="replace") as log:
        for name in source_files():
            src = os.path.join(LUA_SRC, name)
            obj = os.path.join(odir, name[:-2] + ".o")
            cmd = [cc, "-c"] + flags + ["-I", _fwd(LUA_SRC), _fwd(src), "-o", _fwd(obj)]
            log.write("$ " + " ".join(cmd) + "\n")
            log.flush()
            r = subprocess.run(cmd, stdout=log, stderr=subprocess.STDOUT)
            if r.returncode != 0:
                print("  [FAIL] 编译 %s（日志: %s）" % (name, log_path))
                return False, None
            objs.append(obj)

        lib = os.path.join(odir, "liblua.a")
        if os.path.exists(lib):
            os.remove(lib)  # 清掉旧归档，避免残留成员
        ar_cmd = [ar, "rcs", _fwd(lib)] + [_fwd(o) for o in objs]
        log.write("$ " + " ".join(ar_cmd) + "\n")
        log.flush()
        r = subprocess.run(ar_cmd, stdout=log, stderr=subprocess.STDOUT)
        if r.returncode != 0:
            print("  [FAIL] 归档 liblua.a（日志: %s）" % log_path)
            return False, None
    return True, lib


# ---------------------------------------------------------------------------
# 打包
# ---------------------------------------------------------------------------
def package(platform, arch, mode, libtype, lib_path, dist_dir):
    os.makedirs(dist_dir, exist_ok=True)
    zpath = os.path.join(dist_dir, "lua4cj-%s-%s-%s-%s.zip"
                         % (platform.lower(), arch, mode, libtype))
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED) as z:
        for h in HEADERS:
            hp = os.path.join(LUA_SRC, h)
            if os.path.isfile(hp):
                z.write(hp, "include/" + h)
        z.write(lib_path, "lib/liblua.a")
    return zpath


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------
def main():
    args = parse_args()
    host = detect_host()

    platforms = [p.strip().upper() for p in args.platforms.split(",") if p.strip()]
    bad = [p for p in platforms if p not in ALL_PLATFORMS]
    if bad:
        print("  [WARN] 未知平台 %s，忽略（可选: %s）" % (",".join(bad), ",".join(ALL_PLATFORMS)))
    platforms = [p for p in platforms if p in ALL_PLATFORMS]

    modes = [m.strip().lower() for m in args.modes.split(",") if m.strip()]
    modes = [m for m in modes if m in ALL_MODES] or list(ALL_MODES)

    arches = [a.strip() for a in args.arches.split(",") if a.strip()]
    arches = [a for a in arches if a in ALL_ARCHES] or list(ALL_ARCHES)

    libtypes = [t.strip().lower() for t in args.libtype.split(",") if t.strip()]
    if "shared" in libtypes:
        print("  [INFO] shared 暂不支持，已跳过（仅产出 static）")
    libtypes = [t for t in libtypes if t in ALL_LIBTYPES] or list(ALL_LIBTYPES)

    wanted = parse_libs_arg(args.libs)
    if "lua" not in wanted:
        print("  [skip] lua（--libs 未包含）")
        sys.exit(0)

    ctx = {}
    if "EMSCRIPTEN" in platforms:
        ctx["emsdk"] = resolve_emsdk(args)
        if not ctx["emsdk"]:
            print("  [WARN] EMSCRIPTEN 平台因缺少 emsdk 路径被跳过")

    if args.clean:
        if os.path.isdir(OUTPUT_DIR):
            shutil.rmtree(OUTPUT_DIR, ignore_errors=True)
            print("已清理: %s" % OUTPUT_DIR)

    dist_dir = os.path.abspath(args.dist)
    os.makedirs(dist_dir, exist_ok=True)
    log_dir = os.path.join(OUTPUT_DIR, "logs")
    os.makedirs(log_dir, exist_ok=True)

    results = []
    any_failed = False

    for platform in platforms:
        ok, reason = can_build(platform, host, ctx)
        if not ok:
            print("\n[SKIP] %s：%s" % (platform, reason))
            results.append((platform, "skip", reason))
            continue
        print("\n===== 平台 %s（%s 主机）=====" % (platform, host))
        for mode in modes:
            for arch in arches:
                # EMSCRIPTEN 固定 wasm32，仅接受 x86_64 名义架构
                if platform == "EMSCRIPTEN" and arch != "x86_64":
                    print("  [skip] EMSCRIPTEN 仅产出 wasm32（忽略架构 %s）" % arch)
                    continue
                # native 仅本机架构
                if platform != "EMSCRIPTEN" and arch != machine_arch():
                    print("  [skip] native 仅支持本机架构 %s（忽略 %s）"
                          % (machine_arch(), arch))
                    continue
                for libtype in libtypes:
                    combo = "lua4cj-%s-%s-%s-%s" % (platform.lower(), arch, mode, libtype)
                    log_path = os.path.join(log_dir, combo + ".log")
                    print("\n----- 组合 %s -----" % combo)
                    try:
                        ok, lib = build_one(platform, arch, mode, libtype, host, ctx, log_path)
                    except RuntimeError as e:
                        print("  [FAIL] %s：%s" % (combo, e))
                        ok, lib = False, None
                    if not ok:
                        any_failed = True
                        results.append((combo, "fail", "日志: " + log_path))
                        if args.stop_on_error:
                            print("\n[STOP] --stop-on-error 触发")
                            _summary(results)
                            sys.exit(1)
                        continue
                    if args.skip_package:
                        print("  [OK] %s 编译成功（--skip-package 不打包）" % combo)
                        results.append((combo, "ok", "编译成功"))
                    else:
                        zpath = package(platform, arch, mode, libtype, lib, dist_dir)
                        print("  [OK] %s 编译并打包: %s" % (combo, zpath))
                        results.append((combo, "ok", "zip: " + zpath))

    _summary(results)
    sys.exit(1 if any_failed else 0)


def _summary(results):
    print("\n" + "=" * 60)
    print("  汇总报告")
    print("=" * 60)
    if not results:
        print("  （没有执行任何编译）")
        return
    for name, status, note in results:
        mark = {"ok": "[OK]  ", "skip": "[SKIP]", "fail": "[FAIL]"}.get(status, status)
        print("  %s %-48s %s" % (mark, name, note))
    print("=" * 60)


if __name__ == "__main__":
    main()
