import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// `npm run build:preview` produces a build that uses in-memory routing and
// relative asset paths so it can be hosted inside a sandboxed preview frame.
export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [react(), tailwindcss()],
  build: {
    outDir: mode === 'preview' ? 'dist-preview' : 'dist',
  },
}));
