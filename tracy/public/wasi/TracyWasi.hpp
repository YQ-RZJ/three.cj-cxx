#ifndef __TRACYWASI_HPP__
#define __TRACYWASI_HPP__

#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <atomic>

#define TRACY_HAS_CUSTOM_THREAD_ID
#define TRACY_HAS_CUSTOM_USER_INFO
#define TRACY_HAS_CUSTOM_ALLOCATOR
#define TRACY_HAS_CUSTOM_SAFE_COPY

extern "C" const char* three_tracy_user_login(void);
extern "C" const char* three_tracy_user_full_name(void);
extern "C" const char* three_tracy_hostname(void);

namespace tracy
{

inline uint32_t PlatformGetThreadId()
{
    static std::atomic<uint32_t> next { 1 };
    thread_local uint32_t id = next.fetch_add( 1, std::memory_order_relaxed );
    return id;
}

inline const char* PlatformGetUserLogin()
{
    const char* value = three_tracy_user_login();
    return value ? value : "wasm";
}

inline const char* PlatformGetUserFullName()
{
    const char* value = three_tracy_user_full_name();
    return value ? value : "";
}

inline void PlatformGetHostname( char* buf, size_t size )
{
    const char* value = three_tracy_hostname();
    if( !value ) value = "browser";
    if( size > 0 )
    {
        strncpy( buf, value, size - 1 );
        buf[size - 1] = '\0';
    }
}

inline void* PlatformMalloc( size_t size ) { return malloc( size ); }
inline void PlatformFree( void* ptr ) { free( ptr ); }
inline void* PlatformRealloc( void* ptr, size_t size ) { return realloc( ptr, size ); }

inline void PlatformAllocatorInit() {}
inline void PlatformAllocatorThreadInit() {}
inline void PlatformAllocatorFinalize() {}
inline void PlatformAllocatorThreadFinalize() {}

inline bool PlatformSafeMemcpy( void* dst, const void* src, size_t size )
{
    memcpy( dst, src, size );
    return true;
}

}

#endif
