/// <reference types='vitest' />
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig, type Plugin, type ServerOptions } from 'vite';

import { THEME_INIT_SCRIPT } from './src/components/shell/theme-presets';
import { READING_PREFS_INIT_SCRIPT } from './src/lib/reading-prefs-init';

/** Where the dev server sends `/api`: the agent, or `VITE_API_PROXY_TARGET` from the shell or the repo's .env. */
function apiTarget(): string {
  const envFile = path.resolve(import.meta.dirname, '../../.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  return process.env.VITE_API_PROXY_TARGET ?? 'http://localhost:3333';
}

/**
 * FOUC guards: set html.dark/.light and the reader's text size before first
 * paint. The scripts stay defined once, in the modules the app also uses.
 */
function initScripts(): Plugin {
  return {
    name: 'agent-init-scripts',
    transformIndexHtml: () => [
      { tag: 'script', children: THEME_INIT_SCRIPT, injectTo: 'head-prepend' },
      {
        tag: 'script',
        children: READING_PREFS_INIT_SCRIPT,
        injectTo: 'head-prepend',
      },
    ],
  };
}

/**
 * The files of the voice detector (`/voice/`) and of OCR (`/ocr/`): the page
 * loads nothing from other origins (its CSP), and both ask for them by fixed
 * names. OCR uses the ONNX runtime files under `/voice/` too.
 * Silero's worklet and ONNX live in vad-web; ORT's wasm + glue live in
 * onnxruntime-web and must be copied too or production fetches the SPA shell.
 */
function modelFiles(): Plugin {
  const ocrDir = path.resolve(import.meta.dirname, 'vendor/ocr');
  const vadDir = path.resolve(
    import.meta.dirname,
    '../../node_modules/@ricky0123/vad-web/dist',
  );
  const ortDir = path.resolve(
    import.meta.dirname,
    '../../node_modules/onnxruntime-web/dist',
  );
  const files = [
    { dir: vadDir, at: 'voice', name: 'vad.worklet.bundle.min.js' },
    { dir: vadDir, at: 'voice', name: 'silero_vad_v5.onnx' },
    { dir: ortDir, at: 'voice', name: 'ort-wasm-simd-threaded.wasm' },
    { dir: ortDir, at: 'voice', name: 'ort-wasm-simd-threaded.mjs' },
    { dir: ocrDir, at: 'ocr', name: 'PP-OCRv6_tiny_det.ort' },
    { dir: ocrDir, at: 'ocr', name: 'PP-OCRv6_tiny_rec.ort' },
    { dir: ocrDir, at: 'ocr', name: 'ppocrv6_tiny_dict.txt' },
  ];
  const contentType = (name: string) => {
    if (name.endsWith('.js') || name.endsWith('.mjs')) return 'text/javascript';
    if (name.endsWith('.wasm')) return 'application/wasm';
    if (name.endsWith('.txt')) return 'text/plain; charset=utf-8';
    return 'application/octet-stream';
  };
  return {
    name: 'agent-model-files',
    configureServer: (server) => {
      server.middlewares.use((req, res, next) => {
        const file = files.find(
          (entry) => req.url?.split('?')[0] === `/${entry.at}/${entry.name}`,
        );
        if (!file) return next();
        res.setHeader('Content-Type', contentType(file.name));
        createReadStream(path.join(file.dir, file.name)).pipe(res);
      });
    },
    generateBundle() {
      for (const file of files) {
        this.emitFile({
          type: 'asset',
          fileName: `${file.at}/${file.name}`,
          source: readFileSync(path.join(file.dir, file.name)),
        });
      }
    },
  };
}

/**
 * Makes every import of the ONNX runtime use the files `modelFiles` serves:
 * the alias picks the build that needs only those, and without the condition
 * the bundler adds a second copy of the 15 MB runtime.
 */
const ONNX_RUNTIME = {
  alias: { find: /^onnxruntime-web$/, replacement: 'onnxruntime-web/wasm' },
  condition: 'onnxruntime-web-use-extern-wasm',
};

function devServer(): ServerOptions {
  const target = apiTarget();
  return {
    port: 4200,
    host: 'localhost',
    proxy: {
      // Dev only: the page is on :4200, the host on :3333. The host admits a
      // browser only from its own exact origin, so the proxy
      // presents the request as coming from the target's origin.
      '/api': {
        target,
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq) => {
            if (proxyReq.getHeader('origin'))
              proxyReq.setHeader('origin', new URL(target).origin);
          });
        },
      },
    },
  };
}

export default defineConfig(({ command }) => ({
  root: import.meta.dirname,
  cacheDir: '../../node_modules/.vite/apps/web',
  plugins: [react(), tailwindcss(), initScripts(), modelFiles()],
  resolve: {
    alias: [
      { find: '@', replacement: path.resolve(import.meta.dirname, 'src') },
      ONNX_RUNTIME.alias,
    ],
    conditions: [ONNX_RUNTIME.condition, ...defaultClientConditions],
  },
  worker: { format: 'es' },
  // Voice: wasm is copied to /voice/; pre-bundling would still rewrite its URLs.
  optimizeDeps: { exclude: ['onnxruntime-web', '@ricky0123/vad-web', 'ppu-paddle-ocr'] },
  // Only the dev server reads .env: a build must not depend on it.
  ...(command === 'serve' ? { server: devServer() } : {}),
  preview: { port: 4300, host: 'localhost' },
  build: {
    outDir: './dist',
    emptyOutDir: true,
    reportCompressedSize: false,
    // The notices of every bundled package; the packaging step ships them.
    license: { fileName: 'licenses.md' },
  },
}));
