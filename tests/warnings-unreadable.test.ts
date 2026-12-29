import { describe, it, expect, vi } from 'vitest';

vi.mock('../src/db/connection.js', () => ({
  default: {
    // As for a database that was lost while the bot runs: only a query tells.
    isAvailable: () => true,
    query: vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:5432')),
  },
}));
vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import configManager from '../src/config/config.js';
import interactionCreate from '../src/events/interactionCreate.js';
import warningsCommand from '../src/slashcommands/warnings.js';
import { t } from '../src/utils/i18n.js';

describe('/warnings while the database does not answer', () => {
  /** What a moderator reads who asks for the warnings of `asked`, or of everybody. */
  async function answer(asked: { id: string; username: string } | null): Promise<string> {
    configManager.config.discord.serverId = 'guild-1';
    const moderator = { id: 'mod-1', permissions: { has: () => true } };
    const guild = { members: { fetch: async () => moderator } };
    const reply = vi.fn().mockResolvedValue(undefined);

    const interaction = {
      isAutocomplete: () => false,
      isChatInputCommand: () => true,
      inGuild: () => false,
      commandName: 'warnings',
      user: { id: 'mod-1', username: 'bob' },
      client: {
        user: { id: 'bot-1' },
        guilds: { cache: new Map([['guild-1', guild]]) },
        commands: new Map([['warnings', warningsCommand]]),
      },
      options: { getUser: () => asked },
      deferred: false,
      deferReply: vi.fn(async () => {
        interaction.deferred = true;
      }),
      followUp: reply,
    };
    await interactionCreate.execute(interaction);
    return reply.mock.calls[0][0].content;
  }

  it('does not say that there are none', async () => {
    expect(await answer({ id: 'user-1', username: 'alice' })).toBe(t('errors.commandFailed'));
    expect(await answer(null)).toBe(t('errors.commandFailed'));
  });
});
