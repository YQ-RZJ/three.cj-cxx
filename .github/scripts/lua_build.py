#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
lua_build.py — Lua 5.5.1 全平台交叉编译 + 打包脚本
=================================================
取代原 luajit_build.py：引擎（native 与 wasm）统一使用 Lua 5.5.1，
并直接对接 Lua 5.5.1 原生 C API（无 Lua 5.1/LuaJIT 兼容层）。

实现方式：
  - 不依赖 Lua 自带 Makefile，直接调用各平台 C 编译器逐个编译
    lua-5.5.1/src/*.c（排除 lua.c / luac.c / onelua.c），再用工具链 ar 归档；
  - Lua 本体按 C 编译（native 平台均有 setjmp/longjmp）；WINDOWS 平台优先
    使用 llvm-mingw/clang 编译；
  - 输出静态库 liblua.a；动态库按平台为 liblua.so / liblua.dylib /
    liblua.dll（+ liblua.dll.a 导入库）。

CLI 约定与其它组脚本（bgfx/sdl/imgui/jolt/...）对齐：
  - 模式:   debug / release
  - 架构:   x86_64 / arm64-v8a（iOS 模拟器另支持 arm64-sim）
  - 平台:   LINUX WINDOWS ANDROID OHOS BSD IOS OSX
  - 工具链: mingw / clang（NDK、OHOS SDK、xcrun）
  - 库类型: static / shared

用法示例：
  python lua_build.py                                  # 全部平台排列组合（缺 SDK/宿主不符自动跳过）
  python lua_build.py --platforms WINDOWS              # 只编 Windows（mingw）
  python lua_build.py --platforms ANDROID --ndk D:/ndk
  python lua_build.py --platforms OHOS --ohos-sdk D:/ohos
  python lua_build.py --modes release --arches x86_64
  python lua_build.py --libtype static
  python lua_build.py --batch
"""

import argparse
import concurrent.futures
import os
import platform as _platform
import shutil
import subprocess
import sys
import zipfile

# CI-PATCH: --libs 选择性构建（默认全量；未知库名直接报错；输出保持声明顺序）
_ALLOWED_LIBS = ['lua']


def parse_libs_arg(libs_str, allowed, group):
    if not libs_str:
        return list(allowed)
    wanted = [s.strip().lower() for s in libs_str.split(",") if s.strip()]
    unknown = [w for w in wanted if w not in allowed]
    if unknown:
        sys.exit("[%s] --libs 未知库名: %s（可选：%s）"
                 % (group, ",".join(unknown), ",".join(allowed)))
    return [w for w in allowed if w in set(wanted)]


# CI-PATCH: GitHub Windows runner 默认 cp1252 stdout，中文输出会 UnicodeEncodeError
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except AttributeError:
    pass

# ---------------------------------------------------------------------------
# 常量
# ---------------------------------------------------------------------------
# 脚本位于 <repo>/.github/scripts/ 下，repo 根为 dirname x3
SCRIPT_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
LUA_DIR    = os.path.join(SCRIPT_DIR, "lua-5.5.1")
SRC_DIR    = os.path.join(LUA_DIR, "src")
DIST_DIR   = os.path.join(SCRIPT_DIR, "dist")
LOG_DIR    = os.path.join(DIST_DIR, "logs")
OUTPUT_DIR = os.path.join(SCRIPT_DIR, "build", "lua")
LIBS_DIR   = os.path.join(os.path.dirname(SCRIPT_DIR), "libs")   # 父工程 libs/

ALL_PLATFORMS = ["LINUX", "WINDOWS", "ANDROID", "OHOS", "BSD", "IOS", "OSX"]
ALL_MODES     = ["debug", "release"]
ALL_ARCHES    = ["x86_64", "arm64-v8a"]
ALL_LIBTYPES  = ["static", "shared"]

# Lua 公开头文件（打包与安装到 libs/include/ 用）
PUBLIC_HEADERS = ["lua.h", "luaconf.h", "lauxlib.h", "lualib.h", "lua.hpp"]

# 独立解释器/编译器入口不编入库
EXCLUDE_SOURCES = {"lua.c", "luac.c", "onelua.c"}

# 平台 -> Lua 平台特性宏（与上游 Makefile 一致）
PLATFORM_DEFINES = {
    "LINUX":   ["-DLUA_USE_LINUX"],
    "WINDOWS": [],                       # luaconf.h 在 _WIN32 下自动启用 LUA_USE_WINDOWS
    "ANDROID": ["-DLUA_USE_LINUX"],
    "OHOS":    ["-DLUA_USE_LINUX"],
    "BSD":     ["-DLUA_USE_POSIX"],
    "IOS":     ["-DLUA_USE_IOS"],
    "OSX":     ["-DLUA_USE_MACOSX"],
}

# 需要 libdl 链接动态库的非 Apple 平台（LUA_USE_LINUX/POSIX 会启用 dlopen）
NEED_LIBDL = {"LINUX", "ANDROID", "OHOS", "BSD"}

# build.bat / bgfx4cj 里交互询问时的默认 SDK 路径
NDK_DEFAULT = r"C:\Program Files\HuaWei\DevEco Studio\sdk\default\openharmony\native"


# ---------------------------------------------------------------------------
# 主机平台检测
# ---------------------------------------------------------------------------
def detect_host():
    sysname = _platform.system().lower()
    if sysname == "windows":
        return "WINDOWS"
    if sysname == "darwin":
        return "OSX"
    if sysname in ("freebsd", "openbsd", "netbsd"):
        return "BSD"
    if sysname == "linux":
        return "LINUX"
    return "UNKNOWN"


def machine_arch():
    m = _platform.machine().lower()
    if m in ("amd64", "x86_64", "x64"):
        return "x86_64"
    if m in ("aarch64", "arm64"):
        return "arm64-v8a"
    return m


def is_windows():
    return _platform.system().lower() == "windows"


def exe_suffix():
    return ".exe" if is_windows() else ""


def find_tool(name):
    return shutil.which(name)


_BATCH_FLAG = False


def set_batch_flag(flag):
    global _BATCH_FLAG
    _BATCH_FLAG = flag


def ask(prompt, default=None):
    if _BATCH_FLAG:
        return default
    if default:
        prompt = "%s [%s]: " % (prompt, default)
    else:
        prompt = prompt + ": "
    try:
        v = input(prompt).strip()
    except EOFError:
        v = ""
    return v or default


# ---------------------------------------------------------------------------
# 命令行参数（与其它组脚本对齐）
# ---------------------------------------------------------------------------
def parse_args():
    ap = argparse.ArgumentParser(
        prog="lua_build.py",
        description="Lua 5.5.1 全平台交叉编译 + 打包脚本（替代 LuaJIT；供 three.cj 引擎 native/wasm 共用）",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    ap.add_argument("--platforms", default=",".join(ALL_PLATFORMS),
                    help="编译平台清单，逗号分隔，可选: " + ",".join(ALL_PLATFORMS)
                         + "（默认全部，OHOS=OpenHarmony/HarmonyOS）")
    ap.add_argument("--modes", default=",".join(ALL_MODES),
                    help="编译模式清单，逗号分隔: debug,release（默认全部）")
    ap.add_argument("--arches", default=",".join(ALL_ARCHES),
                    help="架构清单，逗号分隔: x86_64,arm64-v8a（默认全部）")
    ap.add_argument("--libtype", default=",".join(ALL_LIBTYPES),
                    help="库类型清单，逗号分隔: static,shared（默认全部）")
    ap.add_argument("--ndk", default=None,
                    help="Android NDK 路径（或环境变量 ANDROID_NDK_HOME / OHOS_SDK）")
    ap.add_argument("--ohos-sdk", default=None,
                    help="HarmonyOS / OpenHarmony NDK 路径（OHOS 平台，或环境变量 OHOS_SDK）")
    ap.add_argument("--android-api", type=int, default=24,
                    help="Android API level（默认 24）")
    ap.add_argument("--mingw", default=None,
                    help="LLVM/mingw 工具链根目录（WINDOWS 平台用，优先 clang，默认从 PATH 探测）")
    ap.add_argument("--jobs", type=int, default=os.cpu_count() or 4,
                    help="并行编译任务数（默认 = CPU 核数）")
    ap.add_argument("--dist", default=DIST_DIR, help="zip 与日志输出目录（默认 dist/）")
    ap.add_argument("--libs-dir", default=LIBS_DIR,
                    help="仓颉侧链接用库的拷贝目标目录（默认父工程 libs/）")
    ap.add_argument("--no-libs-copy", action="store_true",
                    help="编译后不拷贝库/头文件到 libs 目录（只打包 zip）")
    ap.add_argument("--clean", action="store_true",
                    help="编译前清空 dist/ 与本组编译中间目录")
    ap.add_argument("--batch", "--no-interactive", dest="batch", action="store_true",
                    help="非交互模式：不询问 SDK 路径，缺 SDK 的平台直接跳过并告警")
    ap.add_argument("--stop-on-error", action="store_true",
                    help="任一组合编译失败即停止（默认继续其余组合）")
    ap.add_argument("--skip-package", action="store_true",
                    help="只编译，不打包 zip")
    ap.add_argument("--libs", default=None,
                    help="逗号分隔的库清单（按序）：lua（默认=全量编译）")
    return ap.parse_args()


# ---------------------------------------------------------------------------
# SDK 路径解析
# ---------------------------------------------------------------------------
def resolve_ndk(args):
    """解析 NDK 路径（ANDROID 平台需要）"""
    v = (args.ndk
         or os.environ.get("ANDROID_NDK_HOME")
         or os.environ.get("ANDROID_NDK_ROOT")
         or os.environ.get("OHOS_SDK"))
    if not v:
        v = ask("请输入 Android NDK 路径", default=NDK_DEFAULT)
    if not v:
        return None
    if not os.path.isdir(v):
        print("  [ERROR] NDK 路径不存在: %s" % v)
        return None
    return os.path.normpath(v)


def resolve_ohos_sdk(args):
    """解析 HarmonyOS / OpenHarmony NDK 路径（OHOS 平台需要）"""
    v = (args.ohos_sdk
         or os.environ.get("OHOS_SDK")
         or os.environ.get("OHOS_NDK_HOME"))
    if not v:
        v = ask("请输入 HarmonyOS / OpenHarmony NDK 路径", default=NDK_DEFAULT)
    if not v:
        return None
    if not os.path.isdir(v):
        print("  [ERROR] OHOS SDK 路径不存在: %s" % v)
        return None
    return os.path.normpath(v)


# ---------------------------------------------------------------------------
# 工具链探测
# ---------------------------------------------------------------------------
def _pick_tool(bin_dir, names):
    """在指定 bin 目录按候选名查找可执行文件，返回完整路径或 None"""
    for n in names:
        p = os.path.join(bin_dir, n)
        if os.path.isfile(p):
            return p
    return None


def probe_mingw(arch, mingw_dir):
    """
    探测 LLVM/mingw 工具链前缀。返回 (cc, cxx, ar) 或 None。
    优先 llvm-mingw/clang（native 侧统一用 LLVM 编译），无 clang 时才回退 gcc。
    arch: x86_64 -> x86_64-w64-mingw32-，arm64-v8a -> aarch64-w64-mingw32-
    """
    triples = {"x86_64": "x86_64-w64-mingw32-", "arm64-v8a": "aarch64-w64-mingw32-"}
    pre = triples.get(arch, triples["x86_64"])
    exe = exe_suffix()
    gcc_name = pre + "gcc" + exe
    gxx_name = pre + "g++" + exe
    clang_name = pre + "clang" + exe
    clangxx_name = pre + "clang++" + exe

    def _resolve(bin_dir):
        cc = _pick_tool(bin_dir, [clang_name, gcc_name])
        if not cc:
            return None
        if os.path.basename(cc).startswith(pre + "clang"):
            cxx = _pick_tool(bin_dir, [clangxx_name, gxx_name, "clang++" + exe])
        else:
            cxx = _pick_tool(bin_dir, [gxx_name, gcc_name])
        ar = _pick_tool(bin_dir, ["llvm-ar" + exe, pre + "ar" + exe, "ar" + exe])
        if not ar:
            return None
        return cc, cxx, ar

    # 1) --mingw 指定目录
    if mingw_dir and os.path.isdir(mingw_dir):
        r = _resolve(os.path.join(mingw_dir, "bin"))
        if r:
            return r
    # 2) PATH 中优先三元组 clang（llvm-mingw 布局）
    tclang = find_tool(clang_name)
    tclangxx = find_tool(clangxx_name)
    if tclang and tclangxx:
        bin_dir = os.path.dirname(tclang)
        ar = _pick_tool(bin_dir, ["llvm-ar" + exe, pre + "ar" + exe, "ar" + exe]) or find_tool("ar")
        if ar:
            return tclang, tclangxx, ar
    # 3) 回退 gcc
    gcc = find_tool(gcc_name)
    gxx = find_tool(gxx_name)
    if gcc and gxx:
        bin_dir = os.path.dirname(gcc)
        ar = _pick_tool(bin_dir, ["llvm-ar" + exe, "ar" + exe, pre + "ar" + exe]) or find_tool("ar")
        if ar:
            return gcc, gxx, ar
    return None


def probe_ndk(ndk, arch, host, api=24):
    """
    探测 NDK 结构，返回 (cc, cxx, ar, sysroot, target)。
    兼容两种布局：
      - OpenHarmony NDK: <ndk>/llvm/bin/clang[.exe]  + <ndk>/sysroot
      - Android NDK:     <ndk>/toolchains/llvm/prebuilt/<host>/bin/clang[.exe]
    """
    exe = exe_suffix()
    ohos_bin = os.path.join(ndk, "llvm", "bin", "clang" + exe)
    if os.path.isfile(ohos_bin) and os.path.isdir(os.path.join(ndk, "sysroot")):
        bin_dir = os.path.join(ndk, "llvm", "bin")
        sysroot = os.path.join(ndk, "sysroot")
        target = "aarch64-linux-ohos" if arch == "arm64-v8a" else "x86_64-linux-ohos"
    else:
        # Android NDK 的 prebuilt 主机目录
        hostdirs = []
        if host == "WINDOWS":
            hostdirs = ["windows-x86_64"]
        elif host == "OSX":
            hostdirs = ["darwin-arm64" if machine_arch() == "arm64" else "darwin-x86_64"]
        else:
            hostdirs = ["linux-x86_64"]
        base = None
        for hd in hostdirs:
            cand = os.path.join(ndk, "toolchains", "llvm", "prebuilt", hd)
            if os.path.isdir(cand):
                base = cand
                break
        if base is None:
            # 再兜底扫一遍 prebuilt 下实际存在的目录
            prebuilt = os.path.join(ndk, "toolchains", "llvm", "prebuilt")
            if os.path.isdir(prebuilt):
                for c in sorted(os.listdir(prebuilt)):
                    if os.path.isfile(os.path.join(prebuilt, c, "bin", "clang" + exe)):
                        base = os.path.join(prebuilt, c)
                        break
        if base is None:
            raise RuntimeError("无法在 NDK 中找到 llvm 工具链: %s" % ndk)
        bin_dir = os.path.join(base, "bin")
        sysroot = os.path.join(base, "sysroot")
        target = ("aarch64-linux-android%d" if arch == "arm64-v8a"
                  else "x86_64-linux-android%d") % api
    cc  = os.path.join(bin_dir, "clang" + exe)
    cxx = os.path.join(bin_dir, "clang++" + exe)
    ar  = _pick_tool(bin_dir, ["llvm-ar" + exe, "ar" + exe])
    if not ar:
        raise RuntimeError("无法在 NDK 中找到 llvm-ar: %s" % bin_dir)
    return cc, cxx, ar, sysroot, target


def probe_ohos(sdk, arch):
    """
    探测 OpenHarmony NDK：
      <sdk>/llvm/bin/clang[.exe] + <sdk>/sysroot，target 为 *-linux-ohos
    """
    exe = exe_suffix()
    bin_dir = os.path.join(sdk, "llvm", "bin")
    cc  = os.path.join(bin_dir, "clang" + exe)
    cxx = os.path.join(bin_dir, "clang++" + exe)
    sysroot = os.path.join(sdk, "sysroot")
    if not (os.path.isfile(cc) and os.path.isfile(cxx) and os.path.isdir(sysroot)):
        raise RuntimeError(
            "OHOS SDK 结构不完整，需要 <sdk>/llvm/bin/clang 与 <sdk>/sysroot: %s" % sdk)
    ar = _pick_tool(bin_dir, ["llvm-ar" + exe, "ar" + exe])
    if not ar:
        raise RuntimeError("无法在 OHOS SDK 中找到 llvm-ar: %s" % bin_dir)
    target = "aarch64-linux-ohos" if arch == "arm64-v8a" else "x86_64-linux-ohos"
    return cc, cxx, ar, sysroot, target


def _xcode_tool(name):
    """通过 xcrun 定位 Xcode 工具链中的编译器/工具"""
    try:
        out = subprocess.check_output(["xcrun", "-f", name],
                                      stderr=subprocess.DEVNULL)
        return out.decode("utf-8", "replace").strip()
    except Exception:
        return None


def _xcode_sdk(sdk_name):
    try:
        out = subprocess.check_output(["xcrun", "--sdk", sdk_name, "--show-sdk-path"],
                                      stderr=subprocess.DEVNULL)
        return out.decode("utf-8", "replace").strip()
    except Exception:
        return None


# ---------------------------------------------------------------------------
# 可编译性判定（host 系统约束 + SDK 是否就绪）
# ---------------------------------------------------------------------------
def can_build(platform, host, ctx):
    """
    返回 (ok, reason)。
    ctx: dict 携带 ndk / ohos / mingw 等已解析的 SDK。
    """
    if platform == "WINDOWS":
        if host == "WINDOWS":
            tc = probe_mingw("x86_64", ctx.get("mingw"))
            if tc:
                return True, ""
            return False, "Windows 主机未检测到 mingw-w64 工具链（x86_64-w64-mingw32-gcc）"
        tc = probe_mingw("x86_64", ctx.get("mingw")) or probe_mingw("arm64-v8a", ctx.get("mingw"))
        if tc:
            return True, ""
        return False, "非 Windows 主机且未检测到 mingw-w64 交叉工具链（x86_64/aarch64-w64-mingw32-gcc）"
    if platform == "LINUX":
        if host == "LINUX":
            return True, ""
        return False, "LINUX 目标需要在 Linux 主机上编译（脚本未配置 Linux 交叉工具链）"
    if platform == "BSD":
        if host == "BSD":
            return True, ""
        return False, "BSD 目标需要在 BSD 主机上编译"
    if platform == "ANDROID":
        if ctx.get("ndk"):
            return True, ""
        return False, "缺少 NDK 路径（--ndk / ANDROID_NDK_HOME / 交互提供）"
    if platform == "OHOS":
        if ctx.get("ohos"):
            return True, ""
        return False, "缺少 OpenHarmony (OHOS) NDK 路径（--ohos-sdk / OHOS_SDK / 交互提供）"
    if platform == "IOS":
        if host != "OSX":
            return False, "IOS 必须在 macOS 上编译（当前主机: %s）" % host
        if not find_tool("xcrun"):
            return False, "macOS 上未找到 xcrun（需要安装 Xcode）"
        return True, ""
    if platform == "OSX":
        if host != "OSX":
            return False, "OSX 必须在 macOS 上编译（当前主机: %s）" % host
        if not find_tool("xcrun") and not find_tool("clang"):
            return False, "macOS 上未找到 clang / xcrun（需要 Xcode Command Line Tools）"
        return True, ""
    return False, "未知平台: %s" % platform


def toolchains_for(platform, host):
    """每个平台候选工具链（按优先级）"""
    if platform == "WINDOWS" and host == "WINDOWS":
        return ["mingw"]
    return ["clang"]


# ---------------------------------------------------------------------------
# 工具链配置
# ---------------------------------------------------------------------------
def resolve_compilers(platform, arch, host, ctx, args):
    """
    返回 (cc, cxx, ar, base_flags, env)：
      cc / cxx   目标 C / C++ 编译器
      ar         目标归档器
      base_flags 目标编译标志（--target/--sysroot/-isysroot 等）
      env        构建单个组合时的附加环境变量
    """
    env = os.environ.copy()
    exe = exe_suffix()

    if platform == "WINDOWS":
        tc = probe_mingw(arch, ctx.get("mingw"))
        if tc is None:
            raise RuntimeError("缺少 %s 的 mingw-w64 工具链" % arch)
        cc, cxx, ar = tc
        return cc, cxx, ar, [], env

    if platform == "LINUX":
        if arch == "arm64-v8a":
            cc  = find_tool("aarch64-linux-gnu-gcc") or "aarch64-linux-gnu-gcc"
            cxx = find_tool("aarch64-linux-gnu-g++") or "aarch64-linux-gnu-g++"
            ar  = find_tool("aarch64-linux-gnu-ar") or "aarch64-linux-gnu-ar"
            return cc, cxx, ar, [], env
        return "cc", "c++", "ar", [], env

    if platform == "ANDROID":
        ndk = ctx.get("ndk")
        if not ndk:
            raise RuntimeError("ANDROID 需要 NDK 路径")
        cc, cxx, ar, sysroot, target = probe_ndk(ndk, arch, host, args.android_api)
        return cc, cxx, ar, ["--target=" + target, "--sysroot=" + sysroot], env

    if platform == "OHOS":
        sdk = ctx.get("ohos")
        if not sdk:
            raise RuntimeError("OHOS 需要 OHOS SDK 路径")
        cc, cxx, ar, sysroot, target = probe_ohos(sdk, arch)
        return cc, cxx, ar, ["--target=" + target, "--sysroot=" + sysroot], env

    if platform == "BSD":
        return "cc", "c++", "ar", [], env

    if platform == "OSX":
        base = _xcode_tool("clang") or find_tool("clang")
        if not base:
            raise RuntimeError("OSX 需要 clang")
        cxx = _xcode_tool("clang++") or find_tool("clang++") or "clang++"
        ar = _xcode_tool("ar") or "ar"
        sdk_path = _xcode_sdk("macosx")
        if not sdk_path:
            raise RuntimeError("无法获取 macosx SDK 路径（xcrun --sdk macosx --show-sdk-path）")
        target = "arm64-apple-macosx" if arch == "arm64-v8a" else "x86_64-apple-macosx"
        flags = ["-isysroot", sdk_path, "--target=" + target, "-mmacosx-version-min=10.13"]
        env.setdefault("MACOSX_DEPLOYMENT_TARGET", "10.13")
        return base, cxx, ar, flags, env

    if platform == "IOS":
        if not find_tool("xcrun"):
            raise RuntimeError("IOS 需要 xcrun")
        is_device = arch == "arm64-v8a"
        sdk = "iphoneos" if is_device else "iphonesimulator"
        sdk_path = _xcode_sdk(sdk)
        if not sdk_path:
            raise RuntimeError("无法获取 %s SDK 路径（xcrun --sdk %s --show-sdk-path）" % (sdk, sdk))
        base = _xcode_tool("clang") or "clang"
        cxx = _xcode_tool("clang++") or "clang++"
        ar = _xcode_tool("ar") or "ar"
        if is_device:
            target = "arm64-apple-ios"
        elif arch == "arm64-sim":
            target = "arm64-apple-ios-simulator"
        else:
            target = "x86_64-apple-ios-simulator"
        flags = ["-isysroot", sdk_path, "--target=" + target]
        return base, cxx, ar, flags, env

    raise RuntimeError("不支持的平台: %s" % platform)


# ---------------------------------------------------------------------------
# 编译单个 (平台, 模式, 架构, 库类型) 组合
# ---------------------------------------------------------------------------
def _artifact_paths(outdir, platform, libtype):
    """返回本组合的产物路径列表 (static: [liblua.a]; shared: [liblua.*, ...])"""
    if libtype == "static":
        return [os.path.join(outdir, "liblua.a")]
    if platform == "WINDOWS":
        return [
            os.path.join(outdir, "liblua.dll"),
            os.path.join(outdir, "liblua.dll.a"),
        ]
    if platform in ("OSX", "IOS"):
        return [os.path.join(outdir, "liblua.dylib")]
    return [os.path.join(outdir, "liblua.so")]


def build_one(platform, mode, arch, libtype, toolchain, host, args, ctx, log_path):
    cc, cxx, ar, base_flags, env = resolve_compilers(platform, arch, host, ctx, args)

    tag = "%s-%s-%s-%s-%s" % (platform.lower(), arch, mode, libtype, toolchain)
    outdir = os.path.join(OUTPUT_DIR, tag)
    objdir = os.path.join(outdir, "obj")
    shutil.rmtree(outdir, ignore_errors=True)
    os.makedirs(objdir, exist_ok=True)

    common_flags = list(base_flags) + ["-I", SRC_DIR]
    # 非 Windows 平台静态库需位置无关（会被链入共享库）
    if platform != "WINDOWS":
        common_flags.append("-fPIC")
    common_flags += PLATFORM_DEFINES.get(platform, [])
    if mode == "debug":
        common_flags += ["-g", "-O0"]
    else:
        common_flags += ["-O2", "-DNDEBUG"]
    if platform == "WINDOWS" and libtype == "shared":
        # Lua Windows DLL 导出（luaconf.h: LUA_BUILD_AS_DLL + LUA_CORE/LUA_LIB）
        common_flags += ["-DLUA_BUILD_AS_DLL", "-DLUA_CORE", "-DLUA_LIB"]

    cflags = common_flags[:]

    sources = []
    for name in sorted(os.listdir(SRC_DIR)):
        if name.endswith(".c") and name not in EXCLUDE_SOURCES:
            sources.append((os.path.join(SRC_DIR, name), os.path.join(objdir, name[:-2] + ".o"), cflags))

    print("  [%s/%s/%s] 编译 Lua 5.5.1（%d 个源文件）..."
          % (mode, arch, libtype, len(sources)))

    def _compile(job):
        src, obj, flags = job
        compiler = cxx if src.endswith(".cpp") else cc
        cmd = [compiler] + flags + ["-c", src, "-o", obj]
        try:
            r = subprocess.run(cmd, env=env, stdout=subprocess.PIPE,
                               stderr=subprocess.STDOUT, universal_newlines=True,
                               errors="replace")
        except OSError as e:
            return src, False, str(e)
        return src, r.returncode == 0, r.stdout

    failed = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.jobs)) as ex:
        for src, ok, out in ex.map(_compile, sources):
            if not ok:
                failed.append(src)
                print("    [FAIL] %s\n%s" % (os.path.basename(src), (out or "")[:1200]))
    if failed:
        return False

    objs = [job[1] for job in sources]
    artifacts = _artifact_paths(outdir, platform, libtype)

    logs = []
    if libtype == "static":
        cmd = [ar, "rcs", artifacts[0]] + objs
    else:
        # 链接阶段必须带上目标三元组/--sysroot（base_flags），否则交叉编译时
        # NDK/SDK 的 clang 会退回主机默认目标（如 x86_64），与目标 .o 不兼容
        link_flags = list(base_flags)
        if platform == "WINDOWS":
            cmd = [cc] + link_flags + ["-shared", "-o", artifacts[0]] + objs + [
                "-Wl,--out-implib," + artifacts[1]]
        elif platform in ("OSX", "IOS"):
            cmd = [cc] + link_flags + ["-dynamiclib", "-o", artifacts[0]] + objs
        else:
            cmd = [cc] + link_flags + ["-shared", "-o", artifacts[0]] + objs
            if platform in NEED_LIBDL:
                cmd += ["-ldl"]
    print("  [%s/%s/%s] 链接: %s" % (mode, arch, libtype, " ".join(cmd[:3])))
    try:
        r = subprocess.run(cmd, env=env, stdout=subprocess.PIPE,
                           stderr=subprocess.STDOUT, universal_newlines=True,
                           errors="replace")
    except OSError as e:
        print("    [ERROR] 执行链接失败: %s" % e)
        return False
    logs.append("$ %s\n%s\n" % (" ".join(cmd), r.stdout or ""))
    if r.returncode != 0:
        print("    [FAIL] 链接返回 %d\n%s" % (r.returncode, (r.stdout or "")[:1200]))
        _append_log(log_path, logs)
        return False

    missing = [p for p in artifacts if not os.path.isfile(p)]
    if missing:
        print("    [FAIL] 未产出预期产物: %s" % ", ".join(missing))
        _append_log(log_path, logs)
        return False
    _append_log(log_path, logs)
    return True


def _append_log(log_path, lines):
    if not log_path:
        return
    try:
        os.makedirs(os.path.dirname(log_path), exist_ok=True)
        with open(log_path, "a", encoding="utf-8", errors="replace") as f:
            f.writelines(lines)
    except OSError:
        pass


# ---------------------------------------------------------------------------
# 打包：公开头 + 库打成规范命名 zip
# ---------------------------------------------------------------------------
def package(platform, mode, arch, libtype, toolchain, dist_dir):
    name = "lua4cj-%s-%s-%s-%s-%s" % (platform.lower(), arch, mode, libtype, toolchain)
    zip_path = os.path.join(dist_dir, name + ".zip")
    tag = "%s-%s-%s-%s-%s" % (platform.lower(), arch, mode, libtype, toolchain)
    outdir = os.path.join(OUTPUT_DIR, tag)

    lib_files = [p for p in _artifact_paths(outdir, platform, libtype) if os.path.isfile(p)]
    if not lib_files:
        print("  [WARN] %s 下没有库文件，跳过打包" % outdir)
        return None

    os.makedirs(dist_dir, exist_ok=True)
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as z:
        for h in PUBLIC_HEADERS:
            src = os.path.join(SRC_DIR, h)
            if os.path.isfile(src):
                z.write(src, os.path.join(name, "include", h))
        for lf in lib_files:
            z.write(lf, os.path.join(name, "lib", os.path.basename(lf)))
    return zip_path


# ---------------------------------------------------------------------------
# 安装 WINDOWS x86_64 静态库到父工程 libs/（引擎链接名 -l:liblua.a）
# ---------------------------------------------------------------------------
def install_windows_libs(platform, mode, arch, libtype, toolchain, libs_dir):
    if not (platform == "WINDOWS" and arch == "x86_64" and libtype == "static"):
        return
    tag = "%s-%s-%s-%s-%s" % (platform.lower(), arch, mode, libtype, toolchain)
    liba = os.path.join(OUTPUT_DIR, tag, "liblua.a")
    if not os.path.isfile(liba):
        print("  [WARN] 未找到 liblua.a，跳过安装到 libs/")
        return
    os.makedirs(libs_dir, exist_ok=True)
    shutil.copyfile(liba, os.path.join(libs_dir, "liblua.a"))
    inc_dir = os.path.join(libs_dir, "include")
    os.makedirs(inc_dir, exist_ok=True)
    for h in PUBLIC_HEADERS:
        src = os.path.join(SRC_DIR, h)
        if os.path.isfile(src):
            shutil.copyfile(src, os.path.join(inc_dir, h))
    print("  [OK] 已安装 liblua.a 与头文件到 %s" % libs_dir)


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------
def main():
    args = parse_args()
    libs_wanted = parse_libs_arg(args.libs, _ALLOWED_LIBS, "lua")
    if "lua" not in libs_wanted:
        print("[lua] --libs 未包含 lua，整组跳过")
        return
    set_batch_flag(args.batch)

    required = [SRC_DIR]
    for p in required:
        if not os.path.exists(p):
            sys.exit("[ERROR] 缺少 Lua 源码: %s" % p)

    if args.clean:
        if os.path.isdir(DIST_DIR):
            shutil.rmtree(DIST_DIR, ignore_errors=True)
        if os.path.isdir(OUTPUT_DIR):
            shutil.rmtree(OUTPUT_DIR, ignore_errors=True)
        print("已清理: %s, %s" % (DIST_DIR, OUTPUT_DIR))

    host = detect_host()
    print("=" * 60)
    print("  Lua 5.5.1 全平台交叉编译 + 打包（直接 Lua 5.5.1 C API）")
    print("=" * 60)
    print("  当前主机: %s (%s)" % (host, machine_arch()))
    print("  平台清单: %s" % args.platforms)
    print("  模式:     %s" % args.modes)
    print("  架构:     %s" % args.arches)
    print("  库类型:   %s" % args.libtype)
    print("=" * 60)

    platforms = [p.strip().upper() for p in args.platforms.split(",") if p.strip()]
    modes     = [m.strip().lower() for m in args.modes.split(",") if m.strip()]
    arches    = [a.strip().lower() for a in args.arches.split(",") if a.strip()]
    libtypes  = [t.strip().lower() for t in args.libtype.split(",") if t.strip()]

    invalid = [p for p in platforms if p not in ALL_PLATFORMS]
    for p in invalid:
        print("  [WARN] 未知平台 %s，忽略（可选: %s）" % (p, ",".join(ALL_PLATFORMS)))
    platforms = [p for p in platforms if p in ALL_PLATFORMS]
    for t in libtypes:
        if t not in ALL_LIBTYPES:
            print("  [WARN] 未知库类型 %s，忽略（可选: %s）" % (t, ",".join(ALL_LIBTYPES)))
    libtypes = [t for t in libtypes if t in ALL_LIBTYPES]

    # 预解析各平台所需 SDK（命令行 > 环境变量 > 交互询问）
    ctx = {"ndk": None, "ohos": None, "mingw": args.mingw}
    if "ANDROID" in platforms:
        ctx["ndk"] = resolve_ndk(args)
        if not ctx["ndk"]:
            print("  [WARN] ANDROID 平台因缺少 NDK 路径被跳过")
    if "OHOS" in platforms:
        ctx["ohos"] = resolve_ohos_sdk(args)
        if not ctx["ohos"]:
            print("  [WARN] OHOS 平台因缺少 OHOS SDK 路径被跳过")

    dist_dir = os.path.abspath(args.dist)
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
                for libtype in libtypes:
                    combo_name = "lua4cj-%s-%s-%s-%s" % (platform.lower(), arch, mode, libtype)
                    toolchains = toolchains_for(platform, host)
                    done = False
                    for tc in toolchains:
                        print("\n----- 组合 %s / toolchain=%s -----" % (combo_name, tc))
                        log_path = os.path.join(LOG_DIR, combo_name + "-" + tc + ".log")
                        try:
                            ok_build = build_one(platform, mode, arch, libtype, tc,
                                                 host, args, ctx, log_path)
                        except RuntimeError as e:
                            print("  [ERROR] %s" % e)
                            ok_build = False
                        if ok_build:
                            if args.skip_package:
                                print("  [OK] %s 编译成功（--skip-package 不打包）" % combo_name)
                                results.append((combo_name + "-" + tc, "ok", "编译成功"))
                            else:
                                zpath = package(platform, mode, arch, libtype, tc, dist_dir)
                                if zpath:
                                    print("  [OK] %s 编译并打包: %s" % (combo_name, zpath))
                                    results.append((combo_name + "-" + tc, "ok", "zip: " + zpath))
                                else:
                                    print("  [OK] %s 编译成功，但无产物可打包" % combo_name)
                                    results.append((combo_name + "-" + tc, "ok", "编译成功，未打包"))
                            if not args.no_libs_copy:
                                install_windows_libs(platform, mode, arch,
                                                     libtype, tc, args.libs_dir)
                            done = True
                            break
                        else:
                            print("  [FAIL] %s / %s 编译失败，日志: %s" % (combo_name, tc, log_path))
                            if tc != toolchains[-1]:
                                print("  -> 回退工具链 %s ..." % toolchains[toolchains.index(tc) + 1])
                    if not done:
                        any_failed = True
                        results.append((combo_name, "fail", "编译失败（所有候选工具链）"))
                        if args.stop_on_error:
                            print("\n[STOP] --stop-on-error 触发，停止后续编译")
                            _summary(results)
                            sys.exit(1)

    _summary(results)
    sys.exit(1 if any_failed else 0)


def _summary(results):
    print("\n" + "=" * 60)
    print("  汇总报告")
    print("=" * 60)
    for name, status, note in results:
        if status == "ok":
            print("  [OK]   %-52s %s" % (name, note))
        elif status == "skip":
            print("  [SKIP] %-52s %s" % (name, note))
        else:
            print("  [FAIL] %-52s %s" % (name, note))
    failed = [r for r in results if r[1] == "fail"]
    print("=" * 60)
    if failed:
        print("  共 %d 个组合失败，详见 dist/logs/ 下对应日志" % len(failed))
    else:
        print("  全部组合编译打包完成")
    print("=" * 60)


if __name__ == "__main__":
    main()
