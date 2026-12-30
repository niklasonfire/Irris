import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const host = process.env.TAURI_DEV_HOST;

export default defineConfig(() => ({
  // Match Android's versionName override for both local previews and CI releases.
  define: {
    'import.meta.env.IRRIS_VERSION_NAME': JSON.stringify(
      process.env.IRRIS_UNSIGNED_RELEASE === 'true' ? process.env.IRRIS_VERSION_NAME : null,
    ),
  },
  resolve: { alias: { '@rapidraw': fileURLToPath(new URL('./.rapidraw/src', import.meta.url)) } },
  plugins: [tailwindcss(), react()],

  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: 'ws',
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ['**/vendor/**', '**/src-tauri/**', '**/target/**'],
    },
  },

  envPrefix: ['VITE_', 'TAURI_ENV_'],
  build: {
    minify: !process.env.TAURI_ENV_DEBUG,
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
  },
}));
