import { defineConfig } from 'vite-plus';

export default defineConfig({
  server: {
    host: '127.0.0.1',
    port: 5170,
    strictPort: true,
    fs: {
      // Allow serving files from workspace packages
      allow: ['..', '../..'],
    },
  },
  optimizeDeps: {
    // Force Vite to not pre-bundle workspace packages so changes are reflected immediately
    exclude: ['@xrpl-connect/adapter-ledger', '@xrpl-connect/core', '@xrpl-connect/ui'],
  },
});
