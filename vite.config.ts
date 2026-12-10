import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  root: path.resolve(import.meta.dirname, 'src/client'),
  resolve: {
    alias: {
      '@shared': path.resolve(import.meta.dirname, 'src/shared'),
    },
  },
  build: {
    outDir: path.resolve(import.meta.dirname, 'dist/client'),
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:8080',
        changeOrigin: true,
        bypass(req) {
          const pathname = (req.url ?? '').split('?')[0] ?? '';
          // Serve src/client/api/*.ts modules via Vite instead of proxying to Express
          if (/^\/api\/.+\.(?:ts|tsx|mts|jsx|map)$/.test(pathname)) {
            return req.url;
          }
          return undefined;
        },
      },
    },
  },
});
