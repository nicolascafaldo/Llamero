/**
 * Llamad Studio — 100% Offline Local Desktop Shell (Electron)
 * Boots the local Llamad daemon strictly on 127.0.0.1 and renders the bundled
 * local UI inside a native desktop window with zero browser or internet reliance.
 */
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

let daemonProc = null;
let mainWindow = null;

function findFreePort(preferred = 3000) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.on('error', () => {
      const fallback = net.createServer();
      fallback.unref();
      fallback.listen(0, '127.0.0.1', () => {
        const addr = fallback.address();
        const port = typeof addr === 'object' && addr ? addr.port : 3030;
        fallback.close(() => resolve(port));
      });
    });
    server.listen(preferred, '127.0.0.1', () => {
      server.close(() => resolve(preferred));
    });
  });
}

function waitForDaemon(port, timeoutMs = 15000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      const req = http.get(`http://127.0.0.1:${port}/api/state`, (res) => {
        res.resume();
        if (res.statusCode && res.statusCode < 500) {
          resolve();
        } else if (Date.now() - started > timeoutMs) {
          reject(new Error('Llamad daemon did not become ready in time.'));
        } else {
          setTimeout(poll, 200);
        }
      });
      req.on('error', () => {
        if (Date.now() - started > timeoutMs) {
          reject(new Error('Timed out waiting for local Llamad daemon on 127.0.0.1.'));
        } else {
          setTimeout(poll, 200);
        }
      });
      req.end();
    };
    poll();
  });
}

function startLocalDaemon(port) {
  const distExists = fs.existsSync(path.join(ROOT_DIR, 'dist', 'index.html'));
  const standaloneServer = path.join(ROOT_DIR, 'server.mjs');
  const useStandalone = fs.existsSync(standaloneServer);
  const tsxBin = path.join(ROOT_DIR, 'node_modules', '.bin', 'tsx');
  const useTsx = !useStandalone && fs.existsSync(tsxBin);

  const cmd = useTsx ? tsxBin : process.execPath;
  const args = [useStandalone ? standaloneServer : path.join(ROOT_DIR, 'server.ts')];

  daemonProc = spawn(cmd, args, {
    cwd: ROOT_DIR,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      PORT: String(port),
      LLAMAD_HOST: '127.0.0.1',
      NODE_ENV: useStandalone || distExists ? 'production' : 'development',
      DISABLE_HMR: 'true',
    },
  });

  daemonProc.stdout?.on('data', (chunk) => {
    process.stdout.write(`[llamad] ${chunk.toString()}`);
  });
  daemonProc.stderr?.on('data', (chunk) => {
    process.stderr.write(`[llamad:err] ${chunk.toString()}`);
  });
}

function stopLocalDaemon() {
  if (daemonProc && !daemonProc.killed) {
    daemonProc.kill('SIGTERM');
    daemonProc = null;
  }
}

async function createDesktopWindow(port) {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    title: 'Llamero',
    icon: path.join(__dirname, 'llamero-icon.svg'),
    backgroundColor: '#101215',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const localOrigin = `http://127.0.0.1:${port}`;
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (!targetUrl.startsWith(localOrigin)) {
      event.preventDefault();
    }
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  await mainWindow.loadURL(localOrigin);
}

ipcMain.handle('llamad:pick-directory', async (_event, defaultPath) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Local Folder',
    defaultPath: typeof defaultPath === 'string' && defaultPath ? defaultPath : undefined,
    properties: ['openDirectory'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

ipcMain.handle('llamad:open-path', async (_event, targetPath) => {
  if (typeof targetPath !== 'string' || !targetPath.trim()) return false;
  const resolved = path.resolve(targetPath);
  if (!fs.existsSync(resolved)) return false;
  const err = await shell.openPath(resolved);
  return err === '';
});

ipcMain.handle('llamad:open-external', async (_event, rawUrl) => {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    await shell.openExternal(parsed.toString());
    return true;
  } catch {
    return false;
  }
});

ipcMain.handle('llamad:relaunch', async () => {
  stopLocalDaemon();
  app.relaunch();
  app.exit(0);
  return true;
});

app.whenReady().then(async () => {
  const port = await findFreePort(Number.parseInt(process.env.PORT || '3000', 10) || 3000);
  startLocalDaemon(port);
  await waitForDaemon(port);
  await createDesktopWindow(port);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createDesktopWindow(port);
    }
  });
});

app.on('before-quit', () => {
  stopLocalDaemon();
});

app.on('window-all-closed', () => {
  stopLocalDaemon();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
