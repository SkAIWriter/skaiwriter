import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Node closes idle keep-alive connections after 5 s, the same as the Tasks menu's idle poll.
 * Safari then sends a request on a connection the server is closing and, for a PUT or POST,
 * does not retry: the save fails with "Load failed". Keep idle connections well past any poll.
 */
const KEEP_ALIVE_MS = 65_000;
function keepAlive(): Plugin {
  return {
    name: 'skai-keep-alive',
    configureServer(server) {
      const http = server.httpServer;
      if (http && 'keepAliveTimeout' in http) {
        http.keepAliveTimeout = KEEP_ALIVE_MS;
        http.headersTimeout = KEEP_ALIVE_MS + 1_000;
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), keepAlive()],
  server: {
    port: 5190,
    host: '127.0.0.1',
    proxy: { '/api': 'http://127.0.0.1:4100' },
  },
});
