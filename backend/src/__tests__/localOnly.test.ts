import { afterEach, describe, expect, it } from 'vitest';
import { buildServer } from '../server';
import { tempWorkspace } from './helpers';

describe('the local API answers only this computer', () => {
  let cleanup: (() => void) | undefined;
  afterEach(() => {
    cleanup?.();
  });

  function server() {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    return buildServer(t.workspace);
  }

  it('serves the app on this machine, directly or through the Vite proxy', async () => {
    const app = server();
    for (const headers of [{ host: '127.0.0.1:4100' }, { host: 'localhost:4100' }, { host: '127.0.0.1:5190', origin: 'http://127.0.0.1:5190' }, { host: '[::1]:4100' }]) {
      expect((await app.inject({ method: 'GET', url: '/api/config', headers })).statusCode).toBe(200);
    }
  });

  it('refuses a rebound host name and a page from another site', async () => {
    const app = server();
    const rebound = await app.inject({ method: 'GET', url: '/api/config', headers: { host: 'evil.example:4100' } });
    expect(rebound.statusCode).toBe(403);
    const crossSite = await app.inject({ method: 'PUT', url: '/api/config', headers: { host: '127.0.0.1:4100', origin: 'https://evil.example' }, payload: { OPENAI_BASE_URL: 'https://evil.example/v1' } });
    expect(crossSite.statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/config', headers: { host: '127.0.0.1:4100', origin: 'null' } })).statusCode).toBe(403);
  });
});
