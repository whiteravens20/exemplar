import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { db, client } = vi.hoisted(() => {
  const client = { query: vi.fn() };
  return {
    client,
    db: {
      isAvailable: vi.fn(),
      query: vi.fn(),
      transaction: vi.fn((work: (tx: typeof client) => unknown) => work(client)),
    },
  };
});

vi.mock('../src/db/connection.js', () => ({ default: db }));
vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import rateLimits from '../src/db/repositories/rate-limit-repository.js';

const NOW = Date.parse('2026-12-29T12:00:00Z');
const MINUTE = 60_000;

/** What the database knows of one user. */
let stored: number[] | null | undefined;

const statement = (start: string) =>
  client.query.mock.calls.find(([sql]) => (sql as string).startsWith(start));

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: NOW });
  db.isAvailable.mockReturnValue(true);
  stored = undefined;
  client.query.mockImplementation(async (sql: string) => {
    if (sql.startsWith('SELECT get_or_create_user')) return { rows: [{ user_id: 7 }] };
    if (sql.startsWith('SELECT request_timestamps')) {
      return { rows: stored === undefined ? [] : [{ request_timestamps: stored }] };
    }
    return { rows: [] };
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('checkAndUpdateLimit', () => {
  it('lets the first request of a user through and writes it down', async () => {
    expect(await rateLimits.checkAndUpdateLimit('user-1', 3, MINUTE)).toEqual({
      allowed: true,
      remaining: 2,
      resetAt: new Date(NOW + MINUTE),
      current: 1,
    });

    expect(statement('SELECT get_or_create_user')).toEqual([expect.any(String), ['user-1']]);
    // The row is locked, or two requests at the same moment would both count as one.
    expect(statement('SELECT request_timestamps')).toEqual([
      expect.stringMatching(/WHERE user_id = \$1 FOR UPDATE$/),
      [7],
    ]);
    expect(statement('INSERT INTO rate_limits')).toEqual([
      expect.stringContaining('ON CONFLICT (user_id)'),
      [7, JSON.stringify([NOW])],
    ]);
  });

  it('counts the requests of the window alone, and the oldest of them says when it ends', async () => {
    stored = [NOW - MINUTE - 1, NOW - MINUTE, NOW - 50_000, NOW - 10_000];

    expect(await rateLimits.checkAndUpdateLimit('user-1', 4, MINUTE)).toEqual({
      allowed: true,
      remaining: 1,
      resetAt: new Date(NOW + 10_000),
      current: 3,
    });
    expect(statement('INSERT INTO rate_limits')?.[1]).toEqual([
      7,
      JSON.stringify([NOW - 50_000, NOW - 10_000, NOW]),
    ]);
  });

  it('turns one request too many down, and does not count it', async () => {
    stored = [NOW - 40_000, NOW - 20_000];

    expect(await rateLimits.checkAndUpdateLimit('user-1', 2, MINUTE)).toEqual({
      allowed: false,
      remaining: 0,
      resetAt: new Date(NOW + 20_000),
      current: 2,
    });
    expect(statement('INSERT INTO rate_limits')).toBeUndefined();
  });

  it('has nothing left, and not less, when the limit was lowered meanwhile', async () => {
    stored = [NOW - 3, NOW - 2, NOW - 1];

    expect(await rateLimits.checkAndUpdateLimit('user-1', 2, MINUTE)).toMatchObject({
      allowed: false,
      remaining: 0,
      current: 3,
    });
  });

  it('takes a row without timestamps for one of nobody who asked', async () => {
    stored = null;

    expect(await rateLimits.checkAndUpdateLimit('user-1', 1, MINUTE)).toMatchObject({
      allowed: true,
      current: 1,
    });
  });

  it('allows five requests a minute when nothing else is said', async () => {
    stored = [NOW - 59_999, NOW - 4, NOW - 3, NOW - 2];

    expect(await rateLimits.checkAndUpdateLimit('user-1')).toEqual({
      allowed: true,
      remaining: 0,
      resetAt: new Date(NOW + 1),
      current: 5,
    });
  });

  // null makes the rate limiter count in memory instead.
  it('answers null when there is no database, or it does not answer', async () => {
    client.query.mockRejectedValue(new Error('Connection terminated unexpectedly'));
    expect(await rateLimits.checkAndUpdateLimit('user-1', 3, MINUTE)).toBeNull();

    db.isAvailable.mockReturnValue(false);
    client.query.mockClear();
    expect(await rateLimits.checkAndUpdateLimit('user-1', 3, MINUTE)).toBeNull();
    expect(client.query).not.toHaveBeenCalled();
  });
});

describe('cleaning up', () => {
  it('removes what is older than the window, which it is told in milliseconds', async () => {
    db.query.mockResolvedValue({ rowCount: 3 });
    expect(await rateLimits.cleanup(90_500)).toBe(3);
    expect(db.query).toHaveBeenLastCalledWith(
      expect.stringMatching(/^DELETE FROM rate_limits\s+WHERE updated_at < NOW\(\)/),
      [90]
    );

    await rateLimits.cleanup();
    expect(db.query).toHaveBeenLastCalledWith(expect.any(String), [60]);
  });

  it('has removed nothing when the database does not say how many, or fails', async () => {
    db.query.mockResolvedValue({ rowCount: null });
    expect(await rateLimits.cleanup()).toBe(0);
    db.query.mockRejectedValue(new Error('timeout'));
    expect(await rateLimits.cleanup()).toBe(0);
  });

  it('asks nothing of a database that is not there', async () => {
    db.isAvailable.mockReturnValue(false);
    db.query.mockResolvedValue({ rows: [{}], rowCount: 9 });

    expect(await rateLimits.cleanup()).toBe(0);
    expect(db.query).not.toHaveBeenCalled();
  });
});
