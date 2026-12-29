#pragma once

#include <stdint.h>

typedef int32_t EMSCRIPTEN_WEBGL_CONTEXT_HANDLE;

#ifdef __cplusplus
extern "C" {
#endif

int32_t three_webgl_create_context(int32_t width, int32_t height);
int32_t three_webgl_destroy_context(int32_t handle);
int32_t three_webgl_make_current(int32_t handle);
int32_t three_webgl_resize_context(int32_t handle, int32_t width, int32_t height);
int32_t three_webgl_get_current_context(void);
int32_t three_webgl_enable_extension(int32_t handle, const char* name);
void* three_webgl_get_proc_address(const char* name);

EMSCRIPTEN_WEBGL_CONTEXT_HANDLE emscripten_webgl_get_current_context(void);
bool emscripten_webgl_enable_extension(EMSCRIPTEN_WEBGL_CONTEXT_HANDLE handle, const char* name);

#ifdef __cplusplus
}
#endif
