# three.cj-cxx

**three.cj-cxx** is the native dependency layer of [three.cj(github)](https://github.com/YQ-RZJ/three.cj) ([three.cj(gitcode)](https://atomgit.com/Cangjie-TPC/three.cj)), a 3D engine runtime written in the Cangjie programming language.

> **This repository is currently a WebAssembly-only fork.** All native libraries here are built for **`wasm32-wasi`** (the only wasm target cjc supports) and collected in this repository's `dist/`. A published or synchronized copy is placed in `three.cj/libs/` for engine compilation; both locations coexist. Native desktop/mobile targets are no longer built from this tree.

## Project Structure

```
three.cj-cxx/
├── build.py               # Unified wasm32-wasi build entry (all 9 groups: bgfx/jolt/imgui/miniaudio/lua/stdnet/tracy/webgl/webgpu)
├── clean.py               # Clean build/dist/logs/output directories
├── bgfx.cmake/            # Rendering backend (bgfx / bimg / bx + C API wrappers)
├── cimgui/                # Immediate-mode UI C API (Dear ImGui); WASI branch in CMakeLists.txt
├── imgui_impl_bgfx/       # bgfx rendering backend for ImGui
├── JoltPhysics/           # Physics engine (joltc builds on its Jolt sources)
├── joltc/                 # C API wrapper for Jolt
├── lua-5.5.1/             # Lua 5.5.1 source (LuaJIT replacement, wasm-compatible)
├── miniaudio/             # Audio decoding (ma_decoder_* only)
├── stdnet/                # wasm32-wasi std.net sources (libstd.net.a + std.net.cjo)
├── tracy/                 # Tracy profiler client (libtracyc.a) + wasi port
├── webnet/                # Host-side network bridge: fetch (webnet.js) + Worker/SAB sync client (net_client.js, webnet_worker.js)
├── webwindow/             # Host-side window/input/display/clipboard bridge (webwindow.js), replaces SDL3
├── webaudio/              # Host-side audio output bridge (webaudio.js), replaces OpenAL
├── webgl/                 # WebGL2 host bridge, WASI GL forwarding layer and bgfx context
├── webgpu/                # WebGPU host bridge (webgpu.js), WGPU C API callback shim and schema generator
├── cmake/
│   └── wasi-cjcj-toolchain.cmake  # Shared CMake toolchain: cjcj clang + wasi-sysroot
└── .github/
    ├── workflows/
    │   └── linux.yml      # Single cross-platform CI workflow (ubuntu-latest): build + package + release
    └── scripts/           # Build/CI scripts:
                           #   ci_build.py, collect_dist.py            — CI orchestration & packaging
                           #   wasi_libs_build.py                      — bgfx family / Jolt / imgui / miniaudio
                           #   lua_wasi_build.py, stdnet_build.py, tracy_wasi_build.py — Lua 5.5.1 / std.net / Tracy
                           #   sync_to_engine.py, sync_web_runtime.py  — sync dist to three.cj
```

## Building

`build.py` is the unified entry; individual scripts in `.github/scripts/`
(and `webgl/webgl_build.py`, `webgpu/webgpu_build.py`) can also be invoked
directly. All artifacts go into this repository's `dist/`, while
`webgl/generated/` and `webgpu/generated/` only keep generated intermediate
sources (`wgpu_schema.js` is also copied into `dist/`).

```bash
# Unified entry (all groups; logs to logs/<group>.log)
python build.py --cjcj-wasm <cjcj-wasm> --emsdk <emsdk>

# Build / rebuild selected groups only
python build.py --groups bgfx,jolt --cjcj-wasm <cjcj-wasm>
python build.py --groups lua --cjcj-wasm <cjcj-wasm> --clean
python build.py --groups webgl --cjcj-wasm <cjcj-wasm> --emsdk <emsdk> --skip-webgl-js
python build.py --groups webgpu --cjcj-wasm <cjcj-wasm>

# Clean build artifacts (build/, dist/, logs/, output/)
python clean.py            # add -k dist to keep dist, or -n for dry-run

# Equivalent individual scripts:
python .github/scripts/wasi_libs_build.py   # 1) bgfx family, Jolt/joltc, imgui, miniaudio
python .github/scripts/lua_wasi_build.py    # 2) Lua 5.5.1 (compiled as C++, no setjmp on wasi)
python .github/scripts/tracy_wasi_build.py  # 3) Tracy client (libtracyc.a)
python webgl/webgl_build.py                 # 4) WebGL2 JS imports + WASI GL forwarding layer
python webgpu/webgpu_build.py               # 5) WebGPU host bridge (schema generation + callback shim, no Emscripten)
```

In the browser the engine prefers WebGPU (GPU compute support) and lets bgfx
fall back to WebGL2 when WebGPU is unavailable. The WebGPU backend only
accepts WGSL: the WASI build enables `BGFX_BUILD_TOOLS_SHADER_WGSL=ON`, builds
tint into `shaderc_capi` (`SHADERC_CONFIG_HAS_TINT=1`), and the engine compiles
bgfx shaders at runtime through glslang -> SPIR-V -> tint -> WGSL.

CI: `.github/workflows/linux.yml` runs on `ubuntu-latest` (wasm is
cross-platform, so a single OS is enough). It downloads the cjcj-wasm
toolchain and Emscripten SDK, runs `python3 .github/scripts/ci_build.py`,
packages `dist/` into `native-libs-wasm-<arch>-<mode>-<libtype>.zip` via
`collect_dist.py` (libs under `wasm/<arch>/<mode>/<libtype>/`, browser host
bridges under `web-runtime/vendor/`), uploads it as an artifact, and on `v*`
tags attaches it to the GitHub Release.

Requirements:

- **cjcj-wasm** (e.g. `D:/venv/cjcj-wasm` or `CJCJ_WASM_HOME`) — cjcj
  distribution with wasm support. Its `third_party/llvm/bin/clang` +
  `third_party/wasi-sysroot` are the toolchain.
- **Emscripten SDK** (`EMSDK` / `EMSDK_HOME`) — only needed for the `webgl`
  group JS module (skip with `--skip-webgl-js`).
- CMake ≥ 3.16 + Ninja. CMake 4.x needs `-DCMAKE_POLICY_VERSION_MINIMUM=3.5`
  (already handled by the scripts).
- cjcj-wasm ships no wasm `libclang_rt.builtins-wasm32.a`, so clang cannot link
  executables here. The toolchain sets `CMAKE_TRY_COMPILE_TARGET_TYPE=STATIC_LIBRARY`
  and everything is produced as static libraries.

### WASI std

This repository no longer ships WASI std packages (`wasm-std/` has been
removed). The cjcj-wasm toolchain now provides `std.regex`,
`std.collection.concurrent` and the rest of the wasm32-wasi std directly, so
`three.cj` compiles against the toolchain's own std.

`std.net` is provided by this repository's WASI build: `dist/libstd.net.a` and
`dist/std.net.cjo` are synchronized flat into `three/libs/` (no `stdshim/`
subdirectory). The engine links `libstd.net.a` and resolves `import std.net.*`
from the `libs/` root. Real browser networking goes through `webnet`.

## Patches applied to upstream sources

All are `wasm32-wasi` platform adaptations and do not change native behaviour:

| File | Change |
| --- | --- |
| `bgfx.cmake/bx/include/bx/platform.h` | new `BX_PLATFORM_WASI` (`__wasi__`) |
| `bgfx.cmake/bx/src/debug.cpp` | disable `__builtin_return_address` call stacks |
| `bgfx.cmake/bx/src/process.cpp` | no `popen`/`pclose` on wasi |
| `bgfx.cmake/bimg/3rdparty/nvtt/nvcore/{posh.h,nvcore.h}` | recognise wasm32 / wasi |
| `bgfx.cmake/cmake/bgfx/bgfx.cmake` | WASI: enable `BGFX_CONFIG_GL_NORMALIZE_NDC_CONVENTIONS=1` so the GL backend normalizes NDC z / offscreen Y origin and reports D3D-like caps (`homogeneousDepth=0`, `originBottomLeft=0`); also compile the WebGPU backend (`BGFX_CONFIG_RENDERER_WEBGPU=1`) alongside OpenGLES/WebGL2 |
| `bgfx.cmake/cmake/bgfx/CMakeLists.txt` | WASI builds enable `BGFX_BUILD_TOOLS_SHADER_WGSL=ON` (tint WGSL backend) by default |
| `bgfx.cmake/cmake/capi/CMakeLists.txt` | WASI `shaderc_capi` enables tint (`SHADERC_CONFIG_HAS_TINT=1`) and merges `libtint.a` into `libshaderc_capi.a`; the INTERFACE `webgpu` target is skipped by the archive merge |
| `bgfx.cmake/bgfx/src/renderer_webgpu.h` / `renderer_webgpu.cpp` | WASI platform adaptation: statically linked WebGPU (no dlopen), no SPIR-V/dawn toggles, surface created by host `three_webgpu_create_surface()`, `present()` skips `wgpuSurfacePresent`, swapchain format remapped from host caps, `viewFormatCount` avoids wasm32 `size_t` narrowing |
| `bgfx.cmake/bgfx/src/bgfx.cpp` | WASI renderer scoring: WebGPU (20) preferred over OpenGLES/WebGL2 (10); when WebGPU init fails bgfx's fallback chain selects WebGL2 |
| `bgfx.cmake/bgfx/src/renderer_gl.cpp` | GLES/WebGL2: force point filtering for non-compare depth/depth-stencil texture sampling in `TextureGL::commit` (covers the sampler-object path; plain depth sampling of a LINEAR depth texture returns 0 and breaks VSM blur), keep GL_LINEAR for hardware-compare samplers; declare the injected `bgfx_indirectArgBase` NDC-fixup uniform with `highp` in both stages so fragment shaders reading `gl_FragCoord` link (otherwise `Precisions of uniform 'bgfx_indirectArgBase' differ`, which made the shadow depth program fail to link and dropped all shadows) |
| `JoltPhysics/Jolt/Core/Core.h` | `__wasi__` reuses the `JPH_PLATFORM_WASM` branch |
| `cimgui/CMakeLists.txt` | WASI build branch (libimgui.a = cimgui + imgui_impl_bgfx) |
| `lua-5.5.1/src/luaconf.h` | in C++ mode `LUA_API` becomes `extern "C"` so the public API keeps C names |
| `lua-5.5.1/src/ldo.c` | in C++ exception mode `lua_longjmp.b` is a dummy `int` (no `jmp_buf` on wasi) |

## Removed in this fork

`openssl/`, `tlsbridge/`, `SDL/`, `openal-soft/`, the per-platform build
scripts and CI workflows. Rationale: browser wasm has no raw sockets/TLS (HTTP goes
through the `webnet` fetch bridge), no native window system or audio device
(window/audio go through the `webwindow` / `webaudio` host JS bridges), and LuaJIT
was replaced by Lua 5.5.1. Tracy is retained (wasi port, built by
`tracy_wasi_build.py` into `libtracyc.a`); CI is a single `linux.yml` workflow
since wasm is cross-platform.

## SDL3 / OpenAL removed: window & audio are host JS imports

Window, input and audio output are provided by host JS imports (same pattern as
`webnet`) instead of SDL3 / openal-soft:

| Capability | Host JS bridge | Engine-side implementation (`three.cj/src`) |
| --- | --- | --- |
| Network | `webnet/webnet.js` | `network/http/NetworkHttpWeb.cj` |
| Window/input/display/clipboard | `webwindow/webwindow.js` | `_vendor/sdl4cj/sdl/WebWasm.cj` |
| Audio output | `webaudio/webaudio.js` | `_vendor/openalsoft4cj/{al,alc,efx}/WebWasm.cj` |

The engine declares the wasm variants of the `SDL_*_cj` / `al*_cj` wrappers under
`@When[os == "WASI"]` (only the 144 SDL + 48 AL functions the engine actually calls),
and the native wrappers are guarded with `@When[os != "WASI"]`, so call sites in
`three.window.*` / `three.core.*` / `three.audio.*` stay untouched.

### Why not build SDL3 / OpenAL with emscripten

Verified on this machine with `D:/venv/emsdk` (emcc 7.0.5): the artifacts are **not**
interchangeable.

- Different libc/runtime: emscripten uses its own musl + JS syscall layer, cjc uses
  `cjcj-wasm/third_party/wasi-sysroot`.
- `emcc` *can* link cjc objects: a cjc wasm object + cjc `libcangjie-runtime.a` +
  emscripten `libSDL3.a` links after shimming only two libc data symbols (`errno`,
  `_CLOCK_MONOTONIC`).
- **But it does not run**: `cangjie wasm32 runtime: out of memory allocating 61 bytes
  (arena 0 bytes)` — cjc's wasm GC heap derives its arena from `__heap_base`, which
  emscripten's dlmalloc already owns. Since `libcangjie-runtime.a` is prebuilt, this
  cannot be fixed without rebuilding the Cangjie wasm runtime.
