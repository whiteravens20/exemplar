import { embedLength } from 'discord.js';
import { describe, it, expect, vi } from 'vitest';

vi.mock('../src/db/connection.js', () => ({ default: { isAvailable: () => true, query: vi.fn() } }));
vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import configManager from '../src/config/config.js';
import warningRepo from '../src/db/repositories/warning-repository.js';
import warningsCommand from '../src/slashcommands/warnings.js';
import { t } from '../src/utils/i18n.js';

const DAY = 24 * 60 * 60 * 1000;

describe('/warnings with long reasons', () => {
  it('shows as many as Discord takes, and says of how many', async () => {
    configManager.config.discord.serverId = 'guild-1';
    const all = Array.from({ length: 25 }, (_, n) => ({
      id: n,
      reason: `Case ${n}: ${'insulted another member in #general after being asked to stop, '.repeat(4)}`,
      issued_by: 'mod-1',
      issued_by_username: 'bob',
      issued_at: new Date(Date.now() - n * DAY),
      expires_at: new Date(Date.now() + (30 - n) * DAY),
      username: `member-${n}`,
      user_discord_id: `user-${n}`,
    }));
    vi.spyOn(warningRepo, 'getAllWarnings').mockResolvedValue(all as never);
    const moderator = { id: 'mod-1', permissions: { has: () => true } };
    const guild = { members: { fetch: async () => moderator } };
    const reply = vi.fn();

    await warningsCommand.execute({
      user: { id: 'mod-1', username: 'bob' },
      client: { user: { id: 'bot-1' }, guilds: { cache: new Map([['guild-1', guild]]) } },
      options: { getUser: () => null },
      deferReply: vi.fn(),
      editReply: reply,
    } as never);

    const embed = reply.mock.calls[0][0].embeds[0].data;
    expect(embedLength(embed)).toBeLessThanOrEqual(6000);
    const shown = embed.fields.length;
    expect(shown).toBeGreaterThan(10);
    expect(embed.fields[0].name).toBe('member-0');
    expect(embed.footer?.text).toBe(t('commands.warnings.footer', { shown, total: 25 }));
  });
});
