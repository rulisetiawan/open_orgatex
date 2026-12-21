import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 4141,
    host: '0.0.0.0',
    proxy: {
      '/api': {
        target: 'http://localhost:8743',
        changeOrigin: true,
        autoRewrite: true,
        ws: true,
        timeout: 120000,
        proxyTimeout: 120000,
      },
    },
  },
});
