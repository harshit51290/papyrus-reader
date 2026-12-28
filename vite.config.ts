import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      // Cargo keeps build-script .exe files locked in `src-tauri/target` on
      // Windows. Without this, Vite's watcher hits EBUSY on those files and the
      // dev server dies the moment the Rust side starts compiling.
      ignored: ['**/src-tauri/target/**', '**/dist/**', '**/coverage/**'],
    },
  },
  envPrefix: ['VITE_', 'TAURI_'],
  build: {
    target:
      process.env.TAURI_PLATFORM === 'windows' ? 'chrome111' : ['es2022', 'safari16.4', 'chrome111'],
    minify: !process.env.TAURI_DEBUG ? 'esbuild' : false,
    sourcemap: !!process.env.TAURI_DEBUG,
    rollupOptions: {
      output: {
        manualChunks: {
          'react-vendor': ['react', 'react-dom'],
          'ui-vendor': ['lucide-react', 'react-hot-toast', 'zustand'],
        },
      },
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
