# ComfyUI MCP Server

An MCP (Model Context Protocol) server that lets AI agents control your local
Stable Diffusion / ComfyUI setup on Fedora 45 with AMD ROCm.

## Location

```
/home/anon/.opencode_mcps/comfyui_mcp/
├── server.py      # MCP stdio server
├── README.md      # this file
├── example_workflow.json  # sample SDXL text-to-image workflow
└── client.py      # example MCP client for testing
```

## Prerequisites

ComfyUI must be running in a separate terminal:

```bash
cd /home/anon/ComfyUI
python3 main.py
```

Server: `http://127.0.0.1:8188`

## Exposed Tools

| Tool | Description |
|------|-------------|
| `comfyui_status` | Check if ComfyUI is running; returns VRAM, device, PyTorch version |
| `comfyui_start` | Start ComfyUI (`python3 main.py`) as a background subprocess if not already running; waits up to 60s |
| `comfyui_list_checkpoints` | List `.safetensors` / `.ckpt` models in `models/checkpoints/` |
| `comfyui_queue_prompt` | Queue a ComfyUI workflow JSON for generation; returns `prompt_id` |
| `comfyui_get_image` | Retrieve a generated image by filename (base64-encoded) |
| `comfyui_get_history` | Get generation history/results for a `prompt_id` |

### Auto-start behavior

`comfyui_queue_prompt`, `comfyui_get_image`, and `comfyui_get_history` all check whether ComfyUI is reachable first. If it's not running, they return an error telling you to call `comfyui_start` (or start ComfyUI manually with `cd /home/anon/ComfyUI && python3 main.py`).

## Example: Generate an image via MCP client

```python
# See client.py for a runnable example
```

### Sample workflow (`example_workflow.json`)

A minimal, valid SDXL text-to-image workflow for ComfyUI 0.47.0. This exact
shape has been verified against the running server:

```json
{
  "3":  { "class_type": "CheckpointLoaderSimple", "inputs": { "ckpt_name": "sdxl_base_1.0.safetensors" } },
  "4":  { "class_type": "EmptyLatentImage", "inputs": { "width": 1024, "height": 1024, "batch_size": 1 } },
  "6":  { "class_type": "CLIPTextEncode", "inputs": { "clip": ["3", 1], "text": "photorealistic portrait, soft natural lighting, ..." } },
  "8":  { "class_type": "CLIPTextEncode", "inputs": { "clip": ["3", 1], "text": "blurry, low resolution, deformed, ..." } },
  "7":  {
    "class_type": "KSampler",
    "inputs": {
      "model": ["3", 0], "positive": ["6", 0], "negative": ["8", 0],
      "latent_image": ["4", 0],
      "steps": 30, "cfg": 7, "seed": 42,
      "sampler_name": "euler", "scheduler": "normal", "denoise": 1.0
    }
  },
  "9":  { "class_type": "VAEDecode", "inputs": { "samples": ["7", 0], "vae": ["3", 2] } },
  "10": { "class_type": "SaveImage", "inputs": { "images": ["9", 0], "filename_prefix": "mcp_example" } }
}
```

See `example_workflow.json` for the full file with complete prompts.

Queue it:

```
tools/call → comfyui_queue_prompt → { "workflow": <workflow JSON> }
```

Then poll history:

```
tools/call → comfyui_get_history → { "prompt_id": "<returned id>" }
```

Then fetch the image:

```
tools/call → comfyui_get_image → { "filename": "<from history output>" }
```

## Testing with the included client

```bash
cd /home/anon/.opencode_mcps/comfyui_mcp
python3 client.py
```

The client will check status, list checkpoints, queue the example workflow, and wait for the result.

## Connecting from OpenCode / other agents

Add this to your MCP client configuration (e.g., OpenCode MCP settings):

```json
{
  "mcpServers": {
    "comfyui": {
      "command": "python3",
      "args": ["/home/anon/.opencode_mcps/comfyui_mcp/server.py"]
    }
  }
}
```

Agents can then call `comfyui_queue_prompt`, `comfyui_get_image`, etc. directly.

## Notes & Environment Constraints

### Runtime

- ComfyUI must already be running (`python3 main.py`) before the MCP server can reach it, or call `comfyui_start` first.
- The SDXL model must be downloaded at `ComfyUI/models/checkpoints/sdxl_base_1.0.safetensors`.
- Images are saved to `ComfyUI/output/` by ComfyUI's Save Image node.
- SDXL 1024×1024 generation on this GPU (AMD Radeon Pro WX 9100) takes roughly 1.5–4 minutes depending on step count. "No output yet" after a few minutes is normal, not a hang.

### PyTorch / ROCm (critical)

- **Never reinstall torch from PyPI on this machine.** A PyPI install shadows the
  system ROCm build with a CUDA-only wheel (`torch 2.15.0+cu132`), and the AMD GPU
  disappears (0 devices). If that happens, remove the user-level copy:
  `pip3 uninstall -y torch`
- The working combination is **system torch 2.12.0 (ROCm) + torchvision 0.27.1
  from the Fedora RPM**. PyPI torchvision 0.29.2 is incompatible with system
  torch 2.12.0.
- `torchvision/extension.py` is patched so the missing
  `torchvision::_cuda_version` op no longer crashes import under ROCm.
- `gfx900` (WX 9100) is not in comfy_kitchen's validated HIP manifest. The
  warning is harmless; the eager backend is used.

### Workflow JSON gotchas (ComfyUI 0.47.0)

These cause HTTP 400 `prompt_outputs_failed_validation` / `missing_node_type`:

- Use `CheckpointLoaderSimple`, not `LoadCheckpoint` (the latter does not exist here).
- `CLIPTextEncode` requires a `clip` input wired from the checkpoint: `"clip": ["3", 1]`.
- `KSampler` requires `sampler_name`, `scheduler`, and `denoise` in addition to
  `model`, `positive`, `negative`, `latent_image`, `steps`, `cfg`, `seed`.
- `seed` must be ≥ 0 (`-1` fails validation; randomize client-side).
- `SaveImage` requires `filename_prefix`.

### Checking whether generation is running or hung

```bash
ps aux | grep "python3 main.py" | grep -v grep   # process alive?
ss -tlnp | grep 8188                             # server listening?
tail -f /home/anon/ComfyUI/comfyui.log           # progress bars / errors
ls -lht /home/anon/ComfyUI/output/ | head -5     # new images?
```

The log shows a sampling progress bar during generation, `Prompt executed in X.XX seconds` when done, and `MIOpen(HIP): Warning` lines that are harmless AMD ROCm noise.
