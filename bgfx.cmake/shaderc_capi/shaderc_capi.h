/*
 * C API for bgfx shader compiler (shaderc).
 * Compiles shader source from memory and outputs bgfx-compatible binary shaders.
 *
 * Input:  shader source code + varying.def.sc content (memory buffers)
 * Output: bgfx binary shader (FSH/VSH/CSH format) directly usable by bgfx::createShader()
 *
 * Design: all input/output via memory buffers, no file system access.
 * All output memory is allocated by the API and freed by the caller via sc_result_free().
 */

#ifndef SHADERC_CAPI_H_HEADER_GUARD
#define SHADERC_CAPI_H_HEADER_GUARD

#include <stdint.h>
#include <stdbool.h>

// Windows 共享库（DLL）构建时显式导出 C API：
// MinGW/lld 默认会自动导出全部符号；而 shaderc_capi.dll 不能 --export-all-symbols
// （debug 构建下内嵌 glslang/spirv-opt/spirv-cross 的 7.9 万符号超过 PE 导出表
// 65535 上限，ld.lld 直接链接失败），故由本宏标记对外入口。
#if defined(_WIN32) && defined(SHADERC_CAPI_BUILD_DLL)
#  define SC_API __declspec(dllexport)
#else
#  define SC_API
#endif

#if defined(__cplusplus)
extern "C" {
#endif // defined(__cplusplus)

// =============================================================================
// Version
// =============================================================================

SC_API void sc_version(int32_t* _major, int32_t* _minor);

// =============================================================================
// Shader type
// =============================================================================

typedef enum sc_type
{
	SC_VERTEX   = 'v',
	SC_FRAGMENT = 'f',
	SC_COMPUTE  = 'c',

} sc_type_t;

// =============================================================================
// Return codes
// =============================================================================

typedef enum sc_result_code
{
	SC_SUCCESS            =  0,
	SC_ERROR_UNKNOWN      = -1,
	SC_ERROR_INVALID_PARAM = -2,
	SC_ERROR_COMPILE_FAILED = -3,
	SC_ERROR_UNKNOWN_PROFILE = -4,
	SC_ERROR_INPUT_TOO_LARGE = -5,

} sc_result_code_t;

// =============================================================================
// Compile options
// =============================================================================

typedef struct sc_options
{
	sc_type_t shader_type;         // Vertex, fragment, or compute
	const char* platform;          // "windows", "linux", "android", "ios", "osx", "asm.js"
	const char* profile;           // e.g. "120", "300_es", "5_0", "spirv", "metal", "wgsl"

	bool raw;                      // Raw mode (no bgfx wrapper, pass-through)
	bool debug;                    // Include debug information
	bool optimize;                 // Enable optimization
	uint32_t optimization_level;   // 0-3 (used when optimize=true)
	bool preprocess_only;          // Only run preprocessor, output preprocessed source
	bool disasm;                   // Output disassembly instead of binary

	// Include directories (for #include directives in shader source)
	const char* const* include_dirs;
	uint32_t           num_include_dirs;

	// Preprocessor defines ("NAME=VALUE" format)
	const char* const* defines;
	uint32_t           num_defines;

} sc_options_t;

// =============================================================================
// Compile result
// =============================================================================

typedef struct sc_result
{
	int32_t   status;     // 0 = success, negative = error code
	void*     data;       // Binary shader output (NULL on failure)
	uint32_t  size;       // Size of output data in bytes
	char*     message;    // Compiler log / error message (caller must free with sc_result_free)

} sc_result_t;

// =============================================================================
// Core API
// =============================================================================

/// Compile a shader from memory.
///
/// @param _varying_def    Varying definition file content (varying.def.sc), may be NULL.
/// @param _varying_size   Size of varying definition in bytes.
/// @param _shader_source  Shader source code.
/// @param _shader_size    Size of shader source in bytes.
/// @param _options        Compile options (must not be NULL).
/// @param _out_result     Output result (caller must call sc_result_free() when done).
///
/// @return SC_SUCCESS (0) on success, negative error code on failure.
SC_API int32_t sc_compile(
	  const void* _varying_def
	, uint32_t    _varying_size
	, const void* _shader_source
	, uint32_t    _shader_size
	, const sc_options_t* _options
	, sc_result_t* _out_result
);

/// Free all memory associated with an sc_result_t.
SC_API void sc_result_free(sc_result_t* _result);

// =============================================================================
// Asynchronous compile (background pthread)
// =============================================================================
//
// Inputs are deep-copied on submit, so the caller may release them right away.
// On wasm32-wasi the job runs on a persistent background pthread created via
// `wasi.thread-spawn` (the host must provide a thread pool); on other targets
// the job is compiled inline and is already done when sc_compile_async returns.
//
// Typical usage:
//   sc_job_t* job = sc_compile_async(...);
//   sc_job_wait(job);              // spin/yield until done (never futex-waits on main thread)
//   sc_job_take_result(job, &res); // transfers result ownership and frees the job
//   ... use res ...
//   sc_result_free(&res);

typedef struct sc_job sc_job_t;

/// Submit a compile job to the background worker.
/// @return Job handle, or NULL on invalid parameters.
SC_API sc_job_t* sc_compile_async(
	  const void* _varying_def
	, uint32_t    _varying_size
	, const void* _shader_source
	, uint32_t    _shader_size
	, const sc_options_t* _options
);

/// Wait until the job has finished. Spins with sched_yield() so it is safe to
/// call from the browser main thread (wasi-libc futex waits are not).
/// @return The compile status (SC_SUCCESS or a negative error code).
SC_API int32_t sc_job_wait(sc_job_t* _job);

/// Copy the finished result into _out_result (caller owns it and must call
/// sc_result_free) and free the job handle. Must be called after sc_job_wait.
SC_API void sc_job_take_result(sc_job_t* _job, sc_result_t* _out_result);

/// Free a job handle without taking its result (also frees the result).
SC_API void sc_job_free(sc_job_t* _job);

/// Get the list of supported profile names.
/// @param _count Output: number of profiles.
/// @return Array of profile name strings (do not free).
SC_API const char* const* sc_get_profiles(uint32_t* _count);

#if defined(__cplusplus)
} // extern "C"
#endif // defined(__cplusplus)

#endif // SHADERC_CAPI_H_HEADER_GUARD