cmake_minimum_required(VERSION 3.15)
cmake_policy(SET CMP0091 NEW)
project(cimgui)

# =============================================================================
# three.cj wasm 分支（wasm32-wasi）
# -----------------------------------------------------------------------------
# 用本仓库的 wasi 工具链（../cmake/wasi-cjcj-toolchain.cmake）配置时走这里：
# 产出 libimgui.a = cimgui + imgui_impl_bgfx 的 C 包装，供仓颉引擎 FFI 链接。
#
# 与上游默认分支的差异（wasm 能力有损，已在下方逐个注明）：
#   - 不编 imgui_impl_sdl3.cpp：wasm32-wasi 无 SDL3 后端，UI 输入通道缺失；
#   - IMGUI_DISABLE_DEFAULT_SHELL_FUNCTIONS：wasi 无 fork/execvp，
#     且 imgui.cpp 的默认实现依赖 <sys/wait.h>；
#   - 不定义 IMGUI_DISABLE_OBSOLETE_FUNCTIONS：cimgui.cpp 仍引用
#     GetTexDataAsRGBA32 / IsBuilt 等废弃 API，定义后必然编译失败。
# =============================================================================
if(CMAKE_SYSTEM_NAME STREQUAL "WASI")
    set(CMAKE_CXX_STANDARD 20)
    set(CMAKE_CXX_STANDARD_REQUIRED ON)

    set(_wasm_src_root "${CMAKE_CURRENT_SOURCE_DIR}/..")
    add_library(imgui STATIC
        cimgui.cpp
        cimgui_impl.cpp
        imgui/imgui.cpp
        imgui/imgui_draw.cpp
        imgui/imgui_tables.cpp
        imgui/imgui_widgets.cpp
        imgui/imgui_demo.cpp
        "${_wasm_src_root}/imgui_impl_bgfx/imgui_impl_bgfx_capi.cpp"
    )

    target_include_directories(imgui PRIVATE
        "${CMAKE_CURRENT_SOURCE_DIR}"
        "${CMAKE_CURRENT_SOURCE_DIR}/imgui"
        "${CMAKE_CURRENT_SOURCE_DIR}/imgui/backends"
        "${_wasm_src_root}/imgui_impl_bgfx"
        "${_wasm_src_root}/bgfx.cmake/bgfx/include"
        "${_wasm_src_root}/bgfx.cmake/bx/include"
        "${_wasm_src_root}/bgfx.cmake/bimg/include"
    )

    target_compile_definitions(imgui PRIVATE
        # ImGui 多视口依赖更新版 API，引擎侧不使用
        IMGUI_DISABLE_MULTI_VIEWPORTS
        # cimgui 非变参包装（igText0 / igBulletText0 等，仓颉 FFI 使用）
        CIMGUI_VARGS0
        # wasi 无 fork/execvp，关闭“在系统浏览器/文件管理器打开”的默认实现
        IMGUI_DISABLE_DEFAULT_SHELL_FUNCTIONS
        # bx 要求显式声明 debug 配置（0=release）
        BX_CONFIG_DEBUG=0
        # 让后端实现走 C 链接，与 cimgui_impl.h / 仓颉 FFI 的 extern "C" 声明一致
        "IMGUI_IMPL_API=extern \"C\""
    )
    target_compile_options(imgui PRIVATE -Wno-unused-result)
    set_target_properties(imgui PROPERTIES
        OUTPUT_NAME imgui
        ARCHIVE_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/lib"
    )
    return()
endif()

set (CMAKE_CXX_STANDARD 11)

if (EXISTS ${CMAKE_CURRENT_SOURCE_DIR}/imgui/imgui_tables.cpp)
	set(TABLES_SOURCE "imgui/imgui_tables.cpp")
else()
	set(TABLES_SOURCE "")
endif()


#general settings
file(GLOB IMGUI_SOURCES
    cimgui.cpp
    imgui/imgui.cpp
    imgui/imgui_draw.cpp
    imgui/imgui_demo.cpp
    imgui/imgui_widgets.cpp
	${TABLES_SOURCE}
)

set(IMGUI_STATIC "no" CACHE STRING "Build as a static library")
set(IMGUI_FREETYPE "no" CACHE STRING "Build with freetype library")
set(IMGUI_LIBRARIES )

if(IMGUI_FREETYPE)
	message(STATUS "Building with freetype")
	FIND_PACKAGE(freetype REQUIRED PATHS ${FREETYPE_PATH})
	list(APPEND IMGUI_LIBRARIES freetype)
	list(APPEND IMGUI_SOURCES imgui/misc/freetype/imgui_freetype.cpp)
endif(IMGUI_FREETYPE)

#add library and link
if (IMGUI_STATIC)
    add_library(cimgui STATIC ${IMGUI_SOURCES})
else (IMGUI_STATIC)
    add_library(cimgui SHARED ${IMGUI_SOURCES})
endif (IMGUI_STATIC)

if(IMGUI_FREETYPE)
	target_compile_definitions(cimgui PUBLIC IMGUI_ENABLE_FREETYPE)
	target_compile_definitions(cimgui PUBLIC IMGUI_ENABLE_STB_TRUETYPE)
endif(IMGUI_FREETYPE)

if(IMGUI_WCHAR32)
	target_compile_definitions(cimgui PUBLIC IMGUI_USE_WCHAR32)
endif(IMGUI_WCHAR32)

if(CIMGUI_VARGS0)
	target_compile_definitions(cimgui PUBLIC CIMGUI_VARGS0)
endif(CIMGUI_VARGS0)

add_definitions("-DIMGUI_USER_CONFIG=\"../cimconfig.h\"")
target_compile_definitions(cimgui PUBLIC IMGUI_DISABLE_OBSOLETE_FUNCTIONS=1)
if (WIN32)
    target_compile_definitions(cimgui PUBLIC IMGUI_IMPL_API=extern\t\"C\"\t__declspec\(dllexport\))
    list(APPEND IMGUI_LIBRARIES imm32)
else (WIN32)
    target_compile_definitions(cimgui PUBLIC IMGUI_IMPL_API=extern\t\"C\"\t)
endif (WIN32)

target_include_directories(cimgui PUBLIC ${CMAKE_CURRENT_SOURCE_DIR})
target_include_directories(cimgui PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/imgui)
set_target_properties(cimgui PROPERTIES PREFIX "")
target_link_libraries(cimgui ${IMGUI_LIBRARIES})

#install
install(TARGETS cimgui
    RUNTIME DESTINATION  .
    LIBRARY DESTINATION  .
    ARCHIVE DESTINATION  .
)

#test
set(CIMGUI_TEST "no" CACHE STRING "Enable compilation of a test unit based on imgui null")

if (CIMGUI_TEST)
  add_subdirectory(test)
endif ()
