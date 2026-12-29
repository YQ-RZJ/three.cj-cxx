/*
 * Non-variadic debug-text entry point for the Cangjie -> bgfx path.
 *
 * Cangjie's FFI cannot safely build a C `va_list` for the variadic
 * `bgfx_dbg_text_printf` on wasm32, so the engine calls this plain
 * (format-free) shim instead.  `%s` also makes literal '%' characters in
 * user text safe.
 */

#include <stdint.h>

#include <bgfx/bgfx.h>

extern "C" void three_bgfx_dbg_text_printf_plain(
      uint16_t _x
    , uint16_t _y
    , uint8_t  _attr
    , const char* _text
    )
{
    bgfx::dbgTextPrintf(_x, _y, _attr, "%s", NULL == _text ? "" : _text);
}
