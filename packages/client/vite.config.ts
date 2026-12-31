import { realpathSync } from 'node:fs';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig, type Plugin } from 'vite';

// Cross-origin isolation gives performance.now() microsecond resolution in benchmarks.
const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
const server = `http://127.0.0.1:${process.env.VTT_PORT ?? 3000}`;

/** Cloudflare's Rocket Loader delays scripts without this attribute, and the page then stays empty. */
const skipRocketLoader: Plugin = {
  name: 'skip-rocket-loader',
  transformIndexHtml: { order: 'post', handler: (html) => html.replaceAll('<script type="module"', '<script data-cfasync="false" type="module"') },
};

export default defineConfig({
  root: realpathSync.native(import.meta.dirname),
  plugins: [svelte(), skipRocketLoader],
  // Keeps the Host header, which the server compares with the page's origin.
  server: { headers, proxy: { '/api': { target: server, ws: true, changeOrigin: false }, '/assets': { target: server, changeOrigin: false } } },
  preview: { headers },
  // The server uses /assets for uploaded images.
  build: { target: 'es2023', assetsDir: 'app', chunkSizeWarningLimit: 1200 },
  worker: { format: 'es' },
});
