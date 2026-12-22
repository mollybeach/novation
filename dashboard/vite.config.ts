import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// The ledger's web API sends no CORS headers, so the browser reaches it through this server.
const ledger = process.env.LEDGER_URL ?? 'http://localhost:7575';
const proxy = { '/ledger': { target: ledger, changeOrigin: true, rewrite: (path: string) => path.replace(/^\/ledger/, '') } };

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy },
  preview: { port: 5173, proxy },
  test: { testTimeout: 60_000, hookTimeout: 60_000 },
});
