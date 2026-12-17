import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { relative } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const local = 'http://localhost:8787';
const proxy = { '/api': local, '/events': local, '/local': local };

/**
 * Writes sw.js (from pwa/sw.js) with the exact list of files this build produced, plus everything in public/,
 * so a phone that opened the app once can open it again with no signal. The cache name changes with the content.
 */
function offlineShell(): Plugin {
  return {
    name: 'razai-offline-shell',
    apply: 'build',
    generateBundle(_options, bundle) {
      const hash = createHash('sha256');
      const files: string[] = [];
      for (const [name, item] of Object.entries(bundle)) {
        if (name.endsWith('.map')) continue;
        hash.update(name).update(item.type === 'chunk' ? item.code : item.source);
        if (name !== 'index.html') files.push(`/${name}`);
      }
      const publicDir = fileURLToPath(new URL('./public/', import.meta.url));
      for (const entry of readdirSync(publicDir, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const full = `${entry.parentPath}/${entry.name}`;
        const path = relative(publicDir, full).split('\\').join('/');
        hash.update(path).update(readFileSync(full));
        files.push(`/${path}`);
      }
      files.sort();
      const source = readFileSync(fileURLToPath(new URL('./pwa/sw.js', import.meta.url)), 'utf8')
        .replace('self.__RAZAI_BUILD__', JSON.stringify(hash.digest('hex').slice(0, 12)))
        .replace('self.__RAZAI_FILES__', JSON.stringify(files));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

export default defineConfig({
  plugins: [react(), offlineShell()],
  // Local mode only: forwards to packages/local. In AWS the app talks to AppSync instead.
  server: { port: 5173, proxy },
  // `vite preview` serves the production build (with its service worker) against the same local API.
  preview: { port: 4173, proxy },
});
