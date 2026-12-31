/*
 * WASI WebGPU host ABI for three.cj.
 *
 * The browser host (webgpu.js) owns the canvas and the WebGPU device. The
 * bgfx WebGPU backend (renderer_webgpu.cpp) calls into this bridge instead of
 * the native Dawn entry points.
 */

#ifndef THREE_WASM_WEBGPU_H_
#define THREE_WASM_WEBGPU_H_

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Create (or return the cached) WGPUSurface for the host canvas. Returns NULL
 * when the host has no WebGPU canvas surface. The returned handle is a WGPU
 * surface pointer owned by the bridge (released by bgfx through wgpuRelease). */
void* three_webgpu_create_surface(void);

/* 1 when the host created a WebGPU device before wasm boot, 0 otherwise. */
int32_t three_webgpu_available(void);

#ifdef __cplusplus
}
#endif

#endif /* THREE_WASM_WEBGPU_H_ */
