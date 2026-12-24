#include "lua.h"
#include "lauxlib.h"
#include "lualib.h"

#include <cstddef>

/*
 * Lua 5.1 compatibility surface for the three.cj Lua binding.
 *
 * Lua 5.5 removed several 5.1 entry points or turned them into macros.
 * Keep the old C ABI here so the Cangjie binding does not need to expose
 * a different public API.
 */

#ifdef lua_call
#undef lua_call
#endif
#ifdef lua_pcall
#undef lua_pcall
#endif
#ifdef lua_remove
#undef lua_remove
#endif
#ifdef lua_insert
#undef lua_insert
#endif
#ifdef lua_replace
#undef lua_replace
#endif
#ifdef lua_tonumber
#undef lua_tonumber
#endif
#ifdef lua_tointeger
#undef lua_tointeger
#endif
#ifdef lua_equal
#undef lua_equal
#endif
#ifdef lua_lessthan
#undef lua_lessthan
#endif
#ifdef lua_objlen
#undef lua_objlen
#endif
#ifdef lua_getfenv
#undef lua_getfenv
#endif
#ifdef lua_setfenv
#undef lua_setfenv
#endif
#ifdef lua_yield
#undef lua_yield
#endif
#ifdef lua_newuserdata
#undef lua_newuserdata
#endif
#ifdef luaL_loadfile
#undef luaL_loadfile
#endif
#ifdef luaL_loadbuffer
#undef luaL_loadbuffer
#endif
#ifdef luaL_openlibs
#undef luaL_openlibs
#endif
#ifdef luaL_prepbuffer
#undef luaL_prepbuffer
#endif

namespace {

void ensure_library_table(lua_State* L, const char* name) {
    if (name == nullptr) {
        return;
    }
    lua_getglobal(L, name);
    if (!lua_istable(L, -1)) {
        lua_pop(L, 1);
        lua_newtable(L);
        lua_pushvalue(L, -1);
        lua_setglobal(L, name);
    }
}

}  // namespace

extern "C" {

void lua_call(lua_State* L, int nargs, int nresults) {
    lua_callk(L, nargs, nresults, 0, nullptr);
}

int lua_pcall(lua_State* L, int nargs, int nresults, int errfunc) {
    return lua_pcallk(L, nargs, nresults, errfunc, 0, nullptr);
}

void lua_remove(lua_State* L, int idx) {
    lua_rotate(L, idx, -1);
    lua_pop(L, 1);
}

void lua_insert(lua_State* L, int idx) {
    lua_rotate(L, idx, 1);
}

void lua_replace(lua_State* L, int idx) {
    lua_copy(L, -1, idx);
    lua_pop(L, 1);
}

int lua_equal(lua_State* L, int idx1, int idx2) {
    return lua_compare(L, idx1, idx2, LUA_OPEQ);
}

int lua_lessthan(lua_State* L, int idx1, int idx2) {
    return lua_compare(L, idx1, idx2, LUA_OPLT);
}

lua_Number lua_tonumber(lua_State* L, int idx) {
    return lua_tonumberx(L, idx, nullptr);
}

lua_Integer lua_tointeger(lua_State* L, int idx) {
    return lua_tointegerx(L, idx, nullptr);
}

lua_Unsigned lua_objlen(lua_State* L, int idx) {
    return lua_rawlen(L, idx);
}

void* lua_newuserdata(lua_State* L, size_t size) {
    return lua_newuserdatauv(L, size, 1);
}

void lua_getfenv(lua_State* L, int idx) {
    (void)idx;
    lua_rawgeti(L, LUA_REGISTRYINDEX, LUA_RIDX_GLOBALS);
}

int lua_setfenv(lua_State* L, int idx) {
    (void)idx;
    lua_pop(L, 1);
    return 0;
}

int lua_cpcall(lua_State* L, lua_CFunction func, void* ud) {
    lua_pushcfunction(L, func);
    lua_pushlightuserdata(L, ud);
    return lua_pcallk(L, 1, 0, 0, 0, nullptr);
}

int lua_loadx(lua_State* L, lua_Reader reader, void* dt,
              const char* chunkname, const char* mode) {
    return lua_load(L, reader, dt, chunkname, mode);
}

int lua_yield(lua_State* L, int nresults) {
    return lua_yieldk(L, nresults, 0, nullptr);
}

void lua_setlevel(lua_State* from, lua_State* to) {
    (void)from;
    (void)to;
}

void luaL_openlib(lua_State* L, const char* libname,
                  const luaL_Reg* funcs, int nup) {
    ensure_library_table(L, libname);
    luaL_setfuncs(L, funcs, nup);
}

void luaL_register(lua_State* L, const char* libname, const luaL_Reg* funcs) {
    luaL_openlib(L, libname, funcs, 0);
}

int luaL_typerror(lua_State* L, int narg, const char* tname) {
    return luaL_typeerror(L, narg, tname);
}

int luaL_loadfile(lua_State* L, const char* filename) {
    return luaL_loadfilex(L, filename, nullptr);
}

int luaL_loadbuffer(lua_State* L, const char* buff, size_t size,
                    const char* name) {
    return luaL_loadbufferx(L, buff, size, name, nullptr);
}

const char* luaL_findtable(lua_State* L, int idx, const char* fname,
                           int szhint) {
    (void)L;
    (void)idx;
    (void)fname;
    (void)szhint;
    return nullptr;
}

void luaL_pushmodule(lua_State* L, const char* modname, int sizehint) {
    (void)sizehint;
    lua_getglobal(L, modname);
    if (!lua_istable(L, -1)) {
        lua_pop(L, 1);
        lua_newtable(L);
        lua_pushvalue(L, -1);
        lua_setglobal(L, modname);
    }
}

char* luaL_prepbuffer(luaL_Buffer* B) {
    return luaL_prepbuffsize(B, LUAL_BUFFERSIZE);
}

void luaL_openlibs(lua_State* L) {
    luaL_openselectedlibs(L, ~0, 0);
}

int luaopen_bit(lua_State* L) {
    (void)L;
    return 0;
}

int luaopen_jit(lua_State* L) {
    (void)L;
    return 0;
}

int luaopen_ffi(lua_State* L) {
    (void)L;
    return 0;
}

int luaopen_string_buffer(lua_State* L) {
    (void)L;
    return 0;
}

int luaJIT_setmode(lua_State* L, int idx, int mode) {
    (void)L;
    (void)idx;
    (void)mode;
    return 0;
}

typedef void (*luaJIT_profile_callback)(lua_State*, void*, int, int);

void luaJIT_profile_start(lua_State* L, const char* mode,
                          luaJIT_profile_callback cb, void* data) {
    (void)L;
    (void)mode;
    (void)cb;
    (void)data;
}

void luaJIT_profile_stop(lua_State* L) {
    (void)L;
}

const char* luaJIT_profile_dumpstack(lua_State* L, const char* fmt,
                                     int depth, size_t* len) {
    (void)L;
    (void)fmt;
    (void)depth;
    if (len != nullptr) {
        *len = 0;
    }
    return nullptr;
}

}  // extern "C"
