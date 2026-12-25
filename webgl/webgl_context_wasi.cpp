#include "wasm_webgl.h"

/*
 * Reactor entry for browser hosts.
 *
 * wasm-ld synthesizes __wasm_call_ctors for the module's init_array. Running it
 * together with the Cangjie runtime image/context initialization matches the
 * reactor startup sequence emitted by cjc's wasm-js loader, without entering
 * the command-style _start / main / __wasm_call_dtors sequence, so the host can
 * keep the instance alive and drive exported frame functions.
 */
extern "C" void __wasm_call_ctors(void);
extern "C" void CJ_MRT_CjRuntimeInit(void);
extern "C" void CJ_MRT_PreInitializePackage(void*);

extern "C" void three_host_call_ctors(void) {
    __wasm_call_ctors();
    CJ_MRT_CjRuntimeInit();
    CJ_MRT_PreInitializePackage(nullptr);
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
