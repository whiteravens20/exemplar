import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { db } = vi.hoisted(() => ({ db: { isAvailable: vi.fn(), query: vi.fn() } }));

vi.mock('../src/db/connection.js', () => ({ default: db }));
vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import HealthCheckServer from '../src/api/server.js';
import logger from '../src/utils/logger.js';

const LOST = new Error('connect ECONNREFUSED 127.0.0.1:5432');

/** The three things a database can be to the bot. */
const answers = () => {
  db.isAvailable.mockReturnValue(true);
  db.query.mockResolvedValue({ rows: [{}] });
};
const wasLost = () => {
  // The connection still counts as available then; only a query tells.
  db.isAvailable.mockReturnValue(true);
  db.query.mockRejectedValue(LOST);
};
const wasNeverThere = () => {
  db.isAvailable.mockReturnValue(false);
  db.query.mockRejectedValue(new Error('asked although there is no database'));
};

describe('the health check server', () => {
  let health: HealthCheckServer;
  let base: string;

  beforeEach(async () => {
    vi.resetAllMocks();
    // Port 0: the system picks one that is free.
    health = new HealthCheckServer(0);
    await health.start();
    const { server } = health as unknown as { server: Server };
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(() => health.stop());

  async function get(path: string) {
    const response = await fetch(base + path);
    return { status: response.status, body: await response.json() };
  }

  describe('/health', () => {
    it('answers 200 while the database does', async () => {
      answers();
      const before = Date.now();

      const { status, body } = await get('/health');

      expect(status).toBe(200);
      expect(body).toEqual({
        status: 'ok',
        uptime: expect.any(Number),
        timestamp: expect.any(String),
        database: 'connected',
      });
      expect(body.uptime).toBeGreaterThan(0);
      expect(Date.parse(body.timestamp)).toBeGreaterThanOrEqual(before);
      expect(Date.parse(body.timestamp)).toBeLessThanOrEqual(Date.now());
      expect(db.query).toHaveBeenCalledWith('SELECT 1', []);
    });

    it('answers 503 and says why once the database is lost', async () => {
      wasLost();

      const { status, body } = await get('/health');

      expect(status).toBe(503);
      expect(body).toMatchObject({ database: 'degraded', databaseError: LOST.message });
      expect(logger.warn).toHaveBeenCalledWith('Database health check failed', {
        error: LOST.message,
      });
    });

    it('answers 503 for a bot that runs on its memory', async () => {
      wasNeverThere();

      const { status, body } = await get('/health');

      expect(status).toBe(503);
      expect(body).toMatchObject({
        database: 'degraded',
        databaseNote: 'Using in-memory fallbacks',
      });
      expect(db.query).not.toHaveBeenCalled();
    });

    it('answers 500 when it cannot tell', async () => {
      db.isAvailable.mockImplementation(() => {
        throw new Error('no idea');
      });

      expect(await get('/health')).toEqual({
        status: 500,
        body: { status: 'error', error: 'no idea' },
      });
      expect(logger.error).toHaveBeenCalledWith('Health check endpoint error', {
        error: 'no idea',
      });
    });
  });

  describe('/ready', () => {
    it.each([
      ['says yes while the database answers', answers, 200, true],
      ['says no once it is lost', wasLost, 503, false],
      ['says no while there is none', wasNeverThere, 503, false],
    ])('%s', async (_title, database, status, ready) => {
      database();

      expect(await get('/ready')).toEqual({ status, body: { ready, database: ready } });
    });

    it('asks the database, and only one that is there', async () => {
      answers();
      await get('/ready');
      expect(db.query).toHaveBeenCalledExactlyOnceWith('SELECT 1', []);

      db.query.mockClear();
      wasNeverThere();
      await get('/ready');
      expect(db.query).not.toHaveBeenCalled();
    });
  });

  it.each([
    ['answers', answers],
    ['is lost', wasLost],
    ['was never there', wasNeverThere],
  ])('answers /alive with 200 when the database %s', async (_title, database) => {
    database();

    // Whoever restarts the bot over this must not do so for a lost database.
    expect(await get('/alive')).toEqual({ status: 200, body: { alive: true } });
  });

  it('says that it has started, and answers nobody once it is stopped', async () => {
    expect(logger.info).toHaveBeenCalledExactlyOnceWith('Health check server started', {
      port: 0,
    });
    vi.mocked(logger.info).mockClear();

    await health.stop();

    expect(logger.info).toHaveBeenCalledExactlyOnceWith('Health check server stopped');
    await expect(fetch(`${base}/alive`)).rejects.toThrow();
  });

  it('does not start on a port there cannot be', async () => {
    await expect(new HealthCheckServer(70_000).start()).rejects.toThrow('70000');

    expect(logger.error).toHaveBeenCalledWith('Failed to start health check server', {
      error: expect.stringContaining('70000'),
    });
  });

  it('can be stopped before it has been started', async () => {
    vi.mocked(logger.info).mockClear();

    await new HealthCheckServer(0).stop();

    expect(logger.info).not.toHaveBeenCalled();
  });
});
