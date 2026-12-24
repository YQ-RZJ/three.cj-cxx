# three.cj-cxx

**three.cj-cxx** is the native dependency layer of [three.cj(github)](https://github.com/YQ-RZJ/three.cj) ([three.cj(gitcode)](https://atomgit.com/Cangjie-TPC/three.cj)), a 3D engine runtime written in the Cangjie programming language.

> **This repository is currently a WebAssembly-only fork.** All native libraries here are built for **`wasm32-wasi`** (the only wasm target cjc supports) and collected in this repository's `dist/`. A published or synchronized copy is placed in `three.cj/libs-wasm/` for engine compilation; both locations coexist. Native desktop/mobile targets are no longer built from this tree.

## Project Structure

```
three.cj-cxx/
├── bgfx.cmake/            # Rendering backend (bgfx / bimg / bx + C API wrappers)
├── cimgui/                # Immediate-mode UI C API (Dear ImGui); WASI branch in CMakeLists.txt
├── imgui_impl_bgfx/       # bgfx rendering backend for ImGui
├── JoltPhysics/           # Physics engine (joltc builds on its Jolt sources)
├── joltc/                 # C API wrapper for Jolt
├── lua-5.5.1/             # Lua 5.5.1 source (LuaJIT replacement, wasm-compatible)
├── miniaudio/             # Audio decoding (ma_decoder_* only)
├── webnet/                # Host-side fetch bridge (webnet.js) for three.network.http
├── webwindow/             # Host-side window/input/display/clipboard bridge (webwindow.js), replaces SDL3
├── webaudio/              # Host-side audio output bridge (webaudio.js), replaces OpenAL
├── webgl/                 # WebGL2 host bridge, WASI GL forwarding layer and bgfx context
├── wasm-std/              # Missing WASI std packages: std.net / std.regex / collection.concurrent
├── wasi-cjcj-toolchain.cmake  # Shared CMake toolchain: cjcj clang + wasi-sysroot
└── .github/scripts/       # Build scripts (wasi_libs_build.py, lua_wasi_build.py, std_wasi_build.py)
```

## Building

Four scripts produce every artifact; native and WebGL runtime outputs go into
this repository's `dist/`, while `webgl/generated/` only keeps generated C++
intermediate sources.

```bash
# 1) C/C++ libraries: bgfx family, Jolt/joltc, imgui, miniaudio
python .github/scripts/wasi_libs_build.py

# 2) Lua 5.5.1 (compiled as C++ so C++ exceptions replace the missing setjmp)
python .github/scripts/lua_wasi_build.py

# 3) WASI std adapters: std.net / std.regex / collection.concurrent
python .github/scripts/std_wasi_build.py

# 4) WebGL2 JS imports and the WASI GL forwarding layer
python webgl/webgl_build.py
```

Requirements:

- **`D:/venv/cjcj-wasm`** — cjcj distribution with wasm support. Its
  `third_party/llvm/bin/clang.exe` + `third_party/wasi-sysroot` are the toolchain.
- CMake ≥ 3.16 + Ninja. CMake 4.x needs `-DCMAKE_POLICY_VERSION_MINIMUM=3.5`
  (already handled by the scripts).
- cjcj-wasm ships no wasm `libclang_rt.builtins-wasm32.a`, so clang cannot link
  executables here. The toolchain sets `CMAKE_TRY_COMPILE_TARGET_TYPE=STATIC_LIBRARY`
  and everything is produced as static libraries.

### WASI std adapter boundaries

`wasm-std/` now owns the sources that previously lived under
`three/platform/wasm/std`:

- `std.regex` is a real capability: the Cangjie package links the
  `three_regex_*` C ABI implemented by `wasm-std/three_regex.cpp` and
  `std::regex`.
- `std.net` is an explicit degradation stub. Browser WASI has no raw TCP/UDP;
  DNS, server listen and UDP send/receive throw. Browser networking remains in
  `webnet`, with WebSocket/WebRTC to be added at the engine network layer.
- `std.collection.concurrent` is a mutex-backed compatibility implementation;
  in the single-thread WASI build it has no real cross-system-thread semantics.

`three/scripts/build_wasm_std.py` has been removed; std builds happen only in
this repository. `three.cj` still compiles against its own `libs-wasm/`, which
is populated from this repository's `dist/`.

## Patches applied to upstream sources

All are `wasm32-wasi` platform adaptations and do not change native behaviour:

| File | Change |
| --- | --- |
| `bgfx.cmake/bx/include/bx/platform.h` | new `BX_PLATFORM_WASI` (`__wasi__`) |
| `bgfx.cmake/bx/src/debug.cpp` | disable `__builtin_return_address` call stacks |
| `bgfx.cmake/bx/src/process.cpp` | no `popen`/`pclose` on wasi |
| `bgfx.cmake/bimg/3rdparty/nvtt/nvcore/{posh.h,nvcore.h}` | recognise wasm32 / wasi |
| `JoltPhysics/Jolt/Core/Core.h` | `__wasi__` reuses the `JPH_PLATFORM_WASM` branch |
| `cimgui/CMakeLists.txt` | WASI build branch (libimgui.a = cimgui + imgui_impl_bgfx) |
| `lua-5.5.1/src/luaconf.h` | in C++ mode `LUA_API` becomes `extern "C"` so the public API keeps C names |
| `lua-5.5.1/src/ldo.c` | in C++ exception mode `lua_longjmp.b` is a dummy `int` (no `jmp_buf` on wasi) |

## Removed in this fork

`openssl/`, `tlsbridge/`, `tracy/`, `SDL/`, `openal-soft/`, the per-platform build
scripts and CI workflows. Rationale: browser wasm has no raw sockets/TLS (HTTP goes
through the `webnet` fetch bridge), no profiler transport, no native window system or
audio device (window/audio go through the `webwindow` / `webaudio` host JS bridges),
and LuaJIT was replaced by Lua 5.5.1.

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
