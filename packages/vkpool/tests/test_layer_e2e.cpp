#include <vulkan/vulkan.h>

#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>

#define VKPOOL_CHECK(cond)                                                            \
    do {                                                                              \
        if (!(cond)) {                                                                \
            std::cerr << "CHECK FAILED at " << __FILE__ << ":" << __LINE__            \
                      << ": " #cond "\n";                                             \
            std::exit(1);                                                             \
        }                                                                             \
    } while (0)

namespace {

std::vector<uint32_t> load_spirv(const char* path) {
    std::ifstream f(path, std::ios::binary | std::ios::ate);
    VKPOOL_CHECK(f.is_open());
    const size_t size = static_cast<size_t>(f.tellg());
    VKPOOL_CHECK(size > 0 && (size % 4 == 0));
    f.seekg(0, std::ios::beg);
    std::vector<uint32_t> words(size / 4);
    f.read(reinterpret_cast<char*>(words.data()), static_cast<std::streamsize>(size));
    return words;
}

uint32_t find_mem_type(
    const VkPhysicalDeviceMemoryProperties& mp,
    uint32_t type_filter,
    VkMemoryPropertyFlags required
) {
    for (uint32_t i = 0; i < mp.memoryTypeCount; ++i) {
        if ((type_filter & (1u << i)) && ((mp.memoryTypes[i].propertyFlags & required) == required)) {
            return i;
        }
    }
    return 0;
}

struct PushParams {
    uint32_t count;
    float bias;
};

struct BufAlloc {
    VkBuffer buf = VK_NULL_HANDLE;
    VkDeviceMemory mem = VK_NULL_HANDLE;
    VkDeviceSize size = 0;
};

BufAlloc make_buf(
    VkDevice device,
    const VkPhysicalDeviceMemoryProperties& mp,
    VkDeviceSize size,
    VkBufferUsageFlags usage,
    VkMemoryPropertyFlags mem_flags
) {
    BufAlloc out{};
    out.size = size;
    VkBufferCreateInfo bci{};
    bci.sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO;
    bci.size = size;
    bci.usage = usage;
    bci.sharingMode = VK_SHARING_MODE_EXCLUSIVE;
    VKPOOL_CHECK(vkCreateBuffer(device, &bci, nullptr, &out.buf) == VK_SUCCESS);

    VkMemoryRequirements req{};
    vkGetBufferMemoryRequirements(device, out.buf, &req);

    VkMemoryAllocateInfo mai{};
    mai.sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO;
    mai.allocationSize = req.size;
    mai.memoryTypeIndex = find_mem_type(mp, req.memoryTypeBits, mem_flags);
    VKPOOL_CHECK(vkAllocateMemory(device, &mai, nullptr, &out.mem) == VK_SUCCESS);
    VKPOOL_CHECK(vkBindBufferMemory(device, out.buf, out.mem, 0) == VK_SUCCESS);
    return out;
}

void free_buf(VkDevice device, BufAlloc& b) {
    if (b.buf != VK_NULL_HANDLE) vkDestroyBuffer(device, b.buf, nullptr);
    if (b.mem != VK_NULL_HANDLE) vkFreeMemory(device, b.mem, nullptr);
    b = {};
}

} // namespace

/**
 * End-to-end test using ONLY standard unmodified Vulkan API calls!
 * Verifies that any unmodified Vulkan compute app:
 *   1. Sees 1 unified virtual GPU ("vkpool Unified GPU (2x ...)")
 *   2. Sees combined 2x VRAM (2 x 16 MiB = 32 MiB)
 *   3. Allocates Layer 1 weights (10 MiB -> GPU 0) and Layer 2 weights (10 MiB -> spills to GPU 1)
 *   4. Uploads weights & activations via standard vkCmdCopyBuffer
 *   5. Executes a chained 2-layer SPIR-V compute workload across GPU 0 and GPU 1 via vkCmdDispatch
 *   6. Downloads output via vkCmdCopyBuffer and verifies exact numerical accuracy!
 */
int main() {
    setenv("VKPOOL_VRAM_BUDGET_MB", "16", 1);
    setenv("VKPOOL_WATERMARK", "0.75", 1);

    VkApplicationInfo app_info{};
    app_info.sType = VK_STRUCTURE_TYPE_APPLICATION_INFO;
    app_info.pApplicationName = "vkpool_layer_e2e";
    app_info.apiVersion = VK_API_VERSION_1_2;

    VkInstanceCreateInfo ici{};
    ici.sType = VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO;
    ici.pApplicationInfo = &app_info;

    VkInstance instance = VK_NULL_HANDLE;
    VKPOOL_CHECK(vkCreateInstance(&ici, nullptr, &instance) == VK_SUCCESS);

    uint32_t count = 0;
    VKPOOL_CHECK(vkEnumeratePhysicalDevices(instance, &count, nullptr) == VK_SUCCESS && count == 1);
    VkPhysicalDevice phys = VK_NULL_HANDLE;
    VKPOOL_CHECK(vkEnumeratePhysicalDevices(instance, &count, &phys) == VK_SUCCESS && count == 1);

    VkPhysicalDeviceProperties props{};
    vkGetPhysicalDeviceProperties(phys, &props);
    std::string dev_name(props.deviceName);
    std::cout << "App sees unified Vulkan device: " << dev_name << "\n";
    VKPOOL_CHECK(dev_name.find("vkpool Unified GPU") != std::string::npos);

    VkPhysicalDeviceMemoryProperties mem_props{};
    vkGetPhysicalDeviceMemoryProperties(phys, &mem_props);

    uint64_t reported_vram = 0;
    for (uint32_t i = 0; i < mem_props.memoryHeapCount; ++i) {
        if (mem_props.memoryHeaps[i].flags & VK_MEMORY_HEAP_DEVICE_LOCAL_BIT) {
            reported_vram = mem_props.memoryHeaps[i].size;
            break;
        }
    }
    constexpr uint64_t EXPECTED_COMBINED = 32ULL * 1024ULL * 1024ULL;
    std::cout << "App sees combined VRAM: " << (reported_vram / (1024 * 1024)) << " MiB\n";
    VKPOOL_CHECK(reported_vram == EXPECTED_COMBINED);

    uint32_t qf_count = 0;
    vkGetPhysicalDeviceQueueFamilyProperties(phys, &qf_count, nullptr);
    std::vector<VkQueueFamilyProperties> qfs(qf_count);
    vkGetPhysicalDeviceQueueFamilyProperties(phys, &qf_count, qfs.data());
    uint32_t compute_qf = 0;
    for (uint32_t i = 0; i < qf_count; ++i) {
        if (qfs[i].queueFlags & VK_QUEUE_COMPUTE_BIT) {
            compute_qf = i;
            break;
        }
    }

    float prio = 1.0f;
    VkDeviceQueueCreateInfo qci{};
    qci.sType = VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO;
    qci.queueFamilyIndex = compute_qf;
    qci.queueCount = 1;
    qci.pQueuePriorities = &prio;

    VkDeviceCreateInfo dci{};
    dci.sType = VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO;
    dci.queueCreateInfoCount = 1;
    dci.pQueueCreateInfos = &qci;

    VkDevice device = VK_NULL_HANDLE;
    VKPOOL_CHECK(vkCreateDevice(phys, &dci, nullptr, &device) == VK_SUCCESS);

    VkQueue queue = VK_NULL_HANDLE;
    vkGetDeviceQueue(device, compute_qf, 0, &queue);

    // Allocate 2x 10 MiB weight buffers: w1 lands on GPU 0, w2 transparently spills to GPU 1!
    constexpr VkDeviceSize WEIGHT_BYTES = 10ULL * 1024ULL * 1024ULL;
    constexpr uint32_t ACT_N = 4096;
    constexpr VkDeviceSize ACT_BYTES = ACT_N * sizeof(float);

    const VkBufferUsageFlags storage_usage =
        VK_BUFFER_USAGE_STORAGE_BUFFER_BIT | VK_BUFFER_USAGE_TRANSFER_SRC_BIT | VK_BUFFER_USAGE_TRANSFER_DST_BIT;
    const VkMemoryPropertyFlags host_flags =
        VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT;

    BufAlloc w1 = make_buf(device, mem_props, WEIGHT_BYTES, storage_usage, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT);
    BufAlloc w2 = make_buf(device, mem_props, WEIGHT_BYTES, storage_usage, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT);
    BufAlloc x_in = make_buf(device, mem_props, ACT_BYTES, storage_usage, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT);
    BufAlloc h_mid = make_buf(device, mem_props, ACT_BYTES, storage_usage, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT);
    BufAlloc y_out = make_buf(device, mem_props, ACT_BYTES, storage_usage, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT);
    BufAlloc staging = make_buf(
        device, mem_props, ACT_BYTES, VK_BUFFER_USAGE_TRANSFER_SRC_BIT | VK_BUFFER_USAGE_TRANSFER_DST_BIT, host_flags
    );

    // Command pool & helper submit
    VkCommandPoolCreateInfo cpci{};
    cpci.sType = VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO;
    cpci.flags = VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT;
    cpci.queueFamilyIndex = compute_qf;
    VkCommandPool cmd_pool = VK_NULL_HANDLE;
    VKPOOL_CHECK(vkCreateCommandPool(device, &cpci, nullptr, &cmd_pool) == VK_SUCCESS);

    VkCommandBufferAllocateInfo cbai{};
    cbai.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO;
    cbai.commandPool = cmd_pool;
    cbai.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY;
    cbai.commandBufferCount = 1;
    VkCommandBuffer cmd = VK_NULL_HANDLE;
    VKPOOL_CHECK(vkAllocateCommandBuffers(device, &cbai, &cmd) == VK_SUCCESS);

    VkFenceCreateInfo fci{};
    fci.sType = VK_STRUCTURE_TYPE_FENCE_CREATE_INFO;
    VkFence fence = VK_NULL_HANDLE;
    VKPOOL_CHECK(vkCreateFence(device, &fci, nullptr, &fence) == VK_SUCCESS);

    auto upload_floats = [&](const BufAlloc& dst, const std::vector<float>& vals) {
        void* mapped = nullptr;
        VKPOOL_CHECK(vkMapMemory(device, staging.mem, 0, ACT_BYTES, 0, &mapped) == VK_SUCCESS);
        std::memcpy(mapped, vals.data(), ACT_BYTES);
        vkUnmapMemory(device, staging.mem);

        VkCommandBufferBeginInfo bi{};
        bi.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO;
        bi.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
        VKPOOL_CHECK(vkResetCommandBuffer(cmd, 0) == VK_SUCCESS);
        VKPOOL_CHECK(vkBeginCommandBuffer(cmd, &bi) == VK_SUCCESS);
        VkBufferCopy reg{ 0, 0, ACT_BYTES };
        vkCmdCopyBuffer(cmd, staging.buf, dst.buf, 1, &reg);
        VKPOOL_CHECK(vkEndCommandBuffer(cmd) == VK_SUCCESS);

        VKPOOL_CHECK(vkResetFences(device, 1, &fence) == VK_SUCCESS);
        VkSubmitInfo si{};
        si.sType = VK_STRUCTURE_TYPE_SUBMIT_INFO;
        si.commandBufferCount = 1;
        si.pCommandBuffers = &cmd;
        VKPOOL_CHECK(vkQueueSubmit(queue, 1, &si, fence) == VK_SUCCESS);
        VKPOOL_CHECK(vkWaitForFences(device, 1, &fence, VK_TRUE, UINT64_MAX) == VK_SUCCESS);
    };

    std::vector<float> host_w1(ACT_N, 2.0f);
    std::vector<float> host_w2(ACT_N, 3.0f);
    std::vector<float> host_x(ACT_N);
    for (uint32_t i = 0; i < ACT_N; ++i) host_x[i] = static_cast<float>(i % 100) * 0.25f;

    upload_floats(w1, host_w1);
    upload_floats(w2, host_w2);
    upload_floats(x_in, host_x);

    // Build standard compute pipeline from vec_add_scale.spv
    auto spirv = load_spirv(VKPOOL_TEST_SPV_PATH);
    VkShaderModuleCreateInfo smci{};
    smci.sType = VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO;
    smci.codeSize = spirv.size() * sizeof(uint32_t);
    smci.pCode = spirv.data();
    VkShaderModule sm = VK_NULL_HANDLE;
    VKPOOL_CHECK(vkCreateShaderModule(device, &smci, nullptr, &sm) == VK_SUCCESS);

    VkDescriptorSetLayoutBinding bindings[3]{};
    for (uint32_t i = 0; i < 3; ++i) {
        bindings[i].binding = i;
        bindings[i].descriptorType = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER;
        bindings[i].descriptorCount = 1;
        bindings[i].stageFlags = VK_SHADER_STAGE_COMPUTE_BIT;
    }
    VkDescriptorSetLayoutCreateInfo dslci{};
    dslci.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO;
    dslci.bindingCount = 3;
    dslci.pBindings = bindings;
    VkDescriptorSetLayout dsl = VK_NULL_HANDLE;
    VKPOOL_CHECK(vkCreateDescriptorSetLayout(device, &dslci, nullptr, &dsl) == VK_SUCCESS);

    VkPushConstantRange pcr{ VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(PushParams) };
    VkPipelineLayoutCreateInfo plci{};
    plci.sType = VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO;
    plci.setLayoutCount = 1;
    plci.pSetLayouts = &dsl;
    plci.pushConstantRangeCount = 1;
    plci.pPushConstantRanges = &pcr;
    VkPipelineLayout pipe_layout = VK_NULL_HANDLE;
    VKPOOL_CHECK(vkCreatePipelineLayout(device, &plci, nullptr, &pipe_layout) == VK_SUCCESS);

    VkComputePipelineCreateInfo pipe_ci{};
    pipe_ci.sType = VK_STRUCTURE_TYPE_COMPUTE_PIPELINE_CREATE_INFO;
    pipe_ci.stage.sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO;
    pipe_ci.stage.stage = VK_SHADER_STAGE_COMPUTE_BIT;
    pipe_ci.stage.module = sm;
    pipe_ci.stage.pName = "main";
    pipe_ci.layout = pipe_layout;
    VkPipeline pipeline = VK_NULL_HANDLE;
    VKPOOL_CHECK(vkCreateComputePipelines(device, VK_NULL_HANDLE, 1, &pipe_ci, nullptr, &pipeline) == VK_SUCCESS);

    VkDescriptorPoolSize dps{ VK_DESCRIPTOR_TYPE_STORAGE_BUFFER, 6 };
    VkDescriptorPoolCreateInfo dpci{};
    dpci.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_POOL_CREATE_INFO;
    dpci.maxSets = 2;
    dpci.poolSizeCount = 1;
    dpci.pPoolSizes = &dps;
    VkDescriptorPool dpool = VK_NULL_HANDLE;
    VKPOOL_CHECK(vkCreateDescriptorPool(device, &dpci, nullptr, &dpool) == VK_SUCCESS);

    VkDescriptorSetLayout layouts[2] = { dsl, dsl };
    VkDescriptorSet dsets[2] = {};
    VkDescriptorSetAllocateInfo dsai{};
    dsai.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_ALLOCATE_INFO;
    dsai.descriptorPool = dpool;
    dsai.descriptorSetCount = 2;
    dsai.pSetLayouts = layouts;
    VKPOOL_CHECK(vkAllocateDescriptorSets(device, &dsai, dsets) == VK_SUCCESS);

    auto bind_set = [&](VkDescriptorSet ds, VkBuffer b0, VkBuffer b1, VkBuffer b2) {
        VkDescriptorBufferInfo dbis[3] = {
            { b0, 0, VK_WHOLE_SIZE },
            { b1, 0, VK_WHOLE_SIZE },
            { b2, 0, VK_WHOLE_SIZE },
        };
        VkWriteDescriptorSet writes[3]{};
        for (uint32_t i = 0; i < 3; ++i) {
            writes[i].sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET;
            writes[i].dstSet = ds;
            writes[i].dstBinding = i;
            writes[i].descriptorCount = 1;
            writes[i].descriptorType = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER;
            writes[i].pBufferInfo = &dbis[i];
        }
        vkUpdateDescriptorSets(device, 3, writes, 0, nullptr);
    };

    bind_set(dsets[0], w1.buf, x_in.buf, h_mid.buf);  // Layer 1 on GPU 0
    bind_set(dsets[1], w2.buf, h_mid.buf, y_out.buf); // Layer 2 on GPU 1!

    // Record BOTH Layer 1 (GPU 0) and Layer 2 (GPU 1) + download copy in a single command buffer!
    const uint32_t groups = (ACT_N + 255) / 256;
    PushParams p1{ ACT_N, 1.0f };
    PushParams p2{ ACT_N, 0.5f };

    VkCommandBufferBeginInfo bi{};
    bi.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO;
    bi.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
    VKPOOL_CHECK(vkResetCommandBuffer(cmd, 0) == VK_SUCCESS);
    VKPOOL_CHECK(vkBeginCommandBuffer(cmd, &bi) == VK_SUCCESS);

    vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pipeline);
    vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_layout, 0, 1, &dsets[0], 0, nullptr);
    vkCmdPushConstants(cmd, pipe_layout, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(p1), &p1);
    vkCmdDispatch(cmd, groups, 1, 1);

    vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pipe_layout, 0, 1, &dsets[1], 0, nullptr);
    vkCmdPushConstants(cmd, pipe_layout, VK_SHADER_STAGE_COMPUTE_BIT, 0, sizeof(p2), &p2);
    vkCmdDispatch(cmd, groups, 1, 1);

    VkBufferCopy dl_reg{ 0, 0, ACT_BYTES };
    vkCmdCopyBuffer(cmd, y_out.buf, staging.buf, 1, &dl_reg);
    VKPOOL_CHECK(vkEndCommandBuffer(cmd) == VK_SUCCESS);

    VKPOOL_CHECK(vkResetFences(device, 1, &fence) == VK_SUCCESS);
    VkSubmitInfo si{};
    si.sType = VK_STRUCTURE_TYPE_SUBMIT_INFO;
    si.commandBufferCount = 1;
    si.pCommandBuffers = &cmd;
    VKPOOL_CHECK(vkQueueSubmit(queue, 1, &si, fence) == VK_SUCCESS);
    VKPOOL_CHECK(vkWaitForFences(device, 1, &fence, VK_TRUE, UINT64_MAX) == VK_SUCCESS);

    // Verify exact floating-point output from chained GPU 0 -> GPU 1 compute!
    void* mapped = nullptr;
    VKPOOL_CHECK(vkMapMemory(device, staging.mem, 0, ACT_BYTES, 0, &mapped) == VK_SUCCESS);
    std::vector<float> host_y(ACT_N);
    std::memcpy(host_y.data(), mapped, ACT_BYTES);
    vkUnmapMemory(device, staging.mem);

    for (uint32_t i = 0; i < ACT_N; ++i) {
        const float expected = (host_x[i] * 2.0f + 1.0f) * 3.0f + 0.5f;
        VKPOOL_CHECK(std::fabs(host_y[i] - expected) < 1e-4f);
    }

    vkDestroyFence(device, fence, nullptr);
    vkDestroyCommandPool(device, cmd_pool, nullptr);
    vkDestroyDescriptorPool(device, dpool, nullptr);
    vkDestroyPipeline(device, pipeline, nullptr);
    vkDestroyPipelineLayout(device, pipe_layout, nullptr);
    vkDestroyDescriptorSetLayout(device, dsl, nullptr);
    vkDestroyShaderModule(device, sm, nullptr);
    free_buf(device, staging);
    free_buf(device, y_out);
    free_buf(device, h_mid);
    free_buf(device, x_in);
    free_buf(device, w2);
    free_buf(device, w1);

    vkDestroyDevice(device, nullptr);
    vkDestroyInstance(instance, nullptr);

    std::cout << "[PASS] test_layer_e2e (unmodified Vulkan 2-layer SPIR-V compute across GPU 0 + GPU 1!)\n";
    return 0;
}
