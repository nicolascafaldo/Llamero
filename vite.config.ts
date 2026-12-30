import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vite';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(() => {
  const hasPublicWebsite = fs.existsSync(path.resolve(ROOT_DIR, 'website/main.tsx'));
  const isExplicitAppBuild = process.env.LLAMERO_BUILD_TARGET === 'app';
  const isAppOnlyBuild = isExplicitAppBuild || !hasPublicWebsite;
  const outDir = process.env.LLAMERO_OUT_DIR
    ? path.resolve(process.env.LLAMERO_OUT_DIR)
    : path.resolve(ROOT_DIR, isExplicitAppBuild ? 'dist-app' : 'dist');

  return {
    plugins: [
      react(),
      tailwindcss(),
      // For standalone app builds (LLAMERO_BUILD_TARGET=app) or git clones where
      // website/ is excluded, swap the entry script to /src/main.tsx cleanly.
      ...(isAppOnlyBuild
        ? [
            {
              name: 'llamero-app-only-html',
              transformIndexHtml: {
                order: 'pre' as const,
                handler(): string {
                  return [
                    '<!doctype html>',
                    '<html lang="en">',
                    '  <head>',
                    '    <meta charset="UTF-8" />',
                    '    <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
                    '    <title>Llamero</title>',
                    '  </head>',
                    '  <body class="antialiased">',
                    '    <div id="root"></div>',
                    '    <script type="module" src="/src/main.tsx"></script>',
                    '  </body>',
                    '</html>',
                    '',
                  ].join('\n');
                },
              },
            },
          ]
        : [
            // Copies website/assets into dist/website/assets for hosted website builds.
            {
              name: 'copy-website-assets',
              apply: 'build' as const,
              closeBundle(error?: Error): void {
                if (error) {
                  return;
                }
                const websiteAssets = path.resolve(ROOT_DIR, 'website/assets');
                const distWebsiteAssets = path.resolve(outDir, 'website/assets');
                if (fs.existsSync(outDir) && fs.existsSync(websiteAssets)) {
                  fs.cpSync(websiteAssets, distWebsiteAssets, { recursive: true, force: true });
                }
              },
            },
          ]),
    ],
    build: {
      outDir,
      emptyOutDir: true,
    },
    resolve: {
      alias: {
        '@': ROOT_DIR,
      },
    },
    server: {
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
