import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Collection, MessageFlags } from 'discord.js';

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../src/db/connection.js', () => ({ default: { isAvailable: vi.fn() } }));
vi.mock('../src/db/repositories/conversation-repository.js', () => ({
  default: { flushAll: vi.fn(), flushUserConversations: vi.fn() },
}));
vi.mock('../src/db/repositories/analytics-repository.js', () => ({
  default: { logCommand: vi.fn(), getGlobalStats: vi.fn() },
}));
vi.mock('../src/utils/admin-log.js', () => ({ logDatabaseFlush: vi.fn() }));

import configManager from '../src/config/config.js';
import db from '../src/db/connection.js';
import analyticsRepo from '../src/db/repositories/analytics-repository.js';
import conversationRepo from '../src/db/repositories/conversation-repository.js';
import flushdb from '../src/slashcommands/flushdb.js';
import flushmemory from '../src/slashcommands/flushmemory.js';
import stats from '../src/slashcommands/stats.js';
import type { SlashCommand } from '../src/types/discord.js';
import { logDatabaseFlush } from '../src/utils/admin-log.js';
import { t } from '../src/utils/i18n.js';
import { formatStatsEmbed } from '../src/utils/stats-embed.js';

const USER = { id: 'user-1', username: 'ann', tag: 'ann' };
const conversations = vi.mocked(conversationRepo);
const analytics = vi.mocked(analyticsRepo);

/** What the user holds on the server; null when they are not on it. */
let permissions: string[] | null;
let roles: string[];
let guild: object;

/**
 * Runs a command in a DM with the bot, where there is no server but the configured one, and
 * gives back the one answer the user reads, whether it came at once or after "is thinking".
 */
async function run(command: SlashCommand, options: { confirm?: boolean; days?: number } = {}) {
  const answer = vi.fn();
  guild = {
    id: 'guild-1',
    members: {
      fetch: async () => {
        if (!permissions) throw new Error('Unknown Member');
        return {
          permissions: { has: (wanted: string) => permissions?.includes(wanted) },
          roles: { cache: new Collection(roles.map((id) => [id, { id }])) },
        };
      },
    },
  };
  await command.execute({
    user: USER,
    client: { guilds: { cache: new Map([['guild-1', guild]]) } },
    options: {
      getBoolean: (name: string) => (name === 'confirm' ? (options.confirm ?? false) : null),
      getInteger: (name: string) => (name === 'days' ? (options.days ?? null) : null),
    },
    reply: answer,
    deferReply: vi.fn(),
    editReply: answer,
  } as never);
  expect(answer).toHaveBeenCalledTimes(1);
  return answer.mock.calls[0][0];
}

const quietly = (content: string) => ({ content, flags: MessageFlags.Ephemeral });

beforeEach(() => {
  vi.resetAllMocks();
  permissions = ['Administrator'];
  roles = [];
  configManager.config.discord.serverId = 'guild-1';
  configManager.config.moderation.allowedRoles = [];
  vi.mocked(db.isAvailable).mockReturnValue(true);
  analytics.logCommand.mockResolvedValue(true);
});

describe('/flushdb', () => {
  it('clears everything, says how much it was, and tells the event log of the server', async () => {
    conversations.flushAll.mockResolvedValue(12);

    expect(await run(flushdb, { confirm: true })).toEqual({
      content: t('commands.flushdb.done', { count: 12 }),
    });
    expect(logDatabaseFlush).toHaveBeenCalledWith(guild, USER, 12);
  });

  it('is done as well when there was nothing to clear', async () => {
    conversations.flushAll.mockResolvedValue(0);

    expect(await run(flushdb, { confirm: true })).toEqual({
      content: t('commands.flushdb.done', { count: 0 }),
    });
  });

  it('is done although it cannot be counted among the commands', async () => {
    conversations.flushAll.mockResolvedValue(12);
    analytics.logCommand.mockRejectedValue(new Error('no'));

    await run(flushdb, { confirm: true });

    expect(logDatabaseFlush).toHaveBeenCalledTimes(1);
  });

  it.each<[string, () => void, boolean, string]>([
    ['of a member who is no moderator', () => (permissions = ['ManageRoles']), true, 'errors.adminOnly'],
    ['of somebody who is not on the server', () => (permissions = null), true, 'errors.adminOnly'],
    [
      'without a database',
      () => vi.mocked(db.isAvailable).mockReturnValue(false),
      true,
      'commands.flushdb.databaseUnavailable',
    ],
    ['that was not confirmed', () => undefined, false, 'commands.flushdb.confirmPrompt'],
  ])('clears nothing at the wish %s', async (_whose, happen, confirm, told) => {
    happen();

    expect(await run(flushdb, { confirm })).toEqual(quietly(t(told as never)));
    expect(conversations.flushAll).not.toHaveBeenCalled();
    expect(logDatabaseFlush).not.toHaveBeenCalled();
  });

  it('says so when it could not be done, and logs nothing', async () => {
    conversations.flushAll.mockResolvedValue(null);

    expect((await run(flushdb, { confirm: true })).content).toBe(t('errors.operationFailed'));
    expect(logDatabaseFlush).not.toHaveBeenCalled();
  });
});

describe('/flushmemory', () => {
  it('clears what the bot remembers of the one who asks', async () => {
    permissions = [];
    conversations.flushUserConversations.mockResolvedValue(3);

    expect(await run(flushmemory)).toEqual({
      content: t('commands.flushmemory.done', { count: 3 }),
    });
    expect(conversations.flushUserConversations).toHaveBeenCalledWith('user-1');
  });

  it('is done although it cannot be counted among the commands', async () => {
    conversations.flushUserConversations.mockResolvedValue(0);
    analytics.logCommand.mockRejectedValue(new Error('no'));

    expect(await run(flushmemory)).toEqual({
      content: t('commands.flushmemory.done', { count: 0 }),
    });
  });

  it('is only for the roles that may use the assistant, where some are set', async () => {
    configManager.config.moderation.allowedRoles = ['role-ai'];
    conversations.flushUserConversations.mockResolvedValue(3);

    const refusal = quietly(configManager.config.bot.restrictedResponse);
    expect(await run(flushmemory)).toEqual(refusal);
    permissions = null;
    expect(await run(flushmemory)).toEqual(refusal);
    expect(conversations.flushUserConversations).not.toHaveBeenCalled();

    permissions = [];
    roles = ['role-ai'];
    expect(await run(flushmemory)).toEqual({ content: t('commands.flushmemory.done', { count: 3 }) });
  });

  it('does not say "done" when it could not be', async () => {
    conversations.flushUserConversations.mockResolvedValue(null);

    expect((await run(flushmemory)).content).toBe(t('commands.flushmemory.failed'));
  });
});

describe('/stats', () => {
  const numbers = { total_messages: '12', unique_users: '3', avg_response_time_ms: '800.5' };

  it('shows the numbers of the days that were asked for, a week by itself', async () => {
    analytics.getGlobalStats.mockResolvedValue(numbers);

    const shown = await run(stats, { days: 30 });
    expect(analytics.getGlobalStats).toHaveBeenLastCalledWith(30);
    expect(shown.embeds[0].data).toMatchObject({
      title: formatStatsEmbed(numbers as never, 30).data.title,
      fields: formatStatsEmbed(numbers as never, 30).data.fields,
    });
    expect(shown.flags).toBeUndefined();

    await run(stats);
    expect(analytics.getGlobalStats).toHaveBeenLastCalledWith(7);
  });

  it('shows them although it cannot be counted among the commands', async () => {
    analytics.getGlobalStats.mockResolvedValue(numbers);
    analytics.logCommand.mockRejectedValue(new Error('no'));

    expect((await run(stats)).embeds).toHaveLength(1);
  });

  it.each<[string, () => void, string]>([
    ['to a member who is no moderator', () => (permissions = []), 'errors.adminOnly'],
    [
      'without a database',
      () => vi.mocked(db.isAvailable).mockReturnValue(false),
      'commands.stats.databaseUnavailable',
    ],
  ])('shows no numbers %s', async (_why, happen, told) => {
    happen();

    expect(await run(stats)).toEqual(quietly(t(told as never)));
    expect(analytics.getGlobalStats).not.toHaveBeenCalled();
  });

  it('says so when the numbers could not be read', async () => {
    analytics.getGlobalStats.mockResolvedValue(null);

    expect((await run(stats)).content).toBe(t('commands.stats.fetchFailed'));
  });

  it('is asked for between one day and ninety', () => {
    expect(stats.data.toJSON().options).toEqual([
      expect.objectContaining({ name: 'days', required: false, min_value: 1, max_value: 90 }),
    ]);
  });
});

describe('what /stats counts among the commands', () => {
  it.each([
    ['flushdb', flushdb, true],
    ['flushmemory', flushmemory, false],
    ['stats', stats, true],
  ])('is /%s, once it has done its work', async (name, command, forAdmins) => {
    conversations.flushAll.mockResolvedValueOnce(null).mockResolvedValueOnce(1);
    conversations.flushUserConversations.mockResolvedValueOnce(null).mockResolvedValueOnce(1);
    analytics.getGlobalStats.mockResolvedValueOnce(null).mockResolvedValueOnce({} as never);

    await run(command, { confirm: true });
    expect(analytics.logCommand).not.toHaveBeenCalled();

    await run(command, { confirm: true });
    expect(analytics.logCommand).toHaveBeenCalledExactlyOnceWith(
      'user-1',
      'ann',
      name,
      forAdmins,
      true
    );
  });
});
