import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
// @ts-expect-error plain JS module
import { musicFetcher } from './server/index.mjs';

// One server for everything: the Music Fetcher API is mounted on the same Vite server (dev and preview).
const fetcherPlugin = (): Plugin => ({
  name: 'afterbeat-music-fetcher',
  configureServer: (s) => { s.middlewares.use(musicFetcher()); },
  configurePreviewServer: (s) => { s.middlewares.use(musicFetcher()); },
});

export default defineConfig({
  plugins: [react(), fetcherPlugin()],
  worker: { format: 'es' },
});
