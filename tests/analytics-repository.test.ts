import { describe, it, expect, vi, beforeEach } from 'vitest';

const { db } = vi.hoisted(() => ({ db: { isAvailable: vi.fn(), query: vi.fn() } }));

vi.mock('../src/db/connection.js', () => ({ default: db }));
vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import analytics from '../src/db/repositories/analytics-repository.js';

/** Each question of the repository, and what it answers when it cannot ask the database. */
const questions: Array<[name: string, ask: () => Promise<unknown>, without: unknown]> = [
  ['logMessage', () => analytics.logMessage('user-1', 'ann', 'dm', 'chat', 120, 33), false],
  ['logCommand', () => analytics.logCommand('user-1', 'help', false, true), false],
  ['getGlobalStats', () => analytics.getGlobalStats(), null],
];

beforeEach(() => {
  vi.resetAllMocks();
  db.isAvailable.mockReturnValue(true);
  db.query.mockResolvedValue({ rows: [], rowCount: 1 });
});

describe('what is written down', () => {
  it('is a message, with who wrote it and how long the answer took', async () => {
    expect(await analytics.logMessage('user-1', 'ann', 'mention', 'code', 1500, 420)).toBe(true);
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO message_stats'), [
      'user-1',
      'ann',
      'mention',
      'code',
      1500,
      420,
    ]);
  });

  it('is a command, with whether it is for administrators and whether it worked', async () => {
    expect(await analytics.logCommand('user-1', 'flushdb', true, false)).toBe(true);
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO command_usage'), [
      'user-1',
      'flushdb',
      true,
      false,
    ]);
  });

  // Somebody the bot refuses can run one as well, and nothing ever deletes a user.
  it('is no new user when a command is run', async () => {
    await analytics.logCommand('user-1', 'help', false, true);

    expect(db.query).toHaveBeenCalledTimes(1);
    expect(db.query.mock.calls[0][0]).not.toMatch(/get_or_create_user|INTO users/);
  });
});

describe('what is read', () => {
  const stats = { total_messages: '12', unique_users: '3', avg_response_time_ms: '800.5' };

  it('is about the whole server for the days that were asked for, a week by itself', async () => {
    db.query.mockResolvedValue({ rows: [stats] });

    expect(await analytics.getGlobalStats(30)).toEqual(stats);
    expect(db.query).toHaveBeenLastCalledWith('SELECT * FROM get_global_stats($1)', [30]);
    await analytics.getGlobalStats();
    expect(db.query).toHaveBeenLastCalledWith(expect.any(String), [7]);
  });

  it('is nothing when the database has no row of it', async () => {
    expect(await analytics.getGlobalStats(7)).toBeNull();
  });
});

// Statistics are never worth an error: the message they are about has been answered.
describe.each(questions)('%s without a database', (_name, ask, without) => {
  it('asks nothing when there is none', async () => {
    db.isAvailable.mockReturnValue(false);
    db.query.mockResolvedValue({ rows: [{ total_messages: '1' }] });

    expect(await ask()).toEqual(without);
    expect(db.query).not.toHaveBeenCalled();
  });

  it('says so, and does not throw, when it does not answer', async () => {
    db.query.mockRejectedValue(new Error('Connection terminated unexpectedly'));

    expect(await ask()).toEqual(without);
  });
});
