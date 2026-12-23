# Llamero Desktop Shell (`desktop/`)

Standalone offline Electron wrapper for Llamero.

## How It Works

- **`launch.mjs`**: Cross-platform launcher invoked by `npm run desktop` and `~/.local/bin/llamero`. Ensures `dist/index.html` exists, locates the Electron binary, clears any leaked `ELECTRON_RUN_AS_NODE` variable, and launches `main.mjs` with `cwd` anchored to the Llamero install root.
- **`main.mjs`**: Enforces a single desktop instance lock (`app.requestSingleInstanceLock()`), allocates a private ephemeral port on `127.0.0.1`, generates a per-launch 256-bit `LLAMERO_DESKTOP_TOKEN`, starts the local backend (`server.mjs` in standalone bundles or `tsx server.ts` in dev), and loads the UI inside a native window. The user-facing web server (`:3000`) stays **OFF** until explicitly enabled in **Settings → Network & Tunnels**.
- **`preload.mjs` / `preload.cjs`**: Sandboxed IPC bridge exposing safe native dialogs, theme/notification hooks, and desktop token headers.
- **`install-fedora-desktop.sh`**: Installs the `~/.local/bin/llamero` CLI wrapper and `~/.local/share/applications/llamero.desktop` GNOME/KDE launcher pointing to the current install directory.

## Usage

```bash
# Launch desktop GUI
npm run desktop

# Register GNOME/KDE Applications menu entry & `llamero` command on Linux
bash desktop/install-fedora-desktop.sh
```
