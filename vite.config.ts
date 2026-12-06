import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

function swVersionPlugin(): Plugin {
  let outDir = 'dist';
  return {
    name: 'jiangjie-sw-version',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const swPath = path.join(outDir, 'sw.js');
      if (!existsSync(swPath)) return;
      const hash = createHash('sha256');
      const indexPath = path.join(outDir, 'index.html');
      if (existsSync(indexPath)) hash.update(readFileSync(indexPath));
      const assetsDir = path.join(outDir, 'assets');
      if (existsSync(assetsDir)) {
        for (const file of readdirSync(assetsDir).sort()) hash.update(file);
      }
      const cacheVersion = `jiangjie-${hash.digest('hex').slice(0, 10)}`;
      const content = readFileSync(swPath, 'utf8').replace('__SW_CACHE_NAME__', cacheVersion);
      writeFileSync(swPath, content, 'utf8');
    }
  };
}

export default defineConfig({
  plugins: [react(), swVersionPlugin()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      '/socket.io': {
        target: 'http://localhost:3001',
        ws: true,
        changeOrigin: true
      }
    }
  },
  build: {
    target: 'es2022'
  },
  worker: {
    format: 'es'
  }
});
