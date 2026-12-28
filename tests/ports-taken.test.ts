import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import DashboardServer from '../src/api/dashboard/server.js';
import HealthCheckServer from '../src/api/server.js';
import configManager from '../src/config/config.js';
import logger from '../src/utils/logger.js';

describe('a port that another program has', () => {
  let other: http.Server;
  let port: number;

  beforeEach(async () => {
    vi.clearAllMocks();
    other = http.createServer();
    await new Promise<void>((resolve) => other.listen(0, () => resolve()));
    ({ port } = other.address() as AddressInfo);
  });
  afterEach(() => new Promise<void>((resolve) => other.close(() => resolve())));

  it('keeps the health check server from saying that it has started', async () => {
    await expect(new HealthCheckServer(port).start()).rejects.toThrow('EADDRINUSE');

    expect(logger.info).not.toHaveBeenCalledWith('Health check server started', { port });
  });

  it('keeps the dashboard from saying that it has started', async () => {
    configManager.config.dashboard.port = port;

    await expect(new DashboardServer({} as never).start()).rejects.toThrow('EADDRINUSE');

    expect(logger.info).not.toHaveBeenCalledWith('Dashboard server started', expect.anything());
  });
});
