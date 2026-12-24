# three.cj-cxx

**three.cj-cxx** 是仓颉 3D 引擎运行时 [three.cj(github)](https://github.com/YQ-RZJ/three.cj) ([three.cj(gitcode)](https://atomgit.com/Cangjie-TPC/three.cj)) 的原生依赖层。

> **本仓库当前是「仅 WebAssembly」分支**：这里的原生库全部按 **`wasm32-wasi`**（cjc 唯一支持的 wasm 目标）构建，内部产物统一落在本仓库 `dist/`；发布或联调时再复制为 `three.cj/libs-wasm/` 的编译依赖。两者共存，不是替代关系。

## 项目结构

```
three.cj-cxx/
├── bgfx.cmake/            # 渲染后端（bgfx / bimg / bx + 三个 C API 包装）
├── cimgui/                # 即时模式 UI 的 C API（Dear ImGui）；WASI 分支在 CMakeLists.txt
├── imgui_impl_bgfx/       # ImGui 的 bgfx 渲染后端
├── JoltPhysics/           # 物理引擎（joltc 基于其 Jolt 源码构建）
├── joltc/                 # Jolt 的 C API 包装
├── lua-5.5.1/             # Lua 5.5.1 源码（替代 LuaJIT，可在 wasm 下编译）
├── miniaudio/             # 音频解码（仅 ma_decoder_*）
├── webnet/                # 宿主侧 fetch 桥（webnet.js），供 three.network.http 使用
├── webwindow/             # 宿主侧窗口/输入/显示/剪贴板桥（webwindow.js），替代 SDL3
├── webaudio/              # 宿主侧音频输出桥（webaudio.js），替代 OpenAL
├── webgl/                 # WebGL2 宿主桥、WASI GL 转发层与 bgfx 上下文
├── wasm-std/              # WASI 缺失 std 包：std.net / std.regex / collection.concurrent
├── wasi-cjcj-toolchain.cmake  # 共享 CMake 工具链：cjcj 的 clang + wasi-sysroot
└── .github/scripts/       # 构建脚本（wasi_libs_build.py、lua_wasi_build.py、std_wasi_build.py）
```

## 构建

四个脚本覆盖全部产物，输出目录都是本仓库 `dist/`；WebGL 运行时的 JS/WASM 也放入 `dist/`，`webgl/generated/` 只保留生成的 C++ 中间源。

```bash
# 1) C/C++ 库：bgfx 系、Jolt/joltc、imgui、miniaudio
python .github/scripts/wasi_libs_build.py

# 2) Lua 5.5.1（按 C++ 编译，用 C++ 异常替代 wasi 缺失的 setjmp）
python .github/scripts/lua_wasi_build.py

# 3) WASI std 适配包：std.net / std.regex / collection.concurrent
python .github/scripts/std_wasi_build.py

# 4) WebGL2 JS 导入模块与 WASI GL 转发层
python webgl/webgl_build.py
```

前置条件：

- **`D:/venv/cjcj-wasm`** —— 带 wasm 支持的 cjcj 发行版，工具链取其中的
  `third_party/llvm/bin/clang.exe` 与 `third_party/wasi-sysroot`。
- CMake ≥ 3.16 + Ninja。CMake 4.x 需要 `-DCMAKE_POLICY_VERSION_MINIMUM=3.5`
  （脚本已处理）。
- cjcj-wasm 未随包提供 wasm 版 `libclang_rt.builtins-wasm32.a`，clang 无法链接可执行
  文件；工具链设了 `CMAKE_TRY_COMPILE_TARGET_TYPE=STATIC_LIBRARY`，产物统一为静态库。

### WASI std 适配的边界

`wasm-std/` 现在承载原先位于 `three/platform/wasm/std` 的适配源码：

- `std.regex` 是实际能力，Cangjie 包通过 `three_regex_*` 链接 `wasm-std/three_regex.cpp`
  的 `std::regex` 实现。
- `std.net` 是**显式降级桩**：浏览器没有裸 TCP/UDP，DNS、服务端监听和 UDP 收发都会
  抛错。浏览器的网络能力应继续走 `webnet`，后续再补 WebSocket/WebRTC。
- `std.collection.concurrent` 是互斥锁保护的兼容实现；WASI 单线程构建下没有真正的
  跨系统线程并发语义。

`three/scripts/build_wasm_std.py` 已删除；std 构建只在本仓库执行。`three.cj` 编译仍读取自己的 `libs-wasm/`，该目录由本仓库 `dist/` 发布或复制得到。

## 对上游源码打的补丁

都是 `wasm32-wasi` 平台适配，不改变原生行为：

| 文件 | 改动 |
| --- | --- |
| `bgfx.cmake/bx/include/bx/platform.h` | 新增 `BX_PLATFORM_WASI`（`__wasi__`） |
| `bgfx.cmake/bx/src/debug.cpp` | wasi 下禁用 `__builtin_return_address` 调用栈 |
| `bgfx.cmake/bx/src/process.cpp` | wasi 无 `popen`/`pclose` |
| `bgfx.cmake/bimg/3rdparty/nvtt/nvcore/{posh.h,nvcore.h}` | 识别 wasm32 / wasi |
| `JoltPhysics/Jolt/Core/Core.h` | `__wasi__` 复用 `JPH_PLATFORM_WASM` 分支 |
| `cimgui/CMakeLists.txt` | 新增 WASI 构建分支（libimgui.a = cimgui + imgui_impl_bgfx） |
| `lua-5.5.1/src/luaconf.h` | C++ 分支把 `LUA_API` 定为 `extern "C"`，保证公开 API 不被 C++ 改名 |
| `lua-5.5.1/src/ldo.c` | C++ 异常模式下 `lua_longjmp.b` 用 `int` 占位（wasi 无 `jmp_buf`） |

## 本分支删除的内容

`openssl/`、`tlsbridge/`、`tracy/`、`SDL/`、`openal-soft/`，以及按平台拆分的构建脚本与
CI workflow。原因：浏览器 wasm 没有裸 socket/TLS（HTTP 改走 `webnet` fetch 桥）、没有
剖析器传输通道、没有原生窗口系统与音频设备（窗口/音频改走 `webwindow` / `webaudio`
宿主 JS 桥），LuaJIT 已由 Lua 5.5.1 取代。

## SDL3 / OpenAL 已删除：窗口与音频改由宿主 JS 提供

`SDL/`、`openal-soft/` 两棵源码树**已从本仓库删除**，wasm 版的窗口/输入/音频改走宿主
JS import（与 `webnet` 同一套模式）：

| 能力 | 宿主 JS 桥 | 引擎侧对应实现（`three.cj/src`） |
| --- | --- | --- |
| 网络 | `webnet/webnet.js` | `network/http/NetworkHttpWeb.cj` |
| 窗口/输入/显示/剪贴板 | `webwindow/webwindow.js` | `_vendor/sdl4cj/sdl/WebWasm.cj` |
| 音频输出 | `webaudio/webaudio.js` | `_vendor/openalsoft4cj/{al,alc,efx}/WebWasm.cj` |

做法：引擎侧用 `@When[os == "WASI"]` 提供与原生实现**同名同签名**的 `SDL_*_cj` /
`al*_cj` 包装（只覆盖引擎实际引用的 144 个 SDL + 48 个 AL 函数），原生实现则加
`@When[os != "WASI"]` 守卫。这样 `three.window.*` / `three.core.*` / `three.audio.*`
的调用方代码零改动。

宿主接入方式（详见各 `*.js` 文件头）：

```js
import { createWebnetImports } from "./webnet/webnet.js";
import { createWebwindowImports } from "./webwindow/webwindow.js";
import { createWebaudioImports } from "./webaudio/webaudio.js";

const imports = {
  ...createWebnetImports(memory),
  ...createWebwindowImports(memory, { container: document.body }),
  ...createWebaudioImports(memory),
};
```

### 为什么不用 emscripten 编 SDL3 / OpenAL

本机实测过 `D:/venv/emsdk`（emcc 7.0.5），结论是**产物不可共用**：

- libc/运行时不同：emscripten 自带 musl + JS syscall 层，cjc 用
  `cjcj-wasm/third_party/wasi-sysroot`。
- `emcc` 确实能链接 cjc 的对象：cjc 的 wasm 对象 + cjc 的 `libcangjie-runtime.a` +
  emscripten 的 `libSDL3.a`，只补两个 libc 数据符号（`errno`、`_CLOCK_MONOTONIC`）
  就能链接通过。
- **但跑不起来**：`cangjie wasm32 runtime: out of memory allocating 61 bytes
  (arena 0 bytes)` —— cjc 的 wasm GC 堆要从 `__heap_base` 之后取 arena，而这块已被
  emscripten 的 dlmalloc 占用；`libcangjie-runtime.a` 是预编译产物，改不了。

因此窗口/音频走宿主 JS，不再保留 SDL3/OpenAL 的 wasm 构建路径。
