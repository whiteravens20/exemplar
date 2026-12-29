import { describe, it, expect, vi, beforeEach } from 'vitest';

const { db } = vi.hoisted(() => ({ db: { isAvailable: vi.fn(), query: vi.fn() } }));

vi.mock('../src/db/connection.js', () => ({ default: db }));
vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import warnings from '../src/db/repositories/warning-repository.js';

const ACTIVE_ONLY = 'w.expires_at > NOW()';

/** The last statement that was sent, and what was sent with it. */
const last = () => {
  const [sql, params] = db.query.mock.lastCall as [string, unknown[] | undefined];
  return { sql: sql.trim(), params };
};

beforeEach(() => {
  vi.resetAllMocks();
  db.isAvailable.mockReturnValue(true);
});

describe('adding a warning', () => {
  it('writes it down for 30 days and says how many are active then', async () => {
    db.query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ count: 3 }] });

    expect(await warnings.addWarning('user-1', 'ann', 'spam', 'mod-1')).toBe(3);

    const [insert, params] = db.query.mock.calls[0];
    expect(insert).toMatch(/^INSERT INTO warnings [\s\S]+NOW\(\) \+ INTERVAL '30 days'\)$/);
    expect(params).toEqual(['user-1', 'ann', 'spam', 'mod-1']);
    expect(last().sql).toContain(ACTIVE_ONLY);
    expect(last().params).toEqual(['user-1']);
  });
});

describe('counting warnings', () => {
  it('leaves the expired ones out where the mute depends on it', async () => {
    db.query.mockResolvedValue({ rows: [{ count: 2 }] });

    expect(await warnings.getActiveWarnings('user-1')).toBe(2);
    expect(last().sql).toContain(ACTIVE_ONLY);
    expect(last().params).toEqual(['user-1']);
  });

  it('counts every one there ever was where the ban depends on it', async () => {
    db.query.mockResolvedValue({ rows: [{ count: 9 }] });

    expect(await warnings.getTotalWarnings('user-1')).toBe(9);
    expect(last().sql).toMatch(/^SELECT COUNT\(\*\)[\s\S]+WHERE u\.discord_id = \$1$/);
    expect(last().params).toEqual(['user-1']);
  });
});

describe('reading warnings', () => {
  it('hands the model the newest ones, and no more than it asks for', async () => {
    const rows = [{ reason: 'spam', issued_at: new Date() }];
    db.query.mockResolvedValue({ rows });

    expect(await warnings.getRecentWarningSummaries('user-1', 5)).toBe(rows);
    expect(last().sql).toMatch(/ORDER BY w\.issued_at DESC\s+LIMIT \$2$/);
    expect(last().params).toEqual(['user-1', 5]);
  });

  it('knows when the count falls below the limit, and that it is not reached', async () => {
    const expires = new Date('2027-01-28T12:00:00Z');
    db.query.mockResolvedValue({ rows: [{ expires_at: expires }] });
    expect(await warnings.getOldestActiveExpiry('user-1', 3)).toBe(expires);
    expect(last().sql).toMatch(/^SELECT MIN\(expires_at\)[\s\S]+HAVING COUNT\(\*\) = \$2$/);
    expect(last().sql).toContain(ACTIVE_ONLY);
    expect(last().params).toEqual(['user-1', 3]);

    db.query.mockResolvedValue({ rows: [] });
    expect(await warnings.getOldestActiveExpiry('user-1', 3)).toBeNull();
  });

  it.each([
    ['one user', (expired?: boolean) => warnings.getWarningHistory('user-1', expired), ['user-1']],
    ['everybody', (expired?: boolean) => warnings.getAllWarnings(expired), undefined],
  ])('shows the active ones of %s, and the expired ones when they are asked for', async (_who, ask, params) => {
    const rows = [{ id: 1, reason: 'spam' }];
    db.query.mockResolvedValue({ rows });

    expect(await ask()).toBe(rows);
    expect(last().sql).toContain(ACTIVE_ONLY);
    expect(last().params).toEqual(params);

    expect(await ask(true)).toBe(rows);
    expect(last().sql).not.toContain(ACTIVE_ONLY);
    expect(last().sql).toContain('FROM warnings w');
    expect(last().params).toEqual(params);
  });

  // Zero or an empty list would say that there are no warnings.
  it.each<[string, () => Promise<unknown>]>([
    ['getActiveWarnings', () => warnings.getActiveWarnings('user-1')],
    ['getOldestActiveExpiry', () => warnings.getOldestActiveExpiry('user-1', 3)],
    ['getWarningHistory', () => warnings.getWarningHistory('user-1')],
    ['getAllWarnings', () => warnings.getAllWarnings()],
  ])('%s throws when the database does not answer', async (_name, ask) => {
    db.query.mockRejectedValue(new Error('Connection terminated unexpectedly'));

    await expect(ask()).rejects.toThrow('Connection terminated');
  });
});

describe.each<[string, () => Promise<unknown>, unknown]>([
  ['addWarning', () => warnings.addWarning('user-1', 'ann', 'spam', 'mod-1'), 0],
  // Nobody is banned on a guess.
  ['getTotalWarnings', () => warnings.getTotalWarnings('user-1'), 0],
  ['getRecentWarningSummaries', () => warnings.getRecentWarningSummaries('user-1', 5), []],
])('%s without a database', (_name, ask, without) => {
  it('asks nothing when there is none', async () => {
    db.isAvailable.mockReturnValue(false);
    db.query.mockResolvedValue({ rows: [{ count: 7 }], rowCount: 7 });

    expect(await ask()).toEqual(without);
    expect(db.query).not.toHaveBeenCalled();
  });

  it('does not throw when it does not answer', async () => {
    db.query.mockRejectedValue(new Error('Connection terminated unexpectedly'));

    expect(await ask()).toEqual(without);
  });
});
