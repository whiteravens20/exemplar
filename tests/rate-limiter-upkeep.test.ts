import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../src/db/connection.js', () => ({
  default: { isAvailable: () => true, query: vi.fn(), transaction: vi.fn() },
}));
vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import table from '../src/db/repositories/rate-limit-repository.js';
import logger from '../src/utils/logger.js';
import RateLimiter, { assistantLimiter } from '../src/utils/rate-limiter.js';

const MINUTE = 60_000;
const NOW = new Date('2026-06-01T12:00:00Z');
let limiter: RateLimiter;
/** Whose requests the limiter keeps in memory. */
const remembered = () => [
  ...(limiter as unknown as { requests: Map<string, number[]> }).requests.keys(),
];

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ now: NOW });
  // The database is there, and does not answer.
  vi.spyOn(table, 'checkAndUpdateLimit').mockResolvedValue(null);
  vi.spyOn(table, 'cleanup').mockResolvedValue(0);
  limiter = new RateLimiter(2, MINUTE);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a limit without the database', () => {
  it('says how many requests are left, and when there will be more', async () => {
    const start = NOW.getTime();
    expect(await limiter.checkLimit('user-1')).toEqual({
      allowed: true,
      remaining: 1,
      resetTime: start + MINUTE,
    });
    vi.setSystemTime(start + 10_000);
    expect(await limiter.checkLimit('user-1')).toMatchObject({ allowed: true, remaining: 0 });

    // The first of the two is the one that makes room.
    expect(await limiter.checkLimit('user-1')).toEqual({
      allowed: false,
      remaining: 0,
      resetTime: start + MINUTE,
      retryAfter: 50,
    });
    vi.setSystemTime(start + MINUTE - 1);
    expect(await limiter.checkLimit('user-1')).toMatchObject({ allowed: false, retryAfter: 1 });
    vi.setSystemTime(start + MINUTE);
    expect(await limiter.checkLimit('user-1')).toMatchObject({ allowed: true, remaining: 0 });
  });

  it('asks the database again after a minute, and not for every message', async () => {
    await limiter.checkLimit('user-1');
    vi.setSystemTime(NOW.getTime() + MINUTE - 1);
    await limiter.checkLimit('user-2');
    expect(table.checkAndUpdateLimit).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);

    vi.setSystemTime(NOW.getTime() + MINUTE);
    await limiter.checkLimit('user-3');
    expect(table.checkAndUpdateLimit).toHaveBeenCalledTimes(2);
  });

  it('does the same after an error of the database', async () => {
    vi.mocked(table.checkAndUpdateLimit).mockRejectedValue(new Error('timeout'));

    expect(await limiter.checkLimit('user-1')).toMatchObject({ allowed: true, remaining: 1 });
    await limiter.checkLimit('user-1');

    expect(table.checkAndUpdateLimit).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      'Rate limit database check failed, using in-memory fallback',
      { error: 'timeout' }
    );
  });
});

describe('a limit of the database', () => {
  it('is handed on, with the seconds until there is more', async () => {
    const resetAt = new Date(NOW.getTime() + 12_300);
    vi.mocked(table.checkAndUpdateLimit).mockResolvedValueOnce({
      allowed: true,
      remaining: 1,
      resetAt,
      current: 1,
    });
    expect(await limiter.checkLimit('user-1')).toEqual({
      allowed: true,
      remaining: 1,
      resetTime: resetAt.getTime(),
      retryAfter: 0,
    });

    vi.mocked(table.checkAndUpdateLimit).mockResolvedValueOnce({
      allowed: false,
      remaining: 0,
      resetAt,
      current: 2,
    });
    expect(await limiter.checkLimit('user-1')).toMatchObject({ allowed: false, retryAfter: 13 });
    expect(remembered()).toEqual([]);
  });
});

describe('cleaning up', () => {
  it('forgets those whose requests are over, and keeps count for the others', async () => {
    await limiter.checkLimit('user-1');
    vi.setSystemTime(NOW.getTime() + 30_000);
    await limiter.checkLimit('user-2');
    vi.setSystemTime(NOW.getTime() + MINUTE);

    await limiter.cleanup();

    expect(remembered()).toEqual(['user-2']);
    expect(await limiter.checkLimit('user-2')).toMatchObject({ remaining: 0 });
  });

  it('keeps of one who goes on only what still counts', async () => {
    await limiter.checkLimit('user-1');
    vi.setSystemTime(NOW.getTime() + 30_000);
    await limiter.checkLimit('user-1');
    vi.setSystemTime(NOW.getTime() + MINUTE);

    await limiter.cleanup();

    const { requests } = limiter as unknown as { requests: Map<string, number[]> };
    expect(requests.get('user-1')).toEqual([NOW.getTime() + 30_000]);
  });

  it('has the database clean up, too, with the same window', async () => {
    await limiter.cleanup();

    expect(table.cleanup).toHaveBeenCalledExactlyOnceWith(MINUTE);
  });

  it('does its own part when the database fails, and leaves it alone while it is away', async () => {
    vi.mocked(table.cleanup).mockRejectedValue(new Error('timeout'));
    await limiter.checkLimit('user-1');
    vi.setSystemTime(NOW.getTime() + MINUTE - 1);
    await limiter.cleanup();
    expect(table.cleanup).not.toHaveBeenCalled();

    vi.setSystemTime(NOW.getTime() + MINUTE);
    await limiter.cleanup();

    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      'Failed to cleanup rate limits in database',
      { error: 'timeout' }
    );
    expect(remembered()).toEqual([]);
  });
});

it('lets a member ask the assistant five times a minute', async () => {
  const ask = async () => (await assistantLimiter.checkLimit('user-1')).allowed;
  const answers = [];
  for (let i = 0; i < 6; i++) answers.push(await ask());
  expect(answers).toEqual([true, true, true, true, true, false]);

  vi.setSystemTime(NOW.getTime() + MINUTE - 1);
  expect(await ask()).toBe(false);
  vi.setSystemTime(NOW.getTime() + MINUTE);
  expect(await ask()).toBe(true);
});
