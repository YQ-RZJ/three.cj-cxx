# WebGL2 host bridge

This directory contains the WASI to WebGL2 bridge: the host-side context and
memory binding, the generated GL forwarding layer, and the bgfx WASI GL
context. Generated files are reproducible with `webgl_build.py`.

## Host ABI

`webgl.js` exports `createWebglRuntime(options)`; it returns an import object
and a `bindMemory(memory, malloc, free)` callback. The import object contains:

```text
three_webgl_create_context(width, height) -> i32
three_webgl_destroy_context(id) -> i32
three_webgl_make_current(id) -> i32
three_webgl_get_width(id) -> i32
three_webgl_get_height(id) -> i32
three_webgl_swap_buffers(id) -> i32
three_webgl_get_error(id) -> i32
```

The context is created from a `<canvas>` using `webgl2`. The generated
Emscripten GL module supplies the 144 `emscripten_gl*` imports; its memory and
allocator are rebound to the Cangjie module after instantiation. In the
single-thread WASI model `make_current` and `swap_buffers` stay on the browser
thread, and the browser presents the canvas when control returns from
`requestAnimationFrame`.

## bgfx integration

The repository now contains the WASI-only `glcontext_wasi.cpp`, the generated
GL forwarding layer (`generated/gl_wrappers.cpp`), and the process-address
map (`generated/gl_proc.cpp`). `BgfxCommandExecutor` uses an inline path under
WASI instead of an `SThread`.

Build the bridge with:

```bash
python webgl/webgl_build.py
```

The resulting `libwebgl_glue.a` and the other native libraries are collected
in `three.cj-cxx-hub/dist/`; a published or synchronized copy is placed in
`three.cj/libs-wasm/` for engine compilation.
