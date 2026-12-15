#!/usr/bin/env python3
"""
ComfyUI MCP Server

Exposes Stable Diffusion / ComfyUI generation as MCP tools over stdio.
Agents can queue prompts, retrieve images, and check server status.

ComfyUI must be running at http://127.0.0.1:8188 (python3 main.py in /home/anon/ComfyUI).
"""

import json
import sys
import os
import base64
import subprocess
import time
import urllib.request
import urllib.error

COMFY_URL = "http://127.0.0.1:8188"
COMFY_DIR = "/home/anon/ComfyUI"
CHECKPOINTS_DIR = "/home/anon/ComfyUI/models/checkpoints"

# Track a ComfyUI process started by this MCP server (so we can start it on demand)
_comfyui_proc = None


def http_post(path, payload):
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        f"{COMFY_URL}{path}",
        data=data,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=300) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.URLError as e:
        return {"error": f"ComfyUI not reachable at {COMFY_URL}: {e}"}
    except Exception as e:
        return {"error": str(e)}


def http_get(path):
    try:
        with urllib.request.urlopen(f"{COMFY_URL}{path}", timeout=300) as resp:
            body = resp.read()
            ctype = resp.headers.get("Content-Type", "")
            if "image" in ctype:
                return {"image": base64.b64encode(body).decode("utf-8"), "content_type": ctype}
            return json.loads(body.decode("utf-8"))
    except urllib.error.HTTPError as e:
        return {"error": f"HTTP {e.code}: {e.read().decode('utf-8', errors='replace')}"}
    except urllib.error.URLError as e:
        return {"error": f"ComfyUI not reachable at {COMFY_URL}: {e}"}
    except Exception as e:
        return {"error": str(e)}


def _comfyui_reachable():
    """Return True if ComfyUI is answering on its HTTP port."""
    try:
        with urllib.request.urlopen(f"{COMFY_URL}/system_stats", timeout=5) as _:
            return True
    except Exception:
        return False


def _require_comfyui():
    """Return an error dict if ComfyUI is not running, else None."""
    if not _comfyui_reachable():
        return {
            "error": (
                "ComfyUI is not running at http://127.0.0.1:8188. "
                "Call comfyui_start first, or start it manually:\n"
                "  cd /home/anon/ComfyUI && python3 main.py"
            )
        }
    return None


def tool_list_checkpoints(args):
    if not os.path.isdir(CHECKPOINTS_DIR):
        return {"checkpoints": [], "error": f"Checkpoints dir not found: {CHECKPOINTS_DIR}"}
    files = []
    for f in os.listdir(CHECKPOINTS_DIR):
        if f.endswith((".safetensors", ".ckpt", ".pt")):
            fpath = os.path.join(CHECKPOINTS_DIR, f)
            files.append({
                "filename": f,
                "size_mb": round(os.path.getsize(fpath) / (1024 * 1024), 2),
            })
    files.sort(key=lambda x: x["filename"])
    return {"checkpoints": files}


def tool_status(args):
    result = http_get("/system_stats")
    if "error" in result:
        return {"running": False, "error": result["error"]}
    devices = result.get("devices", [])
    dev = devices[0] if devices else {}
    return {
        "running": True,
        "vram_total_mb": round(dev.get("vram_total", 0) / (1024 * 1024), 1),
        "vram_free_mb": round(dev.get("vram_free", 0) / (1024 * 1024), 1),
        "pytorch": result.get("pytorch_version", "unknown"),
        "device": dev.get("name", "unknown"),
        "python": result.get("python_version", "unknown"),
        "comfyui": result.get("system", {}).get("comfyui_version", "unknown"),
    }


def tool_queue_prompt(args):
    err = _require_comfyui()
    if err:
        return err
    workflow = args.get("workflow")
    if workflow is None:
        return {"error": "Missing required parameter: workflow (ComfyUI prompt JSON)"}
    client_id = args.get("client_id", "mcp-agent")
    payload = {"prompt": workflow, "client_id": client_id}
    result = http_post("/prompt", payload)
    return result


def tool_get_image(args):
    err = _require_comfyui()
    if err:
        return err
    filename = args.get("filename")
    if not filename:
        return {"error": "Missing required parameter: filename"}
    # Try the ComfyUI view endpoint first
    result = http_get(f"/view?filename={filename}&type=output")
    if "error" in result:
        # Fallback: check if file exists locally in output dir
        out_path = os.path.join(COMFY_DIR, "output", filename)
        if os.path.isfile(out_path):
            with open(out_path, "rb") as f:
                body = f.read()
            return {"image": base64.b64encode(body).decode("utf-8"), "content_type": "image/png"}
        return result
    return result


def tool_get_history(args):
    err = _require_comfyui()
    if err:
        return err
    prompt_id = args.get("prompt_id")
    if not prompt_id:
        return {"error": "Missing required parameter: prompt_id"}
    return http_get(f"/history/{prompt_id}")


def tool_comfyui_start(args):
    """Start ComfyUI as a background subprocess if it is not already running."""
    global _comfyui_proc
    if _comfyui_reachable():
        return {"started": False, "message": "ComfyUI is already running at " + COMFY_URL}
    if _comfyui_proc is not None and _comfyui_proc.poll() is None:
        return {"started": False, "message": "ComfyUI process is starting, please wait"}
    try:
        _comfyui_proc = subprocess.Popen(
            [sys.executable, "main.py"],
            cwd=COMFY_DIR,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        # Wait up to 60 seconds for ComfyUI to become reachable
        for _ in range(60):
            time.sleep(1)
            if _comfyui_reachable():
                return {
                    "started": True,
                    "message": f"ComfyUI started at {COMFY_URL} (PID {_comfyui_proc.pid})",
                }
        return {
            "started": False,
            "message": "ComfyUI process started but did not become reachable in 60s. Check logs at /home/anon/ComfyUI/comfyui.log",
        }
    except Exception as e:
        return {"error": f"Failed to start ComfyUI: {e}"}


TOOLS = {
    "comfyui_status": {
        "description": "Check if ComfyUI server is running and get system stats (VRAM, device, PyTorch version).",
        "inputSchema": {"type": "object", "properties": {}},
        "handler": tool_status,
    },
    "comfyui_start": {
        "description": "Start ComfyUI (python3 main.py in /home/anon/ComfyUI) as a background subprocess if it is not already running. Waits up to 60s for it to become reachable.",
        "inputSchema": {"type": "object", "properties": {}},
        "handler": tool_comfyui_start,
    },
    "comfyui_list_checkpoints": {
        "description": "List available Stable Diffusion checkpoints in the ComfyUI models/checkpoints folder.",
        "inputSchema": {"type": "object", "properties": {}},
        "handler": tool_list_checkpoints,
    },
    "comfyui_queue_prompt": {
        "description": "Queue a ComfyUI workflow/prompt for generation. Returns a prompt_id.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "workflow": {
                    "type": "object",
                    "description": "ComfyUI prompt workflow JSON (nodes, inputs, connections).",
                },
                "client_id": {
                    "type": "string",
                    "description": "Optional client ID for tracking.",
                    "default": "mcp-agent",
                },
            },
            "required": ["workflow"],
        },
        "handler": tool_queue_prompt,
    },
    "comfyui_get_image": {
        "description": "Retrieve a generated image by filename. Returns base64-encoded image data.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "filename": {"type": "string", "description": "Image filename (e.g., from Save Image node output)."},
            },
            "required": ["filename"],
        },
        "handler": tool_get_image,
    },
    "comfyui_get_history": {
        "description": "Get generation history/results for a prompt_id, including output image filenames.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "prompt_id": {"type": "string", "description": "The prompt_id returned from comfyui_queue_prompt."},
            },
            "required": ["prompt_id"],
        },
        "handler": tool_get_history,
    },
}


# ── MCP stdio transport ──

def send(msg):
    sys.stdout.write(json.dumps(msg) + "\n")
    sys.stdout.flush()


def handle_initialize(params):
    return {
        "protocolVersion": "2024-11-05",
        "capabilities": {
            "tools": {"listChanged": False},
        },
        "serverInfo": {
            "name": "comfyui-mcp",
            "version": "1.0.0",
        },
    }


def handle_tools_list(params):
    return {
        "tools": [
            {
                "name": name,
                "description": spec["description"],
                "inputSchema": spec["inputSchema"],
            }
            for name, spec in TOOLS.items()
        ],
    }


def handle_tools_call(params):
    name = params.get("name")
    arguments = params.get("arguments", {}) or {}
    spec = TOOLS.get(name)
    if spec is None:
        return {"error": f"Unknown tool: {name}"}
    try:
        result = spec["handler"](arguments)
        return {"content": [{"type": "text", "text": json.dumps(result, indent=2)}]}
    except Exception as e:
        return {"error": f"Tool {name} failed: {e}"}


def main():
    while True:
        line = sys.stdin.readline()
        if not line:
            break
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            continue

        method = msg.get("method")
        params = msg.get("params", {}) or {}
        msg_id = msg.get("id")

        if method == "initialize":
            send({"jsonrpc": "2.0", "id": msg_id, "result": handle_initialize(params)})
        elif method == "initialized":
            # Notification, no response needed
            continue
        elif method == "tools/list":
            send({"jsonrpc": "2.0", "id": msg_id, "result": handle_tools_list(params)})
        elif method == "tools/call":
            result = handle_tools_call(params)
            if "error" in result:
                send({"jsonrpc": "2.0", "id": msg_id, "error": {"code": -32603, "message": result["error"]}})
            else:
                send({"jsonrpc": "2.0", "id": msg_id, "result": result})
        else:
            send({"jsonrpc": "2.0", "id": msg_id, "error": {"code": -32601, "message": f"Method not found: {method}"}})


if __name__ == "__main__":
    main()
