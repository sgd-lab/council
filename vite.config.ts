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
            { name: 'vendor-state', test: /node_modules[\\/](zustand|use-sync-external-store)[\\/]/, priority: 40 },
            { name: 'vendor-react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 35 },
            { name: 'vendor-pdf', test: /node_modules[\\/]pdfjs-dist[\\/]/, priority: 32 },
            { name: 'vendor-echarts', test: /node_modules[\\/](echarts|zrender)[\\/]/, priority: 30 },
            { name: 'vendor-reactflow', test: /node_modules[\\/](@xyflow|elkjs)[\\/]/, priority: 28 },
            { name: 'vendor-markmap', test: /node_modules[\\/](markmap-|d3-)/, priority: 26 },
            { name: 'vendor-tiptap', test: /node_modules[\\/](@tiptap|prosemirror-)/, priority: 25 },
            { name: 'vendor-xlsx', test: /node_modules[\\/]xlsx[\\/]/, priority: 23 },
            { name: 'vendor-docx', test: /node_modules[\\/]docx[\\/]/, priority: 22 },
            { name: 'vendor-motion', test: /node_modules[\\/](motion|framer-motion)[\\/]/, priority: 20 },
            { name: 'vendor-katex', test: /node_modules[\\/]katex[\\/]/, priority: 18 },
            { name: 'vendor-zod', test: /node_modules[\\/]zod[\\/]/, priority: 16 },
            { name: 'vendor-icons', test: /node_modules[\\/]lucide-react[\\/]/, priority: 15 },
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
