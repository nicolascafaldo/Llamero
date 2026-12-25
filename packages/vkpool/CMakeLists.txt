cmake_minimum_required(VERSION 3.20)
project(vkpool VERSION 0.1.0 LANGUAGES CXX C)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

option(VKPOOL_BUILD_LAYER "Build transparent Vulkan Virtual-Device Layer (libVkLayer_vkpool.so)" ON)
option(VKPOOL_BUILD_CLI "Build standalone vkpool-cli runner and diagnostic tool" ON)
option(VKPOOL_BUILD_TESTS "Build unit and Vulkan integration tests" ON)

find_package(Vulkan REQUIRED)
find_package(Threads REQUIRED)

# Optional GLSL compiler for test/benchmark SPIR-V shaders
find_program(GLSLANG_VALIDATOR glslangValidator)
find_program(GLSLC glslc)

# ---------------------------------------------------------------------------
# 1. Core Multi-GPU Pool Library (libvkpool_core)
# ---------------------------------------------------------------------------
add_library(vkpool_core SHARED
    src/core/device_manager.cpp
    src/core/memory_allocator.cpp
    src/core/transfer_engine.cpp
    src/core/dispatch_router.cpp
    src/core/pool_engine.cpp
    src/core/pipeline_scheduler.cpp
    src/core/tensor_parallel.cpp
    src/core/tiered_prefetcher.cpp
    src/core/sparse_buffer.cpp
    src/core/net_transport.cpp
    src/core/vkpool_c_api.cpp
)
add_library(vkpool::core ALIAS vkpool_core)

target_include_directories(vkpool_core
    PUBLIC
        $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>
        $<INSTALL_INTERFACE:include>
)

target_link_libraries(vkpool_core
    PUBLIC
        Vulkan::Vulkan
        Threads::Threads
    PRIVATE
        ${CMAKE_DL_LIBS}
)

target_compile_options(vkpool_core PRIVATE
    -Wall -Wextra -Wpedantic
    $<$<CONFIG:Release>:-O3>
)

set_target_properties(vkpool_core PROPERTIES
    VERSION ${PROJECT_VERSION}
    SOVERSION 0
    POSITION_INDEPENDENT_CODE ON
)

# ---------------------------------------------------------------------------
# 2. Transparent Vulkan Virtual-Device Layer (libVkLayer_vkpool.so)
# ---------------------------------------------------------------------------
if(VKPOOL_BUILD_LAYER)
    add_library(VkLayer_vkpool SHARED
        src/layer/vk_layer_vkpool.cpp
    )

    target_include_directories(VkLayer_vkpool
        PRIVATE
            ${CMAKE_CURRENT_SOURCE_DIR}/include
    )

    target_link_libraries(VkLayer_vkpool
        PRIVATE
            vkpool_core
            Vulkan::Vulkan
            Threads::Threads
            ${CMAKE_DL_LIBS}
    )

    target_compile_options(VkLayer_vkpool PRIVATE
        -Wall -Wextra
        -fvisibility=hidden
        $<$<CONFIG:Release>:-O3>
    )

    set_target_properties(VkLayer_vkpool PROPERTIES
        PREFIX "lib"
        OUTPUT_NAME "VkLayer_vkpool"
        POSITION_INDEPENDENT_CODE ON
        BUILD_RPATH "$ORIGIN"
        INSTALL_RPATH "$ORIGIN"
    )

    # Generate Khronos Vulkan implicit/explicit layer manifest alongside the .so
    set(VKPOOL_LAYER_LIB_PATH "./libVkLayer_vkpool.so")
    configure_file(
        ${CMAKE_CURRENT_SOURCE_DIR}/src/layer/VkLayer_vkpool.json.in
        ${CMAKE_CURRENT_BINARY_DIR}/VkLayer_vkpool.json
        @ONLY
    )
endif()

# ---------------------------------------------------------------------------
# 3. Standalone CLI Runner & Benchmark Tool (vkpool-cli)
# ---------------------------------------------------------------------------
if(VKPOOL_BUILD_CLI)
    add_executable(vkpool-cli
        src/cli/vkpool_cli.cpp
    )

    target_link_libraries(vkpool-cli
        PRIVATE
            vkpool_core
            Vulkan::Vulkan
            Threads::Threads
    )

    target_compile_options(vkpool-cli PRIVATE -Wall -Wextra)
    set_target_properties(vkpool-cli PROPERTIES
        BUILD_RPATH "$ORIGIN"
        INSTALL_RPATH "$ORIGIN"
    )
endif()

# ---------------------------------------------------------------------------
# 4. Compile Test/Benchmark Compute Shader to SPIR-V (when glslangValidator/glslc exists)
# ---------------------------------------------------------------------------
set(VKPOOL_TEST_SPV "${CMAKE_CURRENT_BINARY_DIR}/vec_add_scale.spv")
if(GLSLANG_VALIDATOR)
    add_custom_command(
        OUTPUT ${VKPOOL_TEST_SPV}
        COMMAND ${GLSLANG_VALIDATOR} -V ${CMAKE_CURRENT_SOURCE_DIR}/shaders/vec_add_scale.comp -o ${VKPOOL_TEST_SPV}
        DEPENDS ${CMAKE_CURRENT_SOURCE_DIR}/shaders/vec_add_scale.comp
        COMMENT "Compiling vec_add_scale.comp -> SPIR-V via glslangValidator"
    )
    add_custom_target(vkpool_shaders ALL DEPENDS ${VKPOOL_TEST_SPV})
elseif(GLSLC)
    add_custom_command(
        OUTPUT ${VKPOOL_TEST_SPV}
        COMMAND ${GLSLC} ${CMAKE_CURRENT_SOURCE_DIR}/shaders/vec_add_scale.comp -o ${VKPOOL_TEST_SPV}
        DEPENDS ${CMAKE_CURRENT_SOURCE_DIR}/shaders/vec_add_scale.comp
        COMMENT "Compiling vec_add_scale.comp -> SPIR-V via glslc"
    )
    add_custom_target(vkpool_shaders ALL DEPENDS ${VKPOOL_TEST_SPV})
endif()

# ---------------------------------------------------------------------------
# 5. Unit & Integration Tests
# ---------------------------------------------------------------------------
if(VKPOOL_BUILD_TESTS)
    enable_testing()

    add_executable(test_allocator_and_router
        tests/test_allocator_and_router.cpp
    )
    target_link_libraries(test_allocator_and_router PRIVATE vkpool_core Threads::Threads)
    target_compile_options(test_allocator_and_router PRIVATE -Wall -Wextra)
    add_test(NAME allocator_and_router COMMAND test_allocator_and_router)

    add_executable(test_core_vulkan
        tests/test_core_vulkan.cpp
    )
    target_link_libraries(test_core_vulkan PRIVATE vkpool_core Vulkan::Vulkan Threads::Threads)
    target_compile_definitions(test_core_vulkan PRIVATE VKPOOL_TEST_SPV_PATH="${VKPOOL_TEST_SPV}")
    target_compile_options(test_core_vulkan PRIVATE -Wall -Wextra)
    if(TARGET vkpool_shaders)
        add_dependencies(test_core_vulkan vkpool_shaders)
    endif()
    add_test(NAME core_vulkan_multi_gpu COMMAND test_core_vulkan)

    add_executable(test_perf_residency
        tests/test_perf_residency.cpp
    )
    target_link_libraries(test_perf_residency PRIVATE vkpool_core Vulkan::Vulkan Threads::Threads)
    target_compile_definitions(test_perf_residency PRIVATE VKPOOL_TEST_SPV_PATH="${VKPOOL_TEST_SPV}")
    target_compile_options(test_perf_residency PRIVATE -Wall -Wextra)
    if(TARGET vkpool_shaders)
        add_dependencies(test_perf_residency vkpool_shaders)
    endif()
    add_test(NAME perf_residency_and_cache COMMAND test_perf_residency)

    add_executable(test_tier2_pipeline_and_tp
        tests/test_tier2_pipeline_and_tp.cpp
    )
    target_link_libraries(test_tier2_pipeline_and_tp PRIVATE vkpool_core Vulkan::Vulkan Threads::Threads)
    target_compile_definitions(test_tier2_pipeline_and_tp PRIVATE VKPOOL_TEST_SPV_PATH="${VKPOOL_TEST_SPV}")
    target_compile_options(test_tier2_pipeline_and_tp PRIVATE -Wall -Wextra)
    if(TARGET vkpool_shaders)
        add_dependencies(test_tier2_pipeline_and_tp vkpool_shaders)
    endif()
    add_test(NAME tier2_pipeline_and_tp COMMAND test_tier2_pipeline_and_tp)

    add_executable(test_tier3_prefetcher
        tests/test_tier3_prefetcher.cpp
    )
    target_link_libraries(test_tier3_prefetcher PRIVATE vkpool_core Vulkan::Vulkan Threads::Threads)
    target_compile_definitions(test_tier3_prefetcher PRIVATE VKPOOL_TEST_SPV_PATH="${VKPOOL_TEST_SPV}")
    target_compile_options(test_tier3_prefetcher PRIVATE -Wall -Wextra)
    if(TARGET vkpool_shaders)
        add_dependencies(test_tier3_prefetcher vkpool_shaders)
    endif()
    add_test(NAME tier3_prefetcher COMMAND test_tier3_prefetcher)

    add_executable(test_tier4_sparse_and_net
        tests/test_tier4_sparse_and_net.cpp
    )
    target_link_libraries(test_tier4_sparse_and_net PRIVATE vkpool_core Vulkan::Vulkan Threads::Threads)
    target_compile_definitions(test_tier4_sparse_and_net PRIVATE VKPOOL_TEST_SPV_PATH="${VKPOOL_TEST_SPV}")
    target_compile_options(test_tier4_sparse_and_net PRIVATE -Wall -Wextra)
    if(TARGET vkpool_shaders)
        add_dependencies(test_tier4_sparse_and_net vkpool_shaders)
    endif()
    add_test(NAME tier4_sparse_and_net COMMAND test_tier4_sparse_and_net)

    if(VKPOOL_BUILD_LAYER)
        add_executable(test_layer_e2e
            tests/test_layer_e2e.cpp
        )
        target_link_libraries(test_layer_e2e PRIVATE Vulkan::Vulkan Threads::Threads)
        target_compile_definitions(test_layer_e2e PRIVATE
            VKPOOL_LAYER_DIR="${CMAKE_CURRENT_BINARY_DIR}"
            VKPOOL_TEST_SPV_PATH="${VKPOOL_TEST_SPV}"
        )
        target_compile_options(test_layer_e2e PRIVATE -Wall -Wextra)
        if(TARGET vkpool_shaders)
            add_dependencies(test_layer_e2e vkpool_shaders)
        endif()
        add_test(NAME layer_e2e_unified_vram COMMAND test_layer_e2e)
        set_tests_properties(layer_e2e_unified_vram PROPERTIES
            ENVIRONMENT "VK_LAYER_PATH=${CMAKE_CURRENT_BINARY_DIR};VK_INSTANCE_LAYERS=VK_LAYER_VKPOOL_unified_vram;VKPOOL_SIMULATE_MULTI_GPU=2"
        )
    endif()
endif()
