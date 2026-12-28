import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';

vi.mock('../src/db/connection.js', () => ({
  default: {
    // As for a database that was lost while the bot runs: only a query tells.
    isAvailable: () => true,
    query: vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:5432')),
  },
}));
vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import DashboardServer from '../src/api/dashboard/server.js';
import { signSession } from '../src/api/dashboard/session.js';
import configManager from '../src/config/config.js';

const USER = '123456789012345678';
const SECRET = 'a secret of more than thirty-two characters';

describe('the dashboard while the database does not answer', () => {
  let dashboard: DashboardServer;
  let base: string;

  beforeAll(async () => {
    configManager.config.discord.serverId = 'guild-1';
    Object.assign(configManager.config.dashboard, { port: 0, sessionSecret: SECRET });
    const member = { permissions: { has: () => true }, roles: { cache: new Map() }, user: {} };
    const guild = {
      ownerId: USER,
      members: { fetch: async () => member },
      bans: { fetch: async () => null },
    };
    dashboard = new DashboardServer({ guilds: { cache: new Map([['guild-1', guild]]) } } as never);
    await dashboard.start();
    const { server } = dashboard as unknown as { server: Server };
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => dashboard.stop());

  const session = () =>
    signSession(
      { userId: USER, username: 'alice', authorized: true, isAdmin: true } as never,
      SECRET,
      60
    );

  async function get(path: string) {
    const response = await fetch(base + path, { headers: { cookie: `dash_session=${session()}` } });
    return { status: response.status, body: await response.text() };
  }

  it.each(['/api/logs', '/api/logs/1', '/api/stats', `/api/users/${USER}`])(
    'does not answer %s as if there was nothing',
    async (path) => {
      // Neither an empty page nor the error with its stack.
      expect(await get(path)).toEqual({ status: 500, body: '{"error":"Internal error"}' });
    }
  );

  it('still tells a request it does not take from a failure', async () => {
    const response = await fetch(`${base}/logout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{',
    });
    expect(response.status).toBe(400);
    expect(await response.text()).toBe('{"error":"Bad request"}');
  });
});
