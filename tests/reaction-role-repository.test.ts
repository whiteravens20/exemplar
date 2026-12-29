import { describe, it, expect, vi, beforeEach } from 'vitest';

const { db } = vi.hoisted(() => ({ db: { isAvailable: vi.fn(), query: vi.fn() } }));

vi.mock('../src/db/connection.js', () => ({ default: db }));
vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import reactionRoles from '../src/db/repositories/reaction-role-repository.js';
import type { ReactionRoleInput } from '../src/types/database.js';

const binding: ReactionRoleInput = {
  guild_id: 'guild-1',
  channel_id: 'channel-1',
  message_id: 'message-1',
  emoji_key: '👍',
  emoji_display: '👍',
  role_id: 'role-1',
  command: null,
  created_by: 'admin-1',
};

beforeEach(() => {
  vi.resetAllMocks();
  db.isAvailable.mockReturnValue(true);
});

describe('a binding', () => {
  it('is written down, each value in its column', async () => {
    const row = { id: 3, ...binding };
    db.query.mockResolvedValue({ rows: [row] });

    expect(await reactionRoles.create(binding)).toBe(row);

    const [sql, params] = db.query.mock.calls[0];
    const columns = (sql as string).match(/reaction_roles\s+\(([^)]+)\)/)?.[1].split(', ');
    expect(Object.fromEntries(columns!.map((column, at) => [column, params[at]]))).toEqual(binding);
  });

  it('that is there already is no error, and no second one', async () => {
    db.query.mockResolvedValue({ rows: [] });

    expect(await reactionRoles.create(binding)).toBeNull();
    expect(db.query.mock.calls[0][0]).toContain('ON CONFLICT DO NOTHING');
  });

  it('is deleted by its number, and handed back once', async () => {
    db.query.mockResolvedValueOnce({ rows: [{ id: 3 }] }).mockResolvedValueOnce({ rows: [] });

    expect(await reactionRoles.delete(3)).toEqual({ id: 3 });
    expect(await reactionRoles.delete(3)).toBeNull();
    expect(db.query).toHaveBeenLastCalledWith(
      expect.stringMatching(/^DELETE FROM reaction_roles WHERE id = \$1 RETURNING id, /),
      [3]
    );
  });

  // The command that asked for it tells the administrator.
  it('that cannot be written or deleted is an error', async () => {
    db.query.mockRejectedValue(new Error('Connection terminated unexpectedly'));

    await expect(reactionRoles.create(binding)).rejects.toThrow('Connection terminated');
    await expect(reactionRoles.delete(3)).rejects.toThrow('Connection terminated');
  });
});

describe('all bindings of a server', () => {
  it('are read in the order they were made', async () => {
    const rows = [{ id: 1 }, { id: 2 }];
    db.query.mockResolvedValue({ rows });

    expect(await reactionRoles.findAll('guild-1')).toBe(rows);
    expect(db.query).toHaveBeenCalledWith(
      expect.stringMatching(/FROM reaction_roles WHERE guild_id = \$1 ORDER BY id$/),
      ['guild-1']
    );
  });

  it('are none without a database, and an error when it does not answer', async () => {
    db.isAvailable.mockReturnValue(false);
    expect(await reactionRoles.findAll('guild-1')).toEqual([]);
    expect(db.query).not.toHaveBeenCalled();

    // An empty list would put every binding out of use.
    db.isAvailable.mockReturnValue(true);
    db.query.mockRejectedValue(new Error('Connection terminated unexpectedly'));
    await expect(reactionRoles.findAll('guild-1')).rejects.toThrow('Connection terminated');
  });
});

describe.each([
  ['messages', 'message_id', (ids: string[]) => reactionRoles.deleteByMessages(ids)],
  ['roles', 'role_id', (ids: string[]) => reactionRoles.deleteByRoles(ids)],
])('the bindings of %s that are gone', (_what, column, forget) => {
  it('are deleted all at once, and counted', async () => {
    db.query.mockResolvedValue({ rowCount: 2 });

    expect(await forget(['a', 'b'])).toBe(2);
    expect(db.query).toHaveBeenCalledWith(
      `DELETE FROM reaction_roles WHERE ${column} = ANY($1::varchar[])`,
      [['a', 'b']]
    );
    db.query.mockResolvedValue({ rowCount: null });
    expect(await forget(['a'])).toBe(0);
  });

  it('take no question when there are none, or no database', async () => {
    db.query.mockResolvedValue({ rowCount: 9 });

    expect(await forget([])).toBe(0);
    db.isAvailable.mockReturnValue(false);
    expect(await forget(['a'])).toBe(0);
    expect(db.query).not.toHaveBeenCalled();
  });

  it('stay for now when they cannot be deleted', async () => {
    db.query.mockRejectedValue(new Error('Connection terminated unexpectedly'));

    expect(await forget(['a'])).toBe(0);
  });
});
