import { describe, it, expect, vi, beforeEach } from 'vitest';

const { db } = vi.hoisted(() => ({ db: { isAvailable: vi.fn(), query: vi.fn() } }));

vi.mock('../src/db/connection.js', () => ({ default: db }));
vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import mutes from '../src/db/repositories/ai-mod-mute-repository.js';

const until = new Date('2026-12-30T12:00:00Z');

beforeEach(() => {
  vi.resetAllMocks();
  db.isAvailable.mockReturnValue(true);
  db.query.mockResolvedValue({ rows: [] });
});

describe('the mutes the bot answers for', () => {
  it('are written down with their end, which a later one replaces', async () => {
    await mutes.upsert('user-1', until);

    expect(db.query).toHaveBeenCalledWith(
      expect.stringMatching(/^INSERT INTO ai_mod_active_mutes [\s\S]+DO UPDATE SET expires_at = EXCLUDED/),
      ['user-1', until]
    );
  });

  it('are forgotten by the user they are of', async () => {
    await mutes.delete('user-1');

    expect(db.query).toHaveBeenCalledWith(
      'DELETE FROM ai_mod_active_mutes WHERE user_discord_id = $1',
      ['user-1']
    );
  });

  it('are read all at once', async () => {
    const rows = [{ user_discord_id: 'user-1', applied_at: new Date(), expires_at: until }];
    db.query.mockResolvedValue({ rows });

    expect(await mutes.findAll()).toBe(rows);
    expect(db.query.mock.calls[0][0]).toMatch(/^SELECT .+ FROM ai_mod_active_mutes$/);
  });
});

// A mute the bot does not know to be its own is never lifted by it.
describe.each<[string, () => Promise<unknown>, unknown]>([
  ['upsert', () => mutes.upsert('user-1', until), undefined],
  ['delete', () => mutes.delete('user-1'), undefined],
  ['findAll', () => mutes.findAll(), []],
])('%s without a database', (_name, ask, without) => {
  it('asks nothing when there is none', async () => {
    db.isAvailable.mockReturnValue(false);
    db.query.mockResolvedValue({ rows: [{ user_discord_id: 'user-1' }] });

    expect(await ask()).toEqual(without);
    expect(db.query).not.toHaveBeenCalled();
  });

  it('does not throw when it does not answer', async () => {
    db.query.mockRejectedValue(new Error('Connection terminated unexpectedly'));

    expect(await ask()).toEqual(without);
  });
});
