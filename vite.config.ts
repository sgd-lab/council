import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig } from 'vite';

const ROOT_DIR = import.meta.dirname;

export default defineConfig(() => ({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'copy-unbundled-src-assets',
      apply: 'build' as const,
      closeBundle(error?: Error): void {
        if (error) return;
        const distDir = path.resolve(ROOT_DIR, 'dist');
        const srcAssets = path.resolve(ROOT_DIR, 'src/assets');
        const distAssets = path.resolve(distDir, 'src/assets');
        if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
          fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
        }
      },
    },
  ],
  resolve: {
    alias: {
      '@': path.resolve(ROOT_DIR, '.'),
    },
  },
  worker: {
    format: 'es' as const,
  },
  build: {
    chunkSizeWarningLimit: 650,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'vendor-react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 30 },
            { name: 'vendor-tiptap', test: /node_modules[\\/](@tiptap|prosemirror-)/, priority: 25 },
            { name: 'vendor-motion', test: /node_modules[\\/](motion|framer-motion)[\\/]/, priority: 20 },
            { name: 'vendor-katex', test: /node_modules[\\/]katex[\\/]/, priority: 18 },
            { name: 'vendor-icons', test: /node_modules[\\/]lucide-react[\\/]/, priority: 15 },
            // Isolate heavy optional scientific engines so they never enter the core visual bundle
            { name: 'optional-plotly', test: /node_modules[\\/]plotly\.js-dist-min[\\/]/, priority: 35 },
            { name: 'optional-r3f', test: /node_modules[\\/](three|@react-three)[\\/]/, priority: 35 },
          ],
        },
      },
    },
  },
  server: {
    hmr: process.env.DISABLE_HMR !== 'true',
    watch: process.env.DISABLE_HMR === 'true' ? null : {},
  },
}));
