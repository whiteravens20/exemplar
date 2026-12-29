import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { db } = vi.hoisted(() => ({ db: { isAvailable: vi.fn(), query: vi.fn() } }));

vi.mock('../src/db/connection.js', () => ({ default: db }));
vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import cleanup from '../src/jobs/database-cleanup.js';
import logger from '../src/utils/logger.js';

const HOUR = 60 * 60 * 1000;
const CONVERSATIONS = 'SELECT cleanup_old_conversations()';
const ANALYTICS = 'SELECT * FROM cleanup_old_analytics()';
const STAFF_LOG = 'SELECT cleanup_old_moderation_logs($1)';

/** What the database's own functions answer with, by the statement that calls them. */
let answers: Record<string, () => Promise<unknown>>;
const row = (columns: object) => async () => ({ rows: [columns] });
const fails = (message: string) => () => Promise.reject(new Error(message));

const asked = () => db.query.mock.calls.map(([sql]) => sql);
/** What the last run says it has done. */
const summary = () =>
  (vi.mocked(logger.info).mock.calls as unknown as [string, object?][]).findLast(
    ([text]) => text === 'Database cleanup completed'
  )?.[1];

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  db.isAvailable.mockReturnValue(true);
  db.query.mockImplementation((sql: string) => answers[sql]());
  answers = {
    [CONVERSATIONS]: row({ cleanup_old_conversations: 12 }),
    [ANALYTICS]: row({ stats_deleted: 3, commands_deleted: 40 }),
    [STAFF_LOG]: row({ cleanup_old_moderation_logs: 5 }),
  };
});

afterEach(() => {
  cleanup.stop();
  vi.useRealTimers();
});

describe('one run', () => {
  it('deletes what has had its time, and says how much that was', async () => {
    await cleanup.run();

    expect(db.query.mock.calls).toEqual([[CONVERSATIONS], [ANALYTICS], [STAFF_LOG, [90]]]);
    expect(summary()).toEqual({
      durationMs: 0,
      conversationsDeleted: 12,
      statsDeleted: 3,
      commandsDeleted: 40,
      moderationLogsDeleted: 5,
    });
  });

  it('keeps the warnings: the ban depends on how many there ever were', async () => {
    await cleanup.run();

    expect(asked().join()).not.toMatch(/warning/i);
  });

  it('says that nothing was deleted when nothing was', async () => {
    answers = {
      [CONVERSATIONS]: row({ cleanup_old_conversations: 0 }),
      [ANALYTICS]: async () => ({ rows: [] }),
      [STAFF_LOG]: async () => ({ rows: [] }),
    };

    await cleanup.run();

    expect(summary()).toMatchObject({
      conversationsDeleted: 0,
      statsDeleted: 0,
      commandsDeleted: 0,
      moderationLogsDeleted: 0,
    });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it.each([
    [CONVERSATIONS, 'Failed to cleanup conversations', { conversationsDeleted: 0, statsDeleted: 3 }],
    [ANALYTICS, 'Failed to cleanup analytics', { statsDeleted: 0, commandsDeleted: 0 }],
    [STAFF_LOG, 'Failed to cleanup moderation logs', { moderationLogsDeleted: 0, statsDeleted: 3 }],
  ])('goes on with the rest when %s fails', async (sql, text, counted) => {
    answers[sql] = fails('canceling statement due to lock timeout');

    await cleanup.run();

    expect(asked()).toEqual([CONVERSATIONS, ANALYTICS, STAFF_LOG]);
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(text, {
      error: 'canceling statement due to lock timeout',
    });
    expect(summary()).toMatchObject(counted);
  });

  it('asks nothing of a database that is not there', async () => {
    db.isAvailable.mockReturnValue(false);

    await cleanup.run();

    expect(db.query).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('does not begin while the one before it is still going on', async () => {
    let finish = (_result: unknown) => {};
    answers[CONVERSATIONS] = () => new Promise((resolve) => (finish = resolve));
    const first = cleanup.run();

    await cleanup.run();
    expect(asked()).toEqual([CONVERSATIONS]);

    finish({ rows: [{ cleanup_old_conversations: 1 }] });
    await first;
    expect(asked()).toEqual([CONVERSATIONS, ANALYTICS, STAFF_LOG]);

    answers[CONVERSATIONS] = row({ cleanup_old_conversations: 1 });
    await cleanup.run();
    expect(asked()).toHaveLength(6);
  });

  it('says how long it took', async () => {
    answers[ANALYTICS] = async () => {
      vi.setSystemTime(Date.now() + 1500);
      return { rows: [] };
    };

    await cleanup.run();

    expect(summary()).toMatchObject({ durationMs: 1500 });
  });
});

describe('the job', () => {
  const runs = () => asked().filter((sql) => sql === CONVERSATIONS).length;

  it('runs at the start and then every hour, until it is stopped', async () => {
    cleanup.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(runs()).toBe(1);

    await vi.advanceTimersByTimeAsync(HOUR - 1);
    expect(runs()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(runs()).toBe(2);
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(runs()).toBe(3);

    cleanup.stop();
    await vi.advanceTimersByTimeAsync(5 * HOUR);
    expect(runs()).toBe(3);
    expect(logger.info).toHaveBeenCalledWith('Database cleanup job stopped');
  });

  it('is there once, however often it is started', async () => {
    cleanup.start();
    cleanup.start();
    await vi.advanceTimersByTimeAsync(HOUR);

    expect(runs()).toBe(2);
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith('Database cleanup job already running');
  });

  it('can be started again after it was stopped', async () => {
    cleanup.start();
    await vi.advanceTimersByTimeAsync(0);
    cleanup.stop();
    cleanup.start();
    await vi.advanceTimersByTimeAsync(HOUR);

    expect(runs()).toBe(3);
  });

  it('says how often it runs', () => {
    cleanup.start();

    expect(logger.info).toHaveBeenCalledWith('Starting database cleanup job', {
      intervalMinutes: 60,
    });
  });

  it('has nothing to say when it is stopped without having run', () => {
    cleanup.stop();

    expect(logger.info).not.toHaveBeenCalled();
  });
});
