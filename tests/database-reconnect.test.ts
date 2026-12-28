import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const query = vi.fn();

vi.mock('pg', () => ({
  default: {
    Pool: class {
      query = query;
      on = vi.fn();
      end = vi.fn().mockResolvedValue(undefined);
    },
  },
}));

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const answer = { rows: [] };

describe('DatabaseConnection - start without a database', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    query.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function startDegraded() {
    const db = (await import('../src/db/connection.js')).default;
    query.mockRejectedValue(new Error('getaddrinfo ENOTFOUND postgres'));
    const started = db.initialize();
    // Three retries, five seconds apart, before the bot gives up and starts.
    await vi.advanceTimersByTimeAsync(15_000);
    await started;
    return db;
  }

  it('starts degraded when the database is down', async () => {
    const db = await startDegraded();
    expect(db.isAvailable()).toBe(false);
    await db.close();
  });

  it('picks the database up once it is back, without a restart', async () => {
    const db = await startDegraded();
    const listener = vi.fn();
    db.onReconnect(listener);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(db.isAvailable()).toBe(false);
    expect(listener).not.toHaveBeenCalled();

    query.mockResolvedValue(answer);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(db.isAvailable()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);

    // Connected again: the background check stops.
    const calls = query.mock.calls.length;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(query.mock.calls.length).toBe(calls);
    await db.close();
  });

  it('runs one attempt at a time when connecting outlasts the interval', async () => {
    const db = await startDegraded();
    const listener = vi.fn();
    db.onReconnect(listener);
    const before = query.mock.calls.length;

    query.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve(answer), 70_000))
    );
    await vi.advanceTimersByTimeAsync(30_000);
    expect(query.mock.calls.length).toBe(before + 1);

    // Two more ticks pass while that attempt is still connecting.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(query.mock.calls.length).toBe(before + 1);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(db.isAvailable()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    await db.close();
  });
});
