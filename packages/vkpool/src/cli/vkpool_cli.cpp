#include "vkpool/device_manager.hpp"
#include "vkpool/net_transport.hpp"
#include "vkpool/tensor_parallel.hpp"
#include "vkpool/transfer_engine.hpp"
#include "vkpool/vkpool.h"

#include <chrono>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <iostream>
#include <string>
#include <thread>
#include <unistd.h>
#include <vector>

namespace {

volatile std::sig_atomic_t g_serve_stop = 0;
void handle_sig(int) { g_serve_stop = 1; }

void print_usage() {
    std::cout
        << "vkpool-cli — Linux Vulkan Multi-GPU Unified VRAM Pool\n"
        << "Usage:\n"
        << "  vkpool-cli info                     Show pooled Vulkan GPUs & combined VRAM\n"
        << "  vkpool-cli bench [size_mb]          Benchmark cross-GPU staging bandwidth (default 64 MiB)\n"
        << "  vkpool-cli bench-toks [layers]      Benchmark simulated tok/s (pipeline vs tensor-parallel All-Reduce)\n"
        << "  vkpool-cli serve [port]             Expose local Vulkan GPU pool over TCP (default 4577)\n"
        << "  vkpool-cli run -- <cmd> [args...]   Run any Vulkan app with VK_LAYER_VKPOOL_unified_vram\n"
        << "\nEnvironment Variables:\n"
        << "  VKPOOL_WATERMARK=0.90               Per-GPU fill watermark before spilling to next card\n"
        << "  VKPOOL_STAGING_MB=32                Pinned host-RAM staging ring chunk size in MiB\n"
        << "  VKPOOL_RING_DEPTH=4                 Pipelined staging ring depth (2..8)\n"
        << "  VKPOOL_DMABUF_P2P=1                 Enable dma-buf P2P fast path when supported\n"
        << "  VKPOOL_SIMULATE_MULTI_GPU=N         Simulate N GPUs on a single-GPU host for testing\n";
}

double to_gib(uint64_t bytes) {
    return static_cast<double>(bytes) / (1024.0 * 1024.0 * 1024.0);
}

int cmd_info() {
    vkpool_config_t cfg{};
    vkpool_config_default(&cfg);

    vkpool_context_t ctx = nullptr;
    vkpool_result_t res = vkpool_create(&cfg, &ctx);
    if (res != VKPOOL_OK) {
        std::cerr << "vkpool_create failed (code " << res << ")\n";
        return 1;
    }

    const uint32_t count = vkpool_get_device_count(ctx);
    vkpool_telemetry_t tel{};
    vkpool_get_telemetry(ctx, &tel);

    std::cout << "vkpool Unified VRAM Pool\n";
    std::cout << "  Pooled GPUs:   " << count << "\n";
    std::cout << "  Combined VRAM: " << to_gib(tel.total_vram_bytes) << " GiB ("
              << tel.total_vram_bytes << " bytes)\n\n";

    for (uint32_t i = 0; i < count; ++i) {
        vkpool_device_info_t info{};
        if (vkpool_get_device_info(ctx, i, &info) == VKPOOL_OK) {
            std::cout << "  [GPU " << i << "] " << info.name
                      << (info.is_simulated_slice ? " (simulated slice)" : "") << "\n"
                      << "    Vendor/Device: 0x" << std::hex << info.vendor_id
                      << ":0x" << info.device_id << std::dec << "\n"
                      << "    VRAM:          " << to_gib(info.vram_total_bytes) << " GiB\n"
                      << "    Max Alloc:     " << to_gib(info.max_allocation_bytes) << " GiB\n"
                      << "    dma-buf P2P:   " << (info.supports_dmabuf_p2p ? "yes" : "no (host-RAM staging)") << "\n"
                      << "    Timeline Sem:  " << (info.supports_timeline_semaphore ? "yes" : "no") << "\n";
        }
    }

    vkpool_destroy(ctx);
    return 0;
}

int cmd_bench(size_t size_mb) {
    vkpool_config_t cfg{};
    vkpool_config_default(&cfg);
    cfg.placement_policy = VKPOOL_PLACE_ROUND_ROBIN;

    vkpool_context_t ctx = nullptr;
    vkpool_result_t res = vkpool_create(&cfg, &ctx);
    if (res != VKPOOL_OK) {
        std::cerr << "vkpool_create failed (code " << res << ")\n";
        return 1;
    }

    const uint32_t count = vkpool_get_device_count(ctx);
    if (count < 2) {
        std::cout << "Only " << count << " GPU detected. Set VKPOOL_SIMULATE_MULTI_GPU=2 to benchmark simulated slices.\n";
        vkpool_destroy(ctx);
        return 0;
    }

    const size_t bytes = size_mb * 1024ULL * 1024ULL;
    vkpool_buffer_id_t buf0 = 0, buf1 = 0;
    if (vkpool_buffer_alloc(ctx, bytes, VKPOOL_HINT_ACTIVATION, &buf0) != VKPOOL_OK ||
        vkpool_buffer_alloc(ctx, bytes, VKPOOL_HINT_ACTIVATION, &buf1) != VKPOOL_OK) {
        std::cerr << "Failed to allocate " << size_mb << " MiB benchmark buffers\n";
        vkpool_destroy(ctx);
        return 1;
    }

    std::vector<uint8_t> pattern(bytes, 0xA5);
    vkpool_buffer_upload(ctx, buf0, pattern.data(), bytes, 0);

    const int iters = 5;
    const auto t0 = std::chrono::steady_clock::now();
    for (int i = 0; i < iters; ++i) {
        if (vkpool_buffer_copy(ctx, buf0, 0, buf1, 0, bytes) != VKPOOL_OK) {
            std::cerr << "Cross-GPU copy failed\n";
            vkpool_destroy(ctx);
            return 1;
        }
    }
    const auto t1 = std::chrono::steady_clock::now();
    const double secs = std::chrono::duration<double>(t1 - t0).count();
    const double total_gb = (static_cast<double>(bytes) * iters) / (1024.0 * 1024.0 * 1024.0);

    std::cout << "Cross-GPU Transfer Benchmark (GPU " << vkpool_buffer_home_device(ctx, buf0)
              << " -> GPU " << vkpool_buffer_home_device(ctx, buf1) << ")\n"
              << "  Payload:    " << size_mb << " MiB x " << iters << " iterations\n"
              << "  Elapsed:    " << (secs * 1000.0) << " ms\n"
              << "  Bandwidth:  " << (total_gb / secs) << " GiB/s\n";

    vkpool_buffer_free(ctx, buf0);
    vkpool_buffer_free(ctx, buf1);
    vkpool_destroy(ctx);
    return 0;
}

int cmd_run(int argc, char** argv) {
    int cmd_start = 2;
    if (cmd_start < argc && std::strcmp(argv[cmd_start], "--") == 0) {
        ++cmd_start;
    }
    if (cmd_start >= argc) {
        std::cerr << "Missing command after 'run --'\n";
        return 1;
    }

    // Locate VkLayer_vkpool.json next to vkpool-cli executable
    std::error_code ec;
    auto exe_path = std::filesystem::read_symlink("/proc/self/exe", ec);
    std::string layer_dir = ec ? "." : exe_path.parent_path().string();

    const char* existing_path = std::getenv("VK_LAYER_PATH");
    std::string new_layer_path = layer_dir;
    if (existing_path && *existing_path) {
        new_layer_path += ":";
        new_layer_path += existing_path;
    }
    setenv("VK_LAYER_PATH", new_layer_path.c_str(), 1);

    const char* existing_layers = std::getenv("VK_INSTANCE_LAYERS");
    std::string new_layers = "VK_LAYER_VKPOOL_unified_vram";
    if (existing_layers && *existing_layers) {
        new_layers += ":";
        new_layers += existing_layers;
    }
    setenv("VK_INSTANCE_LAYERS", new_layers.c_str(), 1);
    setenv("VKPOOL_ENABLE", "1", 1);

    std::vector<char*> child_argv;
    for (int i = cmd_start; i < argc; ++i) {
        child_argv.push_back(argv[i]);
    }
    child_argv.push_back(nullptr);

    execvp(child_argv[0], child_argv.data());
    std::perror("execvp");
    return 127;
}

int cmd_serve(uint16_t port) {
    vkpool_config_t cfg{};
    vkpool_config_default(&cfg);

    vkpool_context_t ctx = nullptr;
    vkpool_result_t res = vkpool_create(&cfg, &ctx);
    if (res != VKPOOL_OK) {
        std::cerr << "vkpool_create failed (code " << res << ")\n";
        return 1;
    }

    vkpool::NetPoolServer server(ctx);
    if (!server.start("0.0.0.0", port)) {
        std::cerr << "Failed to bind vkpool TCP server on port " << port << "\n";
        vkpool_destroy(ctx);
        return 1;
    }

    std::signal(SIGINT, handle_sig);
    std::signal(SIGTERM, handle_sig);
    std::cout << "vkpool-cli serving " << vkpool_get_device_count(ctx)
              << " GPU(s) on 0.0.0.0:" << server.bound_port() << " (Ctrl+C to stop)\n";

    while (!g_serve_stop) {
        std::this_thread::sleep_for(std::chrono::milliseconds(100));
    }
    server.stop();
    vkpool_destroy(ctx);
    return 0;
}

int cmd_bench_toks(uint32_t layers) {
    vkpool::DeviceManager dm;
    const uint32_t sim = std::getenv("VKPOOL_SIMULATE_MULTI_GPU")
        ? static_cast<uint32_t>(std::strtoul(std::getenv("VKPOOL_SIMULATE_MULTI_GPU"), nullptr, 10))
        : 0u;
    if (dm.initialize(VK_NULL_HANDLE, sim, true) != VK_SUCCESS || dm.device_count() < 2) {
        std::cout << "Need >= 2 GPUs (or set VKPOOL_SIMULATE_MULTI_GPU=2) for bench-toks.\n";
        return 0;
    }

    vkpool::TransferEngine xfer;
    if (xfer.initialize(&dm, 1024 * 1024, 4, true) != VK_SUCCESS) {
        std::cerr << "TransferEngine init failed\n";
        return 1;
    }
    vkpool::TensorParallelEngine tp(&dm, &xfer);

    // Typical 4096-dim hidden state (16 KiB fp32) per layer
    constexpr size_t HIDDEN_FLOATS = 4096;
    constexpr size_t HIDDEN_BYTES = HIDDEN_FLOATS * sizeof(float);
    vkpool::ShardedTensor hidden{};
    if (tp.alloc_sharded(HIDDEN_BYTES, &hidden) != VKPOOL_OK) {
        std::cerr << "alloc_sharded failed\n";
        return 1;
    }
    std::vector<float> init_vec(HIDDEN_FLOATS, 1.0f);
    tp.broadcast_to_shards(hidden, init_vec.data(), HIDDEN_BYTES);

    // Warmup
    tp.all_reduce_f32(hidden, HIDDEN_FLOATS, vkpool::AllReduceOp::Sum);

    // Measure 5 simulated tokens x `layers` All-Reduces
    constexpr int TOKENS = 5;
    const auto t0 = std::chrono::steady_clock::now();
    for (int tok = 0; tok < TOKENS; ++tok) {
        for (uint32_t l = 0; l < layers; ++l) {
            tp.all_reduce_f32(hidden, HIDDEN_FLOATS, vkpool::AllReduceOp::Sum);
        }
    }
    const auto t1 = std::chrono::steady_clock::now();
    const double ms = std::chrono::duration<double, std::milli>(t1 - t0).count();
    const double ms_per_tok = ms / TOKENS;

    std::cout << "vkpool Token-Generation All-Reduce Benchmark (" << dm.device_count() << " GPUs, "
              << layers << " layers, 16 KiB hidden state)\n"
              << "  All-Reduce Sync: " << ms_per_tok << " ms/token ("
              << (1000.0 / ms_per_tok) << " max sync-ceiling tok/s)\n"
              << "  Per-Layer Sync:  " << (ms_per_tok / layers) * 1000.0 << " us\n";

    tp.free_sharded(&hidden);
    xfer.shutdown();
    dm.shutdown();
    return 0;
}

} // namespace

int main(int argc, char** argv) {
    if (argc < 2) {
        print_usage();
        return 0;
    }
    std::string sub = argv[1];
    if (sub == "info") return cmd_info();
    if (sub == "bench") {
        size_t mb = (argc >= 3) ? static_cast<size_t>(std::strtoull(argv[2], nullptr, 10)) : 64;
        if (mb == 0) mb = 64;
        return cmd_bench(mb);
    }
    if (sub == "bench-toks") {
        uint32_t layers = (argc >= 3) ? static_cast<uint32_t>(std::strtoul(argv[2], nullptr, 10)) : 32;
        if (layers == 0) layers = 32;
        return cmd_bench_toks(layers);
    }
    if (sub == "serve") {
        uint16_t port = (argc >= 3) ? static_cast<uint16_t>(std::strtoul(argv[2], nullptr, 10)) : 4577;
        if (port == 0) port = 4577;
        return cmd_serve(port);
    }
    if (sub == "run") return cmd_run(argc, argv);

    print_usage();
    return 1;
}
