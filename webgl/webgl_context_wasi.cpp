#include "wasm_webgl.h"

extern "C" EMSCRIPTEN_WEBGL_CONTEXT_HANDLE emscripten_webgl_get_current_context(void) {
    return three_webgl_get_current_context();
}

extern "C" bool emscripten_webgl_enable_extension(
      EMSCRIPTEN_WEBGL_CONTEXT_HANDLE handle
    , const char* name
    ) {
    return 0 != three_webgl_enable_extension(handle, name);
}
