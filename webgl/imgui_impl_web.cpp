// wasm32-wasi ImGui 平台后端（替代 imgui_impl_sdl3）。
//
// 背景：cimgui 的 wasi 分支不编 imgui_impl_sdl3.cpp（浏览器没有 SDL3 窗口后端），
// 而引擎的 UiContext（经 ffi_exports.cj）固定调用 ImGui_ImplSDL3_InitForOther /
// NewFrame / Shutdown 三个 C 符号。本文件提供它们的最小可用实现：
//   - InitForOther：登记后端名，返回成功；
//   - NewFrame：写入引擎每帧传入的 DisplaySize / DisplayFramebufferScale / DeltaTime
//     （鼠标、键盘、文本、滚轮事件已由 UiContext 经 SDL 事件泵写入 ImGuiIO）；
//   - Shutdown：清空缓存尺寸。
// 帧参数由仓颉侧（UiContext.newFrame）经 three_imgui_web_begin_frame 传入。

#include "imgui.h"

namespace {
float g_DisplayW = 0.0f;
float g_DisplayH = 0.0f;
float g_DeltaTime = 1.0f / 60.0f;
}  // namespace

extern "C" void three_imgui_web_begin_frame(float dt, float w, float h) {
    g_DeltaTime = (dt > 0.0f) ? dt : (1.0f / 60.0f);
    g_DisplayW = w;
    g_DisplayH = h;
}

extern "C" int ImGui_ImplSDL3_InitForOther(void* window) {
    (void)window;
    ImGuiIO& io = ImGui::GetIO();
    io.BackendPlatformName = "imgui_impl_web(wasi)";
    return 1;
}

extern "C" void ImGui_ImplSDL3_NewFrame(void) {
    ImGuiIO& io = ImGui::GetIO();
    if (g_DisplayW > 0.0f && g_DisplayH > 0.0f) {
        io.DisplaySize = ImVec2(g_DisplayW, g_DisplayH);
        io.DisplayFramebufferScale = ImVec2(1.0f, 1.0f);
    }
    io.DeltaTime = g_DeltaTime;
}

extern "C" void ImGui_ImplSDL3_Shutdown(void) {
    g_DisplayW = 0.0f;
    g_DisplayH = 0.0f;
}
