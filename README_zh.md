# three.cj-cxx

**three.cj-cxx** 是仓颉 3D 引擎运行时 [three.cj(github)](https://github.com/YQ-RZJ/three.cj) ([three.cj(gitcode)](https://atomgit.com/Cangjie-TPC/three.cj)) 的原生依赖层。

> **本仓库当前是「仅 WebAssembly」分支**：这里的原生库全部按 **`wasm32-wasi`**（cjc 唯一支持的 wasm 目标）构建，统一收集在本仓库 `dist/`。发布或同步副本会放到 `three.cj/libs/` 供引擎编译，两处共存。原生桌面/移动端目标不再从本仓库构建。

## 项目结构

```
three.cj-cxx/
├── build.py               # wasm32-wasi 统一构建入口（全部 9 组：bgfx/jolt/imgui/miniaudio/lua/stdnet/tracy/webgl/webgpu）
├── clean.py               # 清理 build/dist/logs/output 目录
├── bgfx.cmake/            # 渲染后端（bgfx / bimg / bx + C API 包装）
├── cimgui/                # 即时模式 UI 的 C API（Dear ImGui）；WASI 分支在 CMakeLists.txt
├── imgui_impl_bgfx/       # ImGui 的 bgfx 渲染后端
├── JoltPhysics/           # 物理引擎（joltc 基于其 Jolt 源码构建）
├── joltc/                 # Jolt 的 C API 包装
├── lua-5.5.1/             # Lua 5.5.1 源码（替代 LuaJIT，兼容 wasm）
├── miniaudio/             # 音频解码（仅 ma_decoder_*）
├── stdnet/                # wasm32-wasi 版 std.net 源码（libstd.net.a + std.net.cjo）
├── tracy/                 # Tracy 剖析客户端（libtracyc.a）及其 wasi 移植
├── webnet/                # 宿主侧网络桥：fetch（webnet.js）+ Worker/SAB 同步客户端（net_client.js、webnet_worker.js）
├── webwindow/             # 宿主侧窗口/输入/显示/剪贴板桥（webwindow.js），替代 SDL3
├── webaudio/              # 宿主侧音频输出桥（webaudio.js），替代 OpenAL
├── webgl/                 # WebGL2 宿主桥、WASI GL 转发层与 bgfx 上下文
├── webgpu/                # WebGPU 宿主桥（webgpu.js）、WGPU C API 回调转发层与 schema 生成器
├── cmake/
│   └── wasi-cjcj-toolchain.cmake  # 共享 CMake 工具链：cjcj clang + wasi-sysroot
└── .github/
    ├── workflows/
    │   └── linux.yml      # 单一跨平台 CI workflow（ubuntu-latest）：构建 + 归包 + 发布
    └── scripts/           # 构建/CI 脚本：
                           #   ci_build.py、collect_dist.py            — CI 编排与归包
                           #   wasi_libs_build.py                      — bgfx 系 / Jolt / imgui / miniaudio
                           #   lua_wasi_build.py、stdnet_build.py、tracy_wasi_build.py — Lua 5.5.1 / std.net / Tracy
                           #   sync_to_engine.py、sync_web_runtime.py  — 同步 dist 到 three.cj
```

## 构建

`build.py` 为统一入口；`.github/scripts/` 下单组脚本（以及 `webgl/webgl_build.py`、`webgpu/webgpu_build.py`）也可直接调用。
产物都进入本仓库 `dist/`，而 `webgl/generated/`、`webgpu/generated/` 只保留生成的中间源（`wgpu_schema.js` 同时复制到 `dist/`）。

```bash
# 统一入口（全部组；日志写入 logs/<group>.log）
python build.py --cjcj-wasm <cjcj-wasm> --emsdk <emsdk>

# 只构建/重编选定组
python build.py --groups bgfx,jolt --cjcj-wasm <cjcj-wasm>
python build.py --groups lua --cjcj-wasm <cjcj-wasm> --clean
python build.py --groups webgl --cjcj-wasm <cjcj-wasm> --emsdk <emsdk> --skip-webgl-js
python build.py --groups webgpu --cjcj-wasm <cjcj-wasm>

# 清理产物（build/、dist/、logs/、output/）
python clean.py            # 加 -k dist 保留 dist，加 -n 仅预览

# 等价的单组脚本：
python .github/scripts/wasi_libs_build.py   # 1) bgfx 系、Jolt/joltc、imgui、miniaudio
python .github/scripts/lua_wasi_build.py    # 2) Lua 5.5.1（按 C++ 编译，wasi 无 setjmp）
python .github/scripts/tracy_wasi_build.py  # 3) Tracy 客户端（libtracyc.a）
python webgl/webgl_build.py                 # 4) WebGL2 JS 导入模块与 WASI GL 转发层
python webgpu/webgpu_build.py               # 5) WebGPU 宿主桥（schema 生成 + 回调转发层，无需 Emscripten）
```

浏览器侧优先使用 WebGPU（支持 GPU compute），WebGPU 不可用时由 bgfx 自动回退 WebGL2。
WebGPU 后端只接受 WGSL：WASI 构建默认开启 `BGFX_BUILD_TOOLS_SHADER_WGSL=ON`，`shaderc_capi`
编入 tint（`SHADERC_CONFIG_HAS_TINT=1`），引擎运行时把 bgfx 着色器经 glslang → SPIR-V → tint 编译为 WGSL。

CI：`.github/workflows/linux.yml` 运行在 `ubuntu-latest`（wasm 跨平台，单系统平台即可）。
它下载 cjcj-wasm 工具链与 Emscripten SDK，运行 `python3 .github/scripts/ci_build.py`，
由 `collect_dist.py` 把 `dist/` 归包为 `native-libs-wasm-<arch>-<mode>-<libtype>.zip`
（库在 `wasm/<arch>/<mode>/<libtype>/`，浏览器宿主桥在 `web-runtime/vendor/`），
上传为 artifact，并在 `v*` tag 时附着到 GitHub Release。

前置条件：

- **cjcj-wasm**（如 `D:/venv/cjcj-wasm` 或环境变量 `CJCJ_WASM_HOME`）—— 带 wasm 支持的 cjcj 发行版。其
  `third_party/llvm/bin/clang` 与 `third_party/wasi-sysroot` 即工具链。
- **Emscripten SDK**（`EMSDK` / `EMSDK_HOME`）—— 仅 `webgl` 组的 JS 模块需要
  （可用 `--skip-webgl-js` 跳过）。
- CMake ≥ 3.16 + Ninja。CMake 4.x 需要 `-DCMAKE_POLICY_VERSION_MINIMUM=3.5`
  （脚本已处理）。
- cjcj-wasm 未随包提供 wasm 版 `libclang_rt.builtins-wasm32.a`，因此 clang 无法在此链接
  可执行文件。工具链设置了 `CMAKE_TRY_COMPILE_TARGET_TYPE=STATIC_LIBRARY`，
  所有产物均以静态库形式产出。

### WASI std

本仓库不再提供 WASI std 包（`wasm-std/` 已移除）。cjcj-wasm 工具链现在直接提供
`std.regex`、`std.collection.concurrent` 等全部 wasm32-wasi std，因此
`three.cj` 直接针对工具链自带 std 编译。

`std.net` 由本仓库的 WASI 构建产物提供：`dist/libstd.net.a` 与 `dist/std.net.cjo`
统一平铺同步到 `three/libs/`（无 `stdshim/` 子目录）。引擎从 `libs/` 根目录链接
`libstd.net.a` 并解析 `import std.net.*`。真实浏览器网络通信通过 `webnet` 完成。

## 对上游源码打的补丁

都是 `wasm32-wasi` 平台适配，不改变原生行为：

| 文件 | 改动 |
| --- | --- |
| `bgfx.cmake/bx/include/bx/platform.h` | 新增 `BX_PLATFORM_WASI`（`__wasi__`） |
| `bgfx.cmake/bx/src/debug.cpp` | wasi 下禁用 `__builtin_return_address` 调用栈 |
| `bgfx.cmake/bx/src/process.cpp` | wasi 下无 `popen`/`pclose` |
| `bgfx.cmake/bimg/3rdparty/nvtt/nvcore/{posh.h,nvcore.h}` | 识别 wasm32 / wasi |
| `bgfx.cmake/cmake/bgfx/bgfx.cmake` | WASI 下启用 `BGFX_CONFIG_GL_NORMALIZE_NDC_CONVENTIONS=1`，使 GL 后端归一化 NDC z / 离屏 Y 原点并上报类 D3D caps（`homogeneousDepth=0`、`originBottomLeft=0`）；同时编入 WebGPU 后端（`BGFX_CONFIG_RENDERER_WEBGPU=1`），与 OpenGLES/WebGL2 共存 |
| `bgfx.cmake/cmake/bgfx/CMakeLists.txt` | WASI 构建默认开启 `BGFX_BUILD_TOOLS_SHADER_WGSL=ON`（tint WGSL 后端） |
| `bgfx.cmake/cmake/capi/CMakeLists.txt` | WASI 下 `shaderc_capi` 启用 tint（`SHADERC_CONFIG_HAS_TINT=1`）并把 `libtint.a` 并入 `libshaderc_capi.a`；`INTERFACE` 目标 `webgpu` 不参与归档合并 |
| `bgfx.cmake/bgfx/src/renderer_webgpu.h` / `renderer_webgpu.cpp` | WASI 平台适配：静态链接 WebGPU（不走 dlopen）、不请求 SPIR-V/dawn toggles、surface 由宿主 `three_webgpu_create_surface()` 创建、`present()` 跳过 `wgpuSurfacePresent`、swapchain 格式按宿主能力重映射、`viewFormatCount` 避免 wasm32 `size_t` 收窄 |
| `bgfx.cmake/bgfx/src/bgfx.cpp` | WASI 渲染器打分：WebGPU（20）优先于 OpenGLES/WebGL2（10），WebGPU 初始化失败时由 bgfx fallback 自动降级到 WebGL2 |
| `bgfx.cmake/bgfx/src/renderer_gl.cpp` | GLES/WebGL2：在 `TextureGL::commit` 中对非 compare 深度/深度模板纹理采样强制点过滤（覆盖 sampler-object 路径；普通深度纹理按 LINEAR 采样会返回 0 并破坏 VSM blur），硬件 compare 采样器保留 `GL_LINEAR`；注入的 `bgfx_indirectArgBase` NDC 修正 uniform 在顶点/片元阶段均声明为 `highp`，使读取 `gl_FragCoord` 的片元着色器可正常链接（否则报 `Precisions of uniform 'bgfx_indirectArgBase' differ`，导致阴影深度程序链接失败、全部阴影丢失） |
| `JoltPhysics/Jolt/Core/Core.h` | `__wasi__` 复用 `JPH_PLATFORM_WASM` 分支 |
| `cimgui/CMakeLists.txt` | WASI 构建分支（libimgui.a = cimgui + imgui_impl_bgfx） |
| `lua-5.5.1/src/luaconf.h` | C++ 模式下 `LUA_API` 变为 `extern "C"`，保持公开 API 的 C 名称 |
| `lua-5.5.1/src/ldo.c` | C++ 异常模式下 `lua_longjmp.b` 用占位 `int`（wasi 无 `jmp_buf`） |

## 本分支删除的内容

`openssl/`、`tlsbridge/`、`SDL/`、`openal-soft/`、按平台拆分的构建脚本与
CI workflow。原因：浏览器 wasm 没有裸 socket/TLS（HTTP 走 `webnet` fetch 桥）、
没有原生窗口系统或音频设备（窗口/音频走 `webwindow` / `webaudio` 宿主 JS 桥），
且 LuaJIT 已由 Lua 5.5.1 取代。Tracy 保留（wasi 移植，由 `tracy_wasi_build.py`
产出 `libtracyc.a`）；因为 wasm 跨平台，CI 只保留单个 `linux.yml` workflow。

## SDL3 / OpenAL 已删除：窗口与音频改由宿主 JS 导入提供

窗口、输入与音频输出改由宿主 JS 导入提供（与 `webnet` 同一模式），不再使用 SDL3 / openal-soft：

| 能力 | 宿主 JS 桥 | 引擎侧实现（`three.cj/src`） |
| --- | --- | --- |
| 网络 | `webnet/webnet.js` | `network/http/NetworkHttpWeb.cj` |
| 窗口/输入/显示/剪贴板 | `webwindow/webwindow.js` | `_vendor/sdl4cj/sdl/WebWasm.cj` |
| 音频输出 | `webaudio/webaudio.js` | `_vendor/openalsoft4cj/{al,alc,efx}/WebWasm.cj` |

引擎侧用 `@When[os == "WASI"]` 声明 `SDL_*_cj` / `al*_cj` 包装的 wasm 变体
（仅引擎实际调用的 144 个 SDL + 48 个 AL 函数），原生包装用 `@When[os != "WASI"]` 守卫，
因此 `three.window.*` / `three.core.*` / `three.audio.*` 的调用点无需改动。

### 为什么不用 emscripten 构建 SDL3 / OpenAL

已在本机用 `D:/venv/emsdk`（emcc 7.0.5）验证：产物**不可互换**。

- libc/运行时不同：emscripten 使用自带的 musl + JS syscall 层，cjc 使用
  `cjcj-wasm/third_party/wasi-sysroot`。
- `emcc` *可以* 链接 cjc 目标文件：cjc wasm object + cjc `libcangjie-runtime.a` +
  emscripten `libSDL3.a`，只需补齐两个 libc 数据符号（`errno`、
  `_CLOCK_MONOTONIC`）即可链接通过。
- **但无法运行**：`cangjie wasm32 runtime: out of memory allocating 61 bytes
  (arena 0 bytes)` —— cjc 的 wasm GC 堆的 arena 从 `__heap_base` 之后获取，而该区域已被
  emscripten 的 dlmalloc 占用。由于 `libcangjie-runtime.a` 是预编译产物，不重编
  Cangjie wasm 运行时无法修复。
