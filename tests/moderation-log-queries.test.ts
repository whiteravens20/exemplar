import { describe, it, expect, vi, beforeEach } from 'vitest';

const { db } = vi.hoisted(() => ({ db: { isAvailable: vi.fn(), query: vi.fn() } }));

vi.mock('../src/db/connection.js', () => ({ default: db }));
vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import log, { clampLimit } from '../src/db/repositories/moderation-log-repository.js';

beforeEach(() => {
  vi.resetAllMocks();
  db.isAvailable.mockReturnValue(true);
  db.query.mockResolvedValue({ rows: [] });
});

describe('recording an event', () => {
  it('keeps all that is known of it, each in its column', async () => {
    const event = {
      guildId: 'guild-1',
      eventType: 'ban',
      severity: 'high',
      actorType: 'ai',
      actorId: 'bot-1',
      actorLabel: 'Exemplar',
      targetUserId: 'user-1',
      targetUsername: 'ann',
      channelId: 'channel-1',
      action: 'ban',
      reason: 'spam',
      aiReasoning: 'the same link ten times',
      aiRule: 'no advertising',
      metadata: { messages: 10 },
    } as const;

    expect(await log.record(event)).toBe(true);

    const [sql, params] = db.query.mock.calls[0];
    expect(sql).toMatch(/^INSERT INTO moderation_logs/);
    const columns = (sql as string).match(/\(([^)]+)\)/)?.[1].split(',').map((one) => one.trim());
    expect(Object.fromEntries(columns!.map((column, at) => [column, params[at]]))).toEqual({
      guild_id: 'guild-1',
      event_type: 'ban',
      severity: 'high',
      actor_type: 'ai',
      actor_id: 'bot-1',
      actor_label: 'Exemplar',
      target_user_id: 'user-1',
      target_username: 'ann',
      channel_id: 'channel-1',
      action: 'ban',
      reason: 'spam',
      ai_reasoning: 'the same link ten times',
      ai_rule: 'no advertising',
      metadata: '{"messages":10}',
    });
  });

  it('is of a human and of no weight unless something else is said', async () => {
    expect(await log.record({ eventType: 'kick' })).toBe(true);

    expect(db.query.mock.calls[0][1]).toEqual([
      null, 'kick', 'info', 'human', null, null, null, null, null, null, null, null, null, '{}',
    ]);
  });

  // The action it is about has been taken already.
  it('never breaks the action: it says no, without a database or when that fails', async () => {
    db.query.mockRejectedValue(new Error('disk full'));
    expect(await log.record({ eventType: 'kick' })).toBe(false);

    db.isAvailable.mockReturnValue(false);
    db.query.mockClear();
    expect(await log.record({ eventType: 'kick' })).toBe(false);
    expect(db.query).not.toHaveBeenCalled();
  });
});

describe('a page of events', () => {
  const row = { id: '41', event_type: 'ban' };

  const answers = (count: string | null) =>
    db.query.mockImplementation(async (sql: string) =>
      sql.startsWith('SELECT COUNT') ? { rows: count === null ? [] : [{ count }] } : { rows: [row] }
    );

  it('has its rows and how many there are in all, by the same filters', async () => {
    answers('1234');

    const page = await log.query({ eventType: 'ban', targetUserId: 'user-1', limit: 20, offset: 40 });

    expect(page).toEqual({ rows: [row], total: 1234 });
    const [[count, countParams], [rows, rowParams]] = db.query.mock.calls;
    const where = 'WHERE target_user_id = $1 AND event_type = $2';
    expect(count).toMatch(/FROM moderation_logs WHERE/);
    expect(count).toContain(where);
    expect(countParams).toEqual(['user-1', 'ban']);
    expect(rows).toContain(where);
    expect(rows).toMatch(/ORDER BY created_at DESC, id DESC\s+LIMIT \$3 OFFSET \$4$/);
    expect(rowParams).toEqual(['user-1', 'ban', 20, 40]);
  });

  it('is the first one, of fifty rows, when nothing else is asked for', async () => {
    answers('1');

    await log.query({});

    expect(db.query.mock.calls[1][0]).toMatch(/LIMIT \$1 OFFSET \$2$/);
    expect(db.query.mock.calls[1][1]).toEqual([50, 0]);
  });

  it('never begins before the first row, nor between two', async () => {
    answers('1');

    await log.query({ offset: -5 });
    expect(db.query.mock.lastCall?.[1]).toEqual([50, 0]);
    await log.query({ offset: 7.9 });
    expect(db.query.mock.lastCall?.[1]).toEqual([50, 7]);
  });

  it('is of nothing when the database counts nothing', async () => {
    answers(null);

    expect((await log.query({})).total).toBe(0);
  });

  // An empty page would say that nothing has happened.
  it('throws when the database does not answer', async () => {
    db.query.mockRejectedValue(new Error('Connection terminated unexpectedly'));

    await expect(log.query({})).rejects.toThrow('Connection terminated');
  });
});

describe('one event', () => {
  it('is found by its number, or is not there', async () => {
    db.query.mockResolvedValueOnce({ rows: [{ id: '41' }] });

    expect(await log.getById('41')).toEqual({ id: '41' });
    expect(db.query).toHaveBeenCalledWith('SELECT * FROM moderation_logs WHERE id = $1', ['41']);
    expect(await log.getById('42')).toBeNull();
  });
});

describe('the numbers of the overview', () => {
  it('are numbers, where the database counts in text, and about the days that were asked for', async () => {
    db.query.mockImplementation(async (sql: string) => {
      if (sql.includes('event_type AS key')) {
        return { rows: [{ key: 'ban', count: '2' }, { key: 'warn', count: '10' }] };
      }
      if (sql.includes('actor_type AS key')) return { rows: [{ key: 'ai', count: '12' }] };
      if (sql.includes('severity AS key')) return { rows: [{ key: 'high', count: '12' }] };
      if (sql.includes('AS day')) return { rows: [{ day: '2026-12-29', count: '12' }] };
      if (sql.includes('AS user_id')) {
        return { rows: [{ user_id: 'user-1', username: null, count: '11' }] };
      }
      throw new Error(`nobody expected ${sql}`);
    });

    expect(await log.getStats(14)).toEqual({
      total: 12,
      byType: { ban: 2, warn: 10 },
      bySeverity: { high: 12 },
      byActorType: { ai: 12 },
      daily: [{ day: '2026-12-29', count: 12 }],
      topTargets: [{ userId: 'user-1', username: null, count: 11 }],
    });
    expect(db.query).toHaveBeenCalledTimes(5);
    for (const [sql, params] of db.query.mock.calls) {
      expect(sql).toContain("created_at > NOW() - ($1 || ' days')::INTERVAL");
      expect(params).toEqual([14]);
    }
  });

  it('are none for a server on which nothing has happened', async () => {
    expect(await log.getStats(7)).toEqual({
      total: 0,
      byType: {},
      bySeverity: {},
      byActorType: {},
      daily: [],
      topTargets: [],
    });
  });
});

describe('clampLimit', () => {
  it('takes a limit that is no number for none, and half a row for no row', () => {
    expect(clampLimit(Number.NaN)).toBe(50);
    expect(clampLimit(Number.POSITIVE_INFINITY)).toBe(50);
    expect(clampLimit(20.9)).toBe(20);
  });
});
