# WebGL2 host bridge

This directory contains the WASI to WebGL2 bridge: the host-side context and
memory binding, the generated GL forwarding layer, and the bgfx WASI GL
context. Generated files are reproducible with `webgl_build.py`.

## Host ABI

`webgl.js` exports `createWebglRuntime(options)`; it returns an import object
and a `bindMemory(memory, malloc, free)` callback. The three allocator
arguments must come from the Cangjie wasm module; a host can export them as
`three_host_malloc` / `three_host_free` wrappers over its libc allocator.
The import object contains:

```text
three_webgl_create_context(width, height) -> i32
three_webgl_destroy_context(id) -> i32
three_webgl_make_current(id) -> i32
three_webgl_resize_context(id, width, height) -> i32
three_webgl_get_current_context() -> i32
three_webgl_enable_extension(id, namePtr) -> i32
```

The context is created from a `<canvas>` using `webgl2`. The generated
Emscripten GL module supplies the 144 `emscripten_gl*` imports; its memory and
allocator are rebound to the Cangjie module after instantiation. The Cangjie
module is built with `--wasm-threads` and imports shared memory (`env.memory`),
so the page must be cross-origin isolated (COOP `same-origin` + COEP
`require-corp`). `make_current` and `swap_buffers` stay on the browser thread,
and the browser presents the canvas when control returns from
`requestAnimationFrame`. Because the GL module decodes strings from shared
memory, `webgl_build.py` copies shared views before `TextDecoder.decode`.

The wasm-side entry must be a reactor rather than a blocking desktop loop:
export a boot function and a per-frame function, and drive the latter from
`requestAnimationFrame`. `test/windows/base/web/` contains a working host that
does this for the colored-cube demo. The base project also passes
`-z stack-size=8388608 --max-memory=134217728` because glslang shader
compilation needs a large stack and headroom beyond the default 32 MB cap.

`webgl_context_wasi.cpp` also exports `three_host_call_ctors()`, which runs the
reactor startup sequence (`__wasm_call_ctors`, `CJ_MRT_CjRuntimeInit`,
`CJ_MRT_PreInitializePackage`). A browser host should use it instead of
`_start`, then call the exported Cangjie root package initializer (`_CGP...`,
e.g. `_CGP9threeTestiiHv` in the base demo) once so package initialization runs
without entering the command-style `main` / `__wasm_call_dtors` shutdown
sequence. `cjpm` link options reject `$`, so `cj_entry$` itself cannot be
exported through `cjpm.toml`.

## bgfx integration

The repository now contains the WASI-only `glcontext_wasi.cpp`, the generated
GL forwarding layer (`generated/gl_wrappers.cpp`), and the process-address
map (`generated/gl_proc.cpp`). `BgfxCommandExecutor` uses an inline path under
WASI instead of an `SThread`.

Build the bridge with (tool paths are supplied externally; the script contains
no machine-specific absolute paths):

```bash
python webgl/webgl_build.py --cjcj-wasm <cjcj-wasm> --emsdk <emsdk>
```

The resulting `libwebgl_glue.a` and the other native libraries are collected
in `three.cj-cxx/dist/`; a published or synchronized copy is placed in
`three.cj/libs-wasm/` for engine compilation.
