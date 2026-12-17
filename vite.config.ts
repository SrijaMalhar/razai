import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const local = 'http://localhost:8787';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // Local mode only: forwards to packages/local. In AWS the app talks to AppSync instead.
    proxy: { '/api': local, '/events': local, '/local': local },
  },
});
