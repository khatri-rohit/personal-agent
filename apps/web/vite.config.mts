/// <reference types='vitest' />
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig, type Plugin } from 'vite';

import { THEME_INIT_SCRIPT } from './src/components/shell/theme-presets';
import { READING_PREFS_INIT_SCRIPT } from './src/lib/reading-prefs-init';

// The proxy target can come from the repo's .env. A set variable wins.
const envFile = path.resolve(import.meta.dirname, '../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

/** The agent host the dev server proxies to (`agent serve`, default port). */
const API_TARGET = process.env.VITE_API_PROXY_TARGET ?? 'http://localhost:3333';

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
 * The voice detector's files, at `/voice/`: the page loads nothing from other
 * origins (its CSP), and the detector asks for them by fixed names.
 * Silero's worklet and ONNX live in vad-web; ORT's wasm + glue live in
 * onnxruntime-web and must be copied too or production fetches the SPA shell.
 */
function voiceFiles(): Plugin {
  const vadDir = path.resolve(
    import.meta.dirname,
    '../../node_modules/@ricky0123/vad-web/dist',
  );
  const ortDir = path.resolve(
    import.meta.dirname,
    '../../node_modules/onnxruntime-web/dist',
  );
  const files = [
    { dir: vadDir, name: 'vad.worklet.bundle.min.js' },
    { dir: vadDir, name: 'silero_vad_v5.onnx' },
    { dir: ortDir, name: 'ort-wasm-simd-threaded.wasm' },
    { dir: ortDir, name: 'ort-wasm-simd-threaded.mjs' },
  ];
  const contentType = (name: string) => {
    if (name.endsWith('.js') || name.endsWith('.mjs')) return 'text/javascript';
    if (name.endsWith('.wasm')) return 'application/wasm';
    return 'application/octet-stream';
  };
  return {
    name: 'agent-voice-files',
    configureServer: (server) => {
      server.middlewares.use('/voice/', (req, res, next) => {
        const file = files.find(
          (entry) => req.url?.split('?')[0] === `/${entry.name}`,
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
          fileName: `voice/${file.name}`,
          source: readFileSync(path.join(file.dir, file.name)),
        });
      }
    },
  };
}

export default defineConfig({
  root: import.meta.dirname,
  cacheDir: '../../node_modules/.vite/apps/web',
  plugins: [react(), tailwindcss(), initScripts(), voiceFiles()],
  resolve: {
    alias: { '@': path.resolve(import.meta.dirname, 'src') },
    // Workspace packages (@agent/*) from their TypeScript source, as Next's
    // transpilePackages did; their CommonJS dist is not served as ESM in dev.
    conditions: ['@agent/source', ...defaultClientConditions],
  },
  // Voice: wasm is copied to /voice/; pre-bundling would still rewrite its URLs.
  optimizeDeps: { exclude: ['onnxruntime-web', '@ricky0123/vad-web'] },
  server: {
    port: 4200,
    host: 'localhost',
    proxy: {
      // Dev only: the page is on :4200, the host on :3333. The host admits a
      // browser only from its own exact origin, so the proxy
      // presents the request as coming from the target's origin.
      '/api': {
        target: API_TARGET,
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq) => {
            if (proxyReq.getHeader('origin'))
              proxyReq.setHeader('origin', new URL(API_TARGET).origin);
          });
        },
      },
    },
  },
  preview: { port: 4300, host: 'localhost' },
  build: {
    outDir: './dist',
    emptyOutDir: true,
    reportCompressedSize: false,
    // The notices of every bundled package; the packaging step ships them.
    license: { fileName: 'licenses.md' },
  },
});
