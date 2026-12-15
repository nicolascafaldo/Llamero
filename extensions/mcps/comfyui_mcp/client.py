#!/usr/bin/env python3
"""
Example MCP client for the ComfyUI MCP server.

Demonstrates how an agent would use the server over stdio JSON-RPC.
"""

import json
import subprocess
import sys
import time


class ComfyMCPClient:
    def __init__(self, server_cmd):
        self.proc = subprocess.Popen(
            server_cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            bufsize=1,
        )
        self._id = 0
        self._initialize()

    def _next_id(self):
        self._id += 1
        return self._id

    def _send(self, method, params=None):
        self._next_id()
        msg = {
            "jsonrpc": "2.0",
            "id": self._id,
            "method": method,
            "params": params or {},
        }
        self.proc.stdin.write(json.dumps(msg) + "\n")
        self.proc.stdin.flush()
        line = self.proc.stdout.readline()
        resp = json.loads(line)
        if "error" in resp:
            raise RuntimeError(f"MCP error: {resp['error']}")
        return resp.get("result")

    def _initialize(self):
        self._send("initialize", {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": {"name": "example-client", "version": "1.0.0"},
        })
        # initialized notification (no response)
        self.proc.stdin.write(json.dumps({"jsonrpc": "2.0", "method": "initialized"}) + "\n")
        self.proc.stdin.flush()

    def list_tools(self):
        return self._send("tools/list")["tools"]

    def call_tool(self, name, arguments):
        return self._send("tools/call", {"name": name, "arguments": arguments})


def main():
    client = ComfyMCPClient(["python3", "/home/anon/.opencode_mcps/comfyui_mcp/server.py"])

    print("=== comfyui_status ===")
    print(json.dumps(client.call_tool("comfyui_status", {}), indent=2))

    print("\n=== comfyui_list_checkpoints ===")
    print(json.dumps(client.call_tool("comfyui_list_checkpoints", {}), indent=2))

    print("\n=== Loading example workflow ===")
    with open("/home/anon/.opencode_mcps/comfyui_mcp/example_workflow.json") as f:
        workflow = json.load(f)

    print("\n=== comfyui_queue_prompt ===")
    result = client.call_tool("comfyui_queue_prompt", {
        "workflow": workflow,
        "client_id": "example-client",
    })
    print(json.dumps(result, indent=2))

    prompt_id = result.get("prompt_id")
    if not prompt_id:
        print("No prompt_id returned; cannot poll history.")
        return

    print(f"\n=== Polling history for {prompt_id} ===")
    for _ in range(30):
        time.sleep(2)
        hist = client.call_tool("comfyui_get_history", {"prompt_id": prompt_id})
        if "error" in hist:
            print("History error:", hist["error"])
            break
        if prompt_id in hist:
            print(json.dumps(hist[prompt_id], indent=2))
            outputs = hist[prompt_id].get("outputs", {})
            for node_id, node_out in outputs.items():
                images = node_out.get("images", [])
                for img in images:
                    fname = img.get("filename")
                    if fname:
                        print(f"\nFound image: {fname}")
                        img_data = client.call_tool("comfyui_get_image", {"filename": fname})
                        if "error" in img_data:
                            print("Image error:", img_data["error"])
                        else:
                            print(f"Image retrieved: {img_data.get('content_type')} ({len(img_data.get('image',''))} b64 chars)")
            break
        print("Waiting for generation...", flush=True)
    else:
        print("Timed out waiting for generation.")

    client.proc.terminate()


if __name__ == "__main__":
    main()
