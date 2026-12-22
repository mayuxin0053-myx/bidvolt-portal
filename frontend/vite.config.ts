import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const backendTarget = env.VITE_BACKEND_TARGET || 'http://127.0.0.1:8080';
  const storageTarget = (env.VITE_STORAGE_TARGET || '').trim();
  const proxy: Record<string, { target: string; changeOrigin: boolean }> = {
    ...(storageTarget
      ? {
          '/api/storage': {
            target: storageTarget,
            changeOrigin: true,
          },
        }
      : {}),
    '/api': {
      target: backendTarget,
      changeOrigin: true,
    },
    '/notices/file': {
      target: backendTarget,
      changeOrigin: true,
    },
    '/login': {
      target: backendTarget,
      changeOrigin: true,
    },
    '/logout': {
      target: backendTarget,
      changeOrigin: true,
    },
  };

  return {
    plugins: [react()],
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('/node_modules/three/')) {
              return id.endsWith('/three.core.js') ? 'three-core' : 'three-webgl';
            }
          },
        },
      },
    },
    server: {
      host: '127.0.0.1',
      port: 5173,
      proxy,
    },
  };
});
