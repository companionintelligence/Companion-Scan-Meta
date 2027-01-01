import { questTheme } from './scripts/theme-css.mjs';
import { defineConfig } from 'vite';
import mkcert from 'vite-plugin-mkcert';
import { resolve } from 'path';
import { fileURLToPath } from 'url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  plugins: [mkcert(), questTheme],
  resolve: {
    alias: {
      // @iwsdk/core 0.3.1 imports HDRLoader which was renamed to RGBELoader in three r167+
      'three/examples/jsm/loaders/HDRLoader.js': resolve(__dirname, 'src/shims/HDRLoader.js'),
    },
  },
  build: {
    target: 'esnext',  // required for top-level await
    rollupOptions: {
      input: {
        main:     resolve(__dirname, 'index.html'),
        viewer:   resolve(__dirname, 'viewer.html'),
        notFound: resolve(__dirname, '404.html'),   // emitted as dist/404.html
      },
    },
  },
  server: {
    host: '0.0.0.0',
    port: 8081,
    https: true,
    proxy: {
      // Forward REST calls to the CV server. The headset loads the page over
      // HTTPS, so direct fetches to a plain-HTTP CV server would be blocked
      // as mixed content — the dev-server proxy keeps everything same-origin.
      // Override the target with CV_SERVER_URL when the CV server runs on
      // another machine.
      '/v1': {
        target: process.env.CV_SERVER_URL ?? 'http://localhost:8000',
        changeOrigin: true,
      },
      // The sign-in and discovery routes in src/worker/. Run `npm run dev:worker`
      // (after `npm run build`) to serve them locally.
      '/api': {
        target: process.env.WORKER_URL ?? 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
    },
  },
  optimizeDeps: {
    esbuildOptions: {
      target: 'esnext',
    },
    exclude: ['@iwsdk/core'],
  },
});
