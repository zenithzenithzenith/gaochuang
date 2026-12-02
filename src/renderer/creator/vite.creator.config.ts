import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

// Independent sample entry. Run from the repository root:
//   npx vite --config src/renderer/creator/vite.creator.config.ts
//   npx vite build --config src/renderer/creator/vite.creator.config.ts
const projectRoot = process.cwd();

export default defineConfig({
  plugins: [react()],
  base: './',
  root: projectRoot,
  build: {
    outDir: path.resolve(projectRoot, 'dist-creator'),
    emptyOutDir: true,
    target: 'esnext',
    rollupOptions: {
      input: path.resolve(projectRoot, 'src/renderer/creator/index.html')
    }
  },
  server: {
    port: 5174,
    strictPort: true
  }
});
