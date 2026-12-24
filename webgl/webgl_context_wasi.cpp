#include "wasm_webgl.h"

/*
 * Reactor entry for browser hosts.
 *
 * wasm-ld synthesizes __wasm_call_ctors for the module's init_array. Calling it
 * directly runs Cangjie package constructors and runtime initialization without
 * entering the command-style _start / main / __wasm_call_dtors sequence, so the
 * host can keep the instance alive and drive exported frame functions.
 */
extern "C" void __wasm_call_ctors(void);

extern "C" void three_host_call_ctors(void) {
    __wasm_call_ctors();
}

extern "C" EMSCRIPTEN_WEBGL_CONTEXT_HANDLE emscripten_webgl_get_current_context(void) {
    return three_webgl_get_current_context();
}

extern "C" bool emscripten_webgl_enable_extension(
      EMSCRIPTEN_WEBGL_CONTEXT_HANDLE handle
    , const char* name
    ) {
    return 0 != three_webgl_enable_extension(handle, name);
}
