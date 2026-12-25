import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const useDevProxy = process.env.VITE_USE_PROXY === 'true';
const devProxyTarget = process.env.VITE_DEV_API_PROXY || 'http://127.0.0.1:8787';

function resolveVendorChunk(id: string): string | undefined {
  const normalized = id.replace(/\\/g, '/');
  if (!normalized.includes('/node_modules/')) {
    return undefined;
  }

  if (/\/node_modules\/(react|react-dom|scheduler|react-is)\//.test(normalized)) {
    return 'vendor-react';
  }
  if (/\/node_modules\/(motion|framer-motion|motion-dom|motion-utils)\//.test(normalized)) {
    return 'vendor-motion';
  }
  if (/\/node_modules\/(recharts|recharts-scale|d3-[^/]+|victory-vendor)\//.test(normalized)) {
    return 'vendor-charts';
  }
  if (/\/node_modules\/(gsap|@gsap\/react|lenis)\//.test(normalized)) {
    return 'vendor-scroll';
  }
  if (/\/node_modules\/(lucide-react|cmdk|sonner)\//.test(normalized)) {
    return 'vendor-ui';
  }

  return undefined;
}

export default defineConfig({
  root: __dirname,
  envDir: path.resolve(__dirname, '../../../..'),
  base: './',
  plugins: [react()],
  build: {
    outDir: path.resolve(__dirname, 'build'),
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: resolveVendorChunk,
      },
    },
  },
  server: {
    port: 5173,
    ...(useDevProxy
      ? {
          proxy: {
            '/api': {
              target: devProxyTarget,
              changeOrigin: true,
            },
          },
        }
      : {}),
  },
});
