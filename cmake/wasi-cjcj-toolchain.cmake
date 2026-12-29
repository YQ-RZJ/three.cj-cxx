# three.cj-cxx wasm 构建用 CMake 工具链（wasm32-wasi）
#
# 目标：用 cjcj-wasm 自带的 clang 15 + wasi-sysroot 编译 C/C++ 原生库，
#       产物与仓颉 wasm32-wasi 产物 ABI 一致（同一套 wasi-libc / libc++ / crt）。
#
# 为什么不使用 emscripten：
#   three.cj 引擎的 wasm 产物由 cjc 生成，目标是 wasm32-wasi；emscripten 产物
#   （musl + emscripten syscall/JS 运行时层）与本产物 ABI 不兼容，不能混链。
#   详见 WASM_BUILD.md「emsdk 产物能否共用」一节。
#
# 说明：
#   - wasi-sysroot 无 setjmp.h：依赖 setjmp/longjmp 的库需按 C++ 编译（走 C++ 异常）。
#   - 需要 wasi 仿真能力时，由调用方追加 -D_WASI_EMULATED_SIGNAL /
#     -D_WASI_EMULATED_PROCESS_CLOCKS / -D_WASI_EMULATED_MMAN，
#     并在最终链接补 -lwasi-emulated-signal / -lwasi-emulated-process-clocks。
#   - cjcj-wasm 未随包提供 wasm 版 compiler-rt builtins，clang 无法独立链接可执行
#     文件，因此本工具链只用于产出静态库（CMAKE_TRY_COMPILE_TARGET_TYPE）。
#
# 用法（一般由 .github/scripts/wasi_libs_build.py 驱动）：
#   cmake -G Ninja -S <project> -B <build> \
#     -DCMAKE_TOOLCHAIN_FILE=<cxx>/cmake/wasi-cjcj-toolchain.cmake \
#     -DCJCJ_WASM_HOME=<cjcj-wasm> \
#     -DWASI_THREADS=ON   # 可选，使用 wasm32-wasi-threads
#     -DCMAKE_BUILD_TYPE=Release

if(NOT DEFINED CJCJ_WASM_HOME)
  if(DEFINED ENV{CJCJ_WASM_HOME})
    set(CJCJ_WASM_HOME "$ENV{CJCJ_WASM_HOME}")
  else()
    message(FATAL_ERROR
      "CJCJ_WASM_HOME 未设置：请通过 -DCJCJ_WASM_HOME=<cjcj-wasm> 或环境变量 CJCJ_WASM_HOME 指定")
  endif()
endif()

set(_llvm_bin "${CJCJ_WASM_HOME}/third_party/llvm/bin")
set(_sysroot  "${CJCJ_WASM_HOME}/third_party/wasi-sysroot")

if(WASI_THREADS)
  set(_wasi_triple "wasm32-wasi-threads")
else()
  set(_wasi_triple "wasm32-wasi")
endif()

set(CMAKE_SYSTEM_NAME WASI)
set(CMAKE_SYSTEM_VERSION 1)
set(CMAKE_SYSTEM_PROCESSOR wasm32)

# 工具链可执行文件后缀随宿主平台变化（Windows 为 .exe，Linux/macOS 无后缀）
if(CMAKE_HOST_WIN32)
  set(_tool_exe ".exe")
else()
  set(_tool_exe "")
endif()

set(CMAKE_C_COMPILER   "${_llvm_bin}/clang${_tool_exe}")
set(CMAKE_CXX_COMPILER "${_llvm_bin}/clang${_tool_exe}")
set(CMAKE_ASM_COMPILER "${_llvm_bin}/clang${_tool_exe}")
set(CMAKE_C_COMPILER_TARGET   ${_wasi_triple})
set(CMAKE_CXX_COMPILER_TARGET ${_wasi_triple})
set(CMAKE_ASM_COMPILER_TARGET ${_wasi_triple})

set(CMAKE_SYSROOT "${_sysroot}")
set(CMAKE_AR      "${_llvm_bin}/llvm-ar${_tool_exe}")
set(CMAKE_RANLIB  "${_llvm_bin}/llvm-ranlib${_tool_exe}")
set(CMAKE_NM      "${_llvm_bin}/llvm-nm${_tool_exe}")
set(CMAKE_OBJCOPY "${_llvm_bin}/llvm-objcopy${_tool_exe}")
set(CMAKE_OBJDUMP "${_llvm_bin}/llvm-objdump${_tool_exe}")
set(CMAKE_STRIP   "${_llvm_bin}/llvm-strip${_tool_exe}")

set(CMAKE_EXECUTABLE_SUFFIX ".wasm")
set(CMAKE_STATIC_LIBRARY_PREFIX "lib")
set(CMAKE_STATIC_LIBRARY_SUFFIX ".a")

# cjcj-wasm 未随包提供 wasm 版 compiler-rt builtins（libclang_rt.builtins-wasm32.a），
# 因此 clang 无法独立链接可执行文件；本工具链只用于产出静态库，
# 让 CMake 的编译器探测改用“编译成静态库”的方式（不触发链接）。
set(CMAKE_TRY_COMPILE_TARGET_TYPE STATIC_LIBRARY)

# 静态库为主：避免尝试生成 .so
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)

# 头文件/库只从 sysroot 找，程序（工具）用宿主
set(CMAKE_FIND_ROOT_PATH "${_sysroot}")
set(CMAKE_FIND_ROOT_PATH_MODE_PROGRAM NEVER)
set(CMAKE_FIND_ROOT_PATH_MODE_LIBRARY ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_INCLUDE ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_PACKAGE ONLY)

# cjcj-wasm 的 wasi-sysroot 里 libc++abi 未编入 C++ 异常运行时
# （无 __cxa_allocate_exception / __cxa_throw），因此 C++ 库统一关闭异常；
# 否则链接产物会残留无法解析的 env 导入，导致浏览器实例化失败。
set(CMAKE_CXX_FLAGS_INIT "-fno-exceptions")

# wasi 下线程需要 threads 变体；由调用方决定是否加 -pthread
if(WASI_THREADS)
  set(CMAKE_C_FLAGS_INIT   "-pthread")
  set(CMAKE_CXX_FLAGS_INIT "${CMAKE_CXX_FLAGS_INIT} -pthread")
endif()
