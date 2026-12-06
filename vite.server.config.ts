import { builtinModules } from 'node:module';
import path from 'node:path';
import { defineConfig } from 'vite';

const externalBuiltins = new Set([
  ...builtinModules,
  ...builtinModules.map((mod) => `node:${mod}`),
  'express',
  'socket.io'
]);

export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'dist-server',
    emptyOutDir: true,
    target: 'node22',
    ssr: path.resolve(import.meta.dirname, 'server/index.ts'),
    rollupOptions: {
      external: (id) => externalBuiltins.has(id),
      output: {
        entryFileNames: 'index.mjs',
        format: 'es'
      }
    }
  }
});
