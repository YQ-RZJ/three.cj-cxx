# WebGPU host bridge

This directory contains the WASI to WebGPU bridge used by bgfx's WebGPU
backend (`renderer_webgpu.cpp`) on the browser. The engine prefers WebGPU and
falls back to WebGL2 when the host cannot provide a WebGPU device.

## Files

- `webgpu.js` — browser host runtime (`createWebgpuRuntime`). Implements the
  Dawn `webgpu.h` C API entry points used by bgfx on top of `navigator.gpu`.
  It pre-creates the `GPUAdapter`/`GPUDevice` before the Cangjie module boots
  so bgfx's synchronous `wgpuInstanceWaitAny` init path resolves immediately.
- `wasm_webgpu.h` — host ABI shared with `renderer_webgpu.cpp`:
  `three_webgpu_create_surface()` (canvas surface for the WASI platform) and
  `three_webgpu_available()`.
- `webgpu_context_wasi.cpp` — the small C++ shim that cannot live in JS:
  callback trampolines (`wgpuInstanceWaitAny`, `wgpuInstanceProcessEvents`,
  `*FreeMembers`) and the surface/availability exports above.
- `gen_wgpu_schema.py` — parses Dawn's `webgpu.h` and generates
  `generated/wgpu_schema.js` (enum values + wasm32 struct layouts) plus
  `generated/wgpu_layout_check.cpp` (`static_assert` verification).
- `webgpu_build.py` — builds `libwebgpu_glue.a`, regenerates the schema and
  verifies the layout against the C compiler. No Emscripten is required.

## Host ABI

`webgpu.js` exports `createWebgpuRuntime(options)`; it returns:

```js
{
  canvas,
  imports,        // wgpu* / three_wgpu_* wasm imports (stubs when unavailable)
  bindMemory,     // bindMemory(memory, malloc, free) — call after instantiation
  available,      // true when a WebGPU device was created
  device,         // GPUDevice or null
}
```

When `available` is false the returned imports are stubs (`wgpuCreateInstance`
returns 0), so bgfx's WebGPU renderer fails to initialize and its fallback
chain selects the WebGL2 backend. The WebGL bridge is still required in that
case; when WebGPU is selected, `webgl.js`'s `createWebglStubImports()` satisfies
the GL imports because a canvas cannot own both a `webgpu` and a `webgl2`
context.

## Shader compilation

WebGPU only accepts WGSL. The wasm build of `shaderc_capi` enables the tint
backend (`BGFX_BUILD_TOOLS_SHADER_WGSL=ON` on WASI, `SHADERC_CONFIG_HAS_TINT=1`)
so the engine can compile bgfx shaders at runtime through
glslang (HLSL frontend) → SPIR-V → tint → WGSL. The engine selects the `wgsl`
shader profile when the active bgfx renderer is WebGPU and keeps the ESSL 300
profile for the WebGL2 fallback.

## Limitations

- Synchronous GPU readback (`wgpuBufferMapAsync`) cannot block on the browser
  main thread. The bridge reports an error status and serves a zeroed staging
  range, so bgfx's readback paths (`readBuffer`/`readTexture`) degrade to zeros
  instead of crashing. Rendering, compute dispatches and storage-texture
  clustering do not depend on readback.
- `timestamp-query` is intentionally not requested, because bgfx resolves GPU
  timer queries through the same synchronous readback path.

Build the bridge with:

```bash
python webgpu/webgpu_build.py --cjcj-wasm <cjcj-wasm>
```

The resulting `libwebgpu_glue.a` and `wgpu_schema.js` are collected in
`three.cj-cxx/dist/`; a published or synchronized copy is placed in
`three.cj/libs/` and `three.cj/web-runtime/vendor/`.
