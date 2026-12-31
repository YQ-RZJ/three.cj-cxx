/*
 * WASI WebGPU context / callback bridge for three.cj.
 *
 * The browser host (webgpu.js) implements the WGPU C API entry points used by
 * bgfx (renderer_webgpu.cpp) as wasm imports. A few entry points cannot be
 * written in JS because they invoke wasm function pointers (callbacks) or
 * because they take structs by value: those live here and forward to the host
 * through the `three_wgpu_*` imports.
 */

#include <stdint.h>
#include <stddef.h>

#include <dawn/include/webgpu/webgpu.h>

#include "wasm_webgpu.h"

extern "C" {
// Host imports provided by webgpu.js.
uint32_t three_wgpu_create_canvas_surface(void);
int32_t three_wgpu_available(void);
void three_wgpu_process_events(uint32_t instance);
int32_t three_wgpu_wait_any(uint32_t instance, uint32_t futureCount, uint32_t futuresPtr, uint64_t timeoutNS);
int32_t three_wgpu_take_callback(uint32_t scratchPtr);
void three_wgpu_free_members(int32_t kind, uint32_t structPtr);
}

namespace {

// Scratch record written by three_wgpu_take_callback:
//   [0] callback kind, [1] callback function pointer, [2..] flattened args.
enum CallbackKind : uint32_t
{
    kRequestAdapter = 1,
    kRequestDevice = 2,
    kBufferMap = 3,
    kQueueWorkDone = 4,
    kCompilationInfo = 5,
    kUncapturedError = 6,
    kDeviceLost = 7,
    kPopErrorScope = 8,
    kCreateComputePipelineAsync = 9,
    kCreateRenderPipelineAsync = 10,
};

uint32_t g_callbackScratch[16];
WGPUDevice g_deviceLostDevice = nullptr;

inline WGPUStringView makeStringView(uint32_t _ptr, uint32_t _len)
{
    WGPUStringView view;
    view.data = reinterpret_cast<const char*>(static_cast<uintptr_t>(_ptr));
    view.length = static_cast<size_t>(_len);
    return view;
}

void dispatchCallbacks()
{
    while (0 != three_wgpu_take_callback(static_cast<uint32_t>(reinterpret_cast<uintptr_t>(g_callbackScratch))))
    {
        const uint32_t kind = g_callbackScratch[0];
        const uintptr_t fn = static_cast<uintptr_t>(g_callbackScratch[1]);
        if (0 == fn)
        {
            continue;
        }

        switch (kind)
        {
        case kRequestAdapter:
            reinterpret_cast<WGPURequestAdapterCallback>(fn)(
                static_cast<WGPURequestAdapterStatus>(g_callbackScratch[2]),
                reinterpret_cast<WGPUAdapter>(static_cast<uintptr_t>(g_callbackScratch[3])),
                makeStringView(g_callbackScratch[4], g_callbackScratch[5]),
                reinterpret_cast<void*>(static_cast<uintptr_t>(g_callbackScratch[6])),
                reinterpret_cast<void*>(static_cast<uintptr_t>(g_callbackScratch[7])));
            break;

        case kRequestDevice:
            g_deviceLostDevice = reinterpret_cast<WGPUDevice>(static_cast<uintptr_t>(g_callbackScratch[3]));
            reinterpret_cast<WGPURequestDeviceCallback>(fn)(
                static_cast<WGPURequestDeviceStatus>(g_callbackScratch[2]),
                g_deviceLostDevice,
                makeStringView(g_callbackScratch[4], g_callbackScratch[5]),
                reinterpret_cast<void*>(static_cast<uintptr_t>(g_callbackScratch[6])),
                reinterpret_cast<void*>(static_cast<uintptr_t>(g_callbackScratch[7])));
            break;

        case kBufferMap:
            reinterpret_cast<WGPUBufferMapCallback>(fn)(
                static_cast<WGPUMapAsyncStatus>(g_callbackScratch[2]),
                makeStringView(g_callbackScratch[3], g_callbackScratch[4]),
                reinterpret_cast<void*>(static_cast<uintptr_t>(g_callbackScratch[5])),
                reinterpret_cast<void*>(static_cast<uintptr_t>(g_callbackScratch[6])));
            break;

        case kQueueWorkDone:
            reinterpret_cast<WGPUQueueWorkDoneCallback>(fn)(
                static_cast<WGPUQueueWorkDoneStatus>(g_callbackScratch[2]),
                makeStringView(g_callbackScratch[3], g_callbackScratch[4]),
                reinterpret_cast<void*>(static_cast<uintptr_t>(g_callbackScratch[5])),
                reinterpret_cast<void*>(static_cast<uintptr_t>(g_callbackScratch[6])));
            break;

        case kCompilationInfo:
            reinterpret_cast<WGPUCompilationInfoCallback>(fn)(
                static_cast<WGPUCompilationInfoRequestStatus>(g_callbackScratch[2]),
                reinterpret_cast<const WGPUCompilationInfo*>(static_cast<uintptr_t>(g_callbackScratch[3])),
                reinterpret_cast<void*>(static_cast<uintptr_t>(g_callbackScratch[4])),
                reinterpret_cast<void*>(static_cast<uintptr_t>(g_callbackScratch[5])));
            break;

        case kUncapturedError:
            reinterpret_cast<WGPUUncapturedErrorCallback>(fn)(
                &g_deviceLostDevice,
                static_cast<WGPUErrorType>(g_callbackScratch[2]),
                makeStringView(g_callbackScratch[3], g_callbackScratch[4]),
                reinterpret_cast<void*>(static_cast<uintptr_t>(g_callbackScratch[5])),
                reinterpret_cast<void*>(static_cast<uintptr_t>(g_callbackScratch[6])));
            break;

        case kDeviceLost:
            g_deviceLostDevice = reinterpret_cast<WGPUDevice>(static_cast<uintptr_t>(g_callbackScratch[2]));
            reinterpret_cast<WGPUDeviceLostCallback>(fn)(
                &g_deviceLostDevice,
                static_cast<WGPUDeviceLostReason>(g_callbackScratch[3]),
                makeStringView(g_callbackScratch[4], g_callbackScratch[5]),
                reinterpret_cast<void*>(static_cast<uintptr_t>(g_callbackScratch[6])),
                reinterpret_cast<void*>(static_cast<uintptr_t>(g_callbackScratch[7])));
            break;

        case kPopErrorScope:
            reinterpret_cast<WGPUPopErrorScopeCallback>(fn)(
                static_cast<WGPUPopErrorScopeStatus>(g_callbackScratch[2]),
                static_cast<WGPUErrorType>(g_callbackScratch[3]),
                makeStringView(g_callbackScratch[4], g_callbackScratch[5]),
                reinterpret_cast<void*>(static_cast<uintptr_t>(g_callbackScratch[6])),
                reinterpret_cast<void*>(static_cast<uintptr_t>(g_callbackScratch[7])));
            break;

        case kCreateComputePipelineAsync:
            reinterpret_cast<WGPUCreateComputePipelineAsyncCallback>(fn)(
                static_cast<WGPUCreatePipelineAsyncStatus>(g_callbackScratch[2]),
                reinterpret_cast<WGPUComputePipeline>(static_cast<uintptr_t>(g_callbackScratch[3])),
                makeStringView(g_callbackScratch[4], g_callbackScratch[5]),
                reinterpret_cast<void*>(static_cast<uintptr_t>(g_callbackScratch[6])),
                reinterpret_cast<void*>(static_cast<uintptr_t>(g_callbackScratch[7])));
            break;

        case kCreateRenderPipelineAsync:
            reinterpret_cast<WGPUCreateRenderPipelineAsyncCallback>(fn)(
                static_cast<WGPUCreatePipelineAsyncStatus>(g_callbackScratch[2]),
                reinterpret_cast<WGPURenderPipeline>(static_cast<uintptr_t>(g_callbackScratch[3])),
                makeStringView(g_callbackScratch[4], g_callbackScratch[5]),
                reinterpret_cast<void*>(static_cast<uintptr_t>(g_callbackScratch[6])),
                reinterpret_cast<void*>(static_cast<uintptr_t>(g_callbackScratch[7])));
            break;

        default:
            break;
        }
    }
}

} // namespace

extern "C" {

void* three_webgpu_create_surface(void)
{
    return reinterpret_cast<void*>(static_cast<uintptr_t>(three_wgpu_create_canvas_surface()));
}

int32_t three_webgpu_available(void)
{
    return three_wgpu_available();
}

} // extern "C"

WGPUWaitStatus wgpuInstanceWaitAny(
      WGPUInstance _instance
    , size_t _futureCount
    , WGPUFutureWaitInfo* _futures
    , uint64_t _timeoutNS
    )
{
    const int32_t status = three_wgpu_wait_any(
          static_cast<uint32_t>(reinterpret_cast<uintptr_t>(_instance))
        , static_cast<uint32_t>(_futureCount)
        , static_cast<uint32_t>(reinterpret_cast<uintptr_t>(_futures))
        , _timeoutNS
        );
    dispatchCallbacks();
    return static_cast<WGPUWaitStatus>(status);
}

void wgpuInstanceProcessEvents(WGPUInstance _instance)
{
    three_wgpu_process_events(static_cast<uint32_t>(reinterpret_cast<uintptr_t>(_instance)));
    dispatchCallbacks();
}

void wgpuAdapterInfoFreeMembers(WGPUAdapterInfo _adapterInfo)
{
    three_wgpu_free_members(0, static_cast<uint32_t>(reinterpret_cast<uintptr_t>(&_adapterInfo)));
}

void wgpuSupportedFeaturesFreeMembers(WGPUSupportedFeatures _supportedFeatures)
{
    three_wgpu_free_members(1, static_cast<uint32_t>(reinterpret_cast<uintptr_t>(&_supportedFeatures)));
}

void wgpuSupportedWGSLLanguageFeaturesFreeMembers(WGPUSupportedWGSLLanguageFeatures _supportedWGSLLanguageFeatures)
{
    three_wgpu_free_members(2, static_cast<uint32_t>(reinterpret_cast<uintptr_t>(&_supportedWGSLLanguageFeatures)));
}

void wgpuSurfaceCapabilitiesFreeMembers(WGPUSurfaceCapabilities _surfaceCapabilities)
{
    three_wgpu_free_members(3, static_cast<uint32_t>(reinterpret_cast<uintptr_t>(&_surfaceCapabilities)));
}
