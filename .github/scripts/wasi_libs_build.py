#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
three.cj-cxx 的 wasm32-wasi 原生库构建脚本
==========================================

产出（全部为 wasm32-wasi 静态库，输出到本仓库 dist/）：
  libbgfx.a libbx.a libbimg.a libbimg_decode.a libbimg_encode.a
  libbimg_capi.a libgeometryc_capi.a libshaderc_capi.a   ← bgfx.cmake 单工程
  libJolt.a libjoltc.a                                   ← JoltPhysics + joltc
  libimgui.a                                             ← cimgui + imgui_impl_bgfx
  libminiaudio.a                                         ← miniaudio（仅解码）

  liblua.a（Lua 5.5.1）由 lua_wasi_build.py 单独构建。

为什么不用 emscripten：
  three.cj 引擎的 wasm 产物是 **wasm32-wasi**（cjc 的 wasm 目标），其 libc/libc++
  来自 cjcj 自带的 wasi-sysroot。emscripten 产物的 ABI（musl + emscripten 特有
  syscall 层）与 cjc 产物不兼容，混链必然冲突。故这里统一用
  cjcj-wasm/third_party/llvm/bin/clang.exe + wasi-sysroot。

已打的上游补丁（均为 wasm32-wasi 平台适配，原生构建不受影响）：
  - bgfx.cmake/bx/include/bx/platform.h : 新增 BX_PLATFORM_WASI（__wasi__）
  - bgfx.cmake/bx/src/debug.cpp         : wasi 下禁用 __builtin_return_address 调用栈
  - bgfx.cmake/bx/src/process.cpp       : wasi 无 popen/pclose，关闭进程管道
  - bgfx.cmake/bimg/3rdparty/nvtt/nvcore/{posh.h,nvcore.h} : 识别 wasm32/wasi
  - JoltPhysics/Jolt/Core/Core.h        : __wasi__ 复用 JPH_PLATFORM_WASM 分支
  - cimgui/CMakeLists.txt               : 新增 WASI 分支（见下）

已删除的源码树：openssl / tlsbridge / tracy / SDL / openal-soft（wasm 下不可用，
引擎侧分别改走浏览器 fetch 桥 / 无 TLS 栈 / 无剖析 / 宿主 JS 提供的窗口与音频）。

用法：
  python .github/scripts/wasi_libs_build.py                 # 构建全部可产出库
  python .github/scripts/wasi_libs_build.py --libs bgfx,jolt
  python .github/scripts/wasi_libs_build.py --out H:/workspace/project/three.cj-cxx-hub/dist
"""

import argparse
import os
import shutil
import subprocess
import sys

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except AttributeError:
    pass

# 脚本位于 <cxx>/.github/scripts/ 下，cxx 根为 dirname x3
CXX_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DEFAULT_CJCJ_WASM = r"D:\venv\cjcj-wasm"
if not os.path.isdir(DEFAULT_CJCJ_WASM) and os.path.isdir(r"C:\venv\cjcj-wasm"):
    DEFAULT_CJCJ_WASM = r"C:\venv\cjcj-wasm"
DEFAULT_OUT = os.path.join(CXX_ROOT, "dist")
TOOLCHAIN = os.path.join(CXX_ROOT, "wasi-cjcj-toolchain.cmake")
BUILD_ROOT = os.path.join(CXX_ROOT, "build")

ALL_LIBS = ["bgfx", "jolt", "imgui", "miniaudio"]

# CMake 4.x 对老工程的策略兼容下限（PowerShell 下必须整体加引号）
CMAKE_POLICY = "-DCMAKE_POLICY_VERSION_MINIMUM=3.5"


def find_cmake():
    for cand in (r"D:\venv\CMake\bin\cmake.exe", r"C:\venv\CMake\bin\cmake.exe", "cmake"):
        if os.path.sep not in cand or os.path.isfile(cand):
            try:
                subprocess.run([cand, "--version"], capture_output=True, check=True)
                return cand
            except (OSError, subprocess.CalledProcessError):
                continue
    sys.exit("[ERROR] 未找到可用的 cmake")


def fwd(p):
    """CMake cache 中的 Windows 路径统一用正斜杠，避免反斜杠被当转义解析"""
    return p.replace("\\", "/")


def run(cmd, cwd=None):
    print("[RUN] %s" % " ".join(cmd))
    rc = subprocess.call(cmd, cwd=cwd)
    return rc


def cmake_configure(cmake, src, build, extra):
    cmd = [cmake, "-G", "Ninja", "-S", src, "-B", build,
           "-DCMAKE_TOOLCHAIN_FILE=" + fwd(TOOLCHAIN),
           "-DCMAKE_BUILD_TYPE=Release",
           CMAKE_POLICY,
           "-DCJCJ_WASM_HOME=" + fwd(os.environ.get("CJCJ_WASM_HOME", DEFAULT_CJCJ_WASM))]
    cmd += extra
    return run(cmd)


def cmake_build(cmake, build, jobs, targets=None):
    cmd = [cmake, "--build", build, "--parallel", str(jobs)]
    if targets:
        cmd.append("--target")
        cmd.extend(targets)
    return run(cmd)


def copy_libs(files, out_dir):
    os.makedirs(out_dir, exist_ok=True)
    for f in files:
        if os.path.isfile(f):
            shutil.copy2(f, out_dir)
            print("[COPY] %s -> %s" % (os.path.basename(f), out_dir))
        else:
            print("[WARN] 未找到产物：%s" % f)


def build_bgfx(cmake, jobs, out_dir):
    """bgfx / bx / bimg / bimg_capi / geometryc_capi / shaderc_capi（单 CMake 工程）"""
    src = os.path.join(CXX_ROOT, "bgfx.cmake")
    build = os.path.join(BUILD_ROOT, "wasm-bgfx")
    extra = [
        # Single-threaded WASI: bgfx must not start its own render thread.
        "-DBGFX_CONFIG_MULTITHREADED=OFF",
        "-DBGFX_BUILD_TOOLS=ON",
        # shaderc_capi still needs glslang / spirv-opt / spirv-cross targets:
        # CMake only creates them under BGFX_BUILD_TOOLS_SHADER, and
        # shaderc_capi merges those archives into itself for WASI.
        "-DBGFX_BUILD_TOOLS_SHADER=ON",
        "-DBGFX_BUILD_TOOLS_SHADER_WGSL=OFF",
        "-DBGFX_BUILD_TOOLS_GEOMETRY=OFF",
        "-DBGFX_BUILD_TOOLS_TEXTURE=OFF",
        "-DBGFX_BUILD_TOOLS_BIN2C=OFF",
        "-DBGFX_BUILD_EXAMPLES=OFF",
        "-DBGFX_BUILD_TESTS=OFF",
        "-DBGFX_INSTALL=OFF",
    ]
    if cmake_configure(cmake, src, build, extra) != 0:
        return False
    # Build only the library targets. With BGFX_BUILD_TOOLS_SHADER=ON CMake also
    # defines the shaderc executable, which cannot be linked for wasm32-wasi
    # (no libclang_rt.builtins-wasm32.a); shaderc_capi pulls the glslang /
    # spirv-opt / spirv-cross targets itself.
    lib_targets = [
        "bgfx", "bx", "bimg", "bimg_decode", "bimg_encode",
        "bimg_capi", "geometryc_capi", "shaderc_capi",
    ]
    if cmake_build(cmake, build, jobs, lib_targets) != 0:
        return False
    copy_libs([os.path.join(build, "cmake", "bgfx", "libbgfx.a"),
               os.path.join(build, "cmake", "bx", "libbx.a"),
               os.path.join(build, "cmake", "bimg", "libbimg.a"),
               os.path.join(build, "cmake", "bimg", "libbimg_decode.a"),
               os.path.join(build, "cmake", "bimg", "libbimg_encode.a"),
               os.path.join(build, "cmake", "capi", "libbimg_capi.a"),
               os.path.join(build, "cmake", "capi", "libgeometryc_capi.a"),
               os.path.join(build, "cmake", "capi", "libshaderc_capi.a")], out_dir)
    return True


def build_jolt(cmake, jobs, out_dir):
    """JoltPhysics + joltc。
    关闭：着色器后端（DX12/VK/MTL/CPU compute）、profiler（依赖 <fstream>，
    wasi 侧 libc++ 未提供 ofstream）、ObjectStream（同上）、浮点异常。"""
    src = os.path.join(CXX_ROOT, "joltc")
    build = os.path.join(BUILD_ROOT, "wasm-jolt")
    extra = [
        "-DJOLT_PHYSICS_ROOT=" + fwd(os.path.join(CXX_ROOT, "JoltPhysics")),
        "-DJPH_BUILD_SHARED=OFF",
        "-DJPH_SAMPLES=OFF",
        "-DJPH_TESTS=OFF",
        "-DJPH_INSTALL=OFF",
        "-DJPH_USE_DX12=OFF",
        "-DJPH_USE_VK=OFF",
        "-DJPH_USE_MTL=OFF",
        "-DJPH_USE_CPU_COMPUTE=OFF",
        "-DINTERPROCEDURAL_OPTIMIZATION=OFF",
        "-DENABLE_ALL_WARNINGS=OFF",
        "-DPROFILER_IN_DEBUG_AND_RELEASE=OFF",
        "-DPROFILER_IN_DISTRIBUTION=OFF",
        "-DFLOATING_POINT_EXCEPTIONS_ENABLED=OFF",
        "-DENABLE_OBJECT_STREAM=OFF",
    ]
    if cmake_configure(cmake, src, build, extra) != 0:
        return False
    if cmake_build(cmake, build, jobs) != 0:
        return False
    copy_libs([os.path.join(build, "lib", "libJolt.a"),
               os.path.join(build, "lib", "libjoltc.a")], out_dir)
    return True


def build_imgui(cmake, jobs, out_dir):
    """cimgui + imgui_impl_bgfx（走 cimgui/CMakeLists.txt 的 WASI 分支）"""
    src = os.path.join(CXX_ROOT, "cimgui")
    build = os.path.join(BUILD_ROOT, "wasm-imgui")
    if cmake_configure(cmake, src, build, []) != 0:
        return False
    if cmake_build(cmake, build, jobs) != 0:
        return False
    copy_libs([os.path.join(build, "lib", "libimgui.a")], out_dir)
    return True


def build_miniaudio(cmake, jobs, out_dir):
    """miniaudio 仅保留解码能力（ma_decode_* / ma_decoder_*），播放交给 OpenAL。"""
    src = os.path.join(CXX_ROOT, "miniaudio")
    build = os.path.join(BUILD_ROOT, "wasm-miniaudio")
    defines = ("-DMA_NO_DEVICE_IO -DMA_NO_ENGINE -DMA_NO_NODE_GRAPH "
               "-DMA_NO_RESOURCE_MANAGER -DMA_NO_GENERATION -DMA_NO_THREADING")
    extra = [
        "-DMINIAUDIO_BUILD_EXAMPLES=OFF",
        "-DMINIAUDIO_BUILD_TESTS=OFF",
        "-DMINIAUDIO_BUILD_TOOLS=OFF",
        "-DMINIAUDIO_INSTALL=OFF",
        "-DMINIAUDIO_NO_EXTRA_NODES=ON",
        "-DCMAKE_C_FLAGS=" + defines,
    ]
    if cmake_configure(cmake, src, build, extra) != 0:
        return False
    if cmake_build(cmake, build, jobs) != 0:
        return False
    found = []
    for root, _dirs, files in os.walk(build):
        for f in files:
            if f in ("libminiaudio.a", "miniaudio.a"):
                found.append(os.path.join(root, f))
    if not found:
        print("[WARN] miniaudio 未找到 .a 产物")
        return False
    copy_libs([found[0]], out_dir)
    return True


BUILDERS = {
    "bgfx": build_bgfx,
    "jolt": build_jolt,
    "imgui": build_imgui,
    "miniaudio": build_miniaudio,
}


def main():
    ap = argparse.ArgumentParser(description="three.cj-cxx wasm32-wasi 库构建")
    ap.add_argument("--libs", default=",".join(ALL_LIBS),
                    help="逗号分隔：%s（默认全部）" % ",".join(ALL_LIBS))
    ap.add_argument("--out", default=DEFAULT_OUT, help="wasm 产物输出目录")
    ap.add_argument("--cjcj-wasm", default=DEFAULT_CJCJ_WASM, help="cjcj wasm 发行版根目录")
    ap.add_argument("-j", "--jobs", type=int, default=8, help="并行编译任务数")
    args = ap.parse_args()

    if not os.path.isdir(args.cjcj_wasm):
        sys.exit("[ERROR] 未找到 cjcj wasm 发行版：%s" % args.cjcj_wasm)
    if not os.path.isfile(TOOLCHAIN):
        sys.exit("[ERROR] 未找到工具链文件：%s" % TOOLCHAIN)
    os.environ["CJCJ_WASM_HOME"] = args.cjcj_wasm

    wanted = [s.strip().lower() for s in args.libs.split(",") if s.strip()]
    unknown = [w for w in wanted if w not in BUILDERS]
    if unknown:
        sys.exit("[ERROR] 未知库：%s（可选：%s）" % (",".join(unknown), ",".join(ALL_LIBS)))

    cmake = find_cmake()
    print("=" * 60)
    print("  three.cj-cxx wasm32-wasi 库构建")
    print("  源码根: %s" % CXX_ROOT)
    print("  工具链: %s" % TOOLCHAIN)
    print("  产物到: %s" % args.out)
    print("=" * 60)

    results = []
    for name in wanted:
        print("\n===== %s =====" % name)
        ok = BUILDERS[name](cmake, args.jobs, args.out)
        results.append((name, ok))

    print("\n" + "=" * 60)
    for name, ok in results:
        print("  %s %s" % ("[OK]  " if ok else "[FAIL]", name))
    print("=" * 60)
    print("  liblua.a（Lua 5.5.1）请用 lua_wasi_build.py 构建")
    print("  SDL3 / openal-soft 已从本仓库删除：窗口与音频改由宿主 JS 桥提供")
    return 0 if all(ok for _n, ok in results) else 1


if __name__ == "__main__":
    sys.exit(main())
