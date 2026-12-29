import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChannelType } from 'discord.js';

const SECOND = 1000;
/** A database that answers after five seconds: one that is busy, or one that is waited for. */
const later = <T>(value: T) =>
  new Promise<T>((resolve) => setTimeout(() => resolve(value), 5 * SECOND));

vi.mock('../src/db/connection.js', () => ({
  default: { isAvailable: () => true, query: vi.fn(), transaction: vi.fn() },
}));
vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import configManager from '../src/config/config.js';
import analytics from '../src/db/repositories/analytics-repository.js';
import conversations from '../src/db/repositories/conversation-repository.js';
import staffLog from '../src/db/repositories/moderation-log-repository.js';
import warnings from '../src/db/repositories/warning-repository.js';
import flushdb from '../src/slashcommands/flushdb.js';
import flushmemory from '../src/slashcommands/flushmemory.js';
import reactionrole from '../src/slashcommands/reactionrole.js';
import stats from '../src/slashcommands/stats.js';
import warningsCommand from '../src/slashcommands/warnings.js';
import reactionRoles from '../src/utils/reaction-role-manager.js';

const modLog = { type: ChannelType.GuildText, send: vi.fn() };
const admin = { permissions: { has: () => true }, roles: { cache: new Map() } };
const guild = {
  id: 'guild-1',
  members: { fetch: async () => admin },
  channels: { cache: new Map([['mod-log', modLog]]), fetch: async () => null },
  roles: { cache: new Map() },
};
const binding = { id: 5, role_id: 'role-1', command: null, emoji_display: '👍' } as never;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  configManager.config.discord.serverId = 'guild-1';
  configManager.config.moderation.modLogChannelId = 'mod-log';
  vi.spyOn(analytics, 'logCommand').mockResolvedValue(true);
  vi.spyOn(analytics, 'getGlobalStats').mockImplementation(() =>
    later({ total_messages: '1', unique_users: '1', avg_response_time_ms: '1' } as never)
  );
  vi.spyOn(conversations, 'flushAll').mockImplementation(() => later(5));
  vi.spyOn(conversations, 'flushUserConversations').mockImplementation(() => later(5));
  vi.spyOn(warnings, 'getAllWarnings').mockImplementation(() => later([]));
  vi.spyOn(reactionRoles, 'binding').mockReturnValue(binding);
  vi.spyOn(reactionRoles, 'unbind').mockImplementation(() => later(binding));
  vi.spyOn(staffLog, 'record').mockResolvedValue(true);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Runs a command, with Discord as it is: a first answer counts for three seconds. */
async function run(command: typeof flushdb) {
  const asked = Date.now();
  const first = vi.fn(async (_answer?: unknown) => {
    if (Date.now() - asked > 3 * SECOND) throw new Error('Unknown interaction');
  });
  const second = vi.fn();
  const outcome = command
    .execute({
      user: { id: 'admin-1', username: 'alice', tag: 'alice' },
      client: { user: { id: 'bot-1' }, guilds: { cache: new Map([['guild-1', guild]]) } },
      options: {
        getSubcommand: () => 'remove',
        getBoolean: () => true,
        getInteger: (name: string) => (name === 'id' ? 5 : null),
        getUser: () => null,
      },
      reply: first,
      deferReply: first,
      editReply: second,
      followUp: second,
    } as never)
    .then(
      () => 'answered',
      (error: Error) => error.message
    );
  await vi.advanceTimersByTimeAsync(20 * SECOND);
  return outcome;
}

describe('a command that has to wait for the database', () => {
  it.each([
    ['/flushdb', flushdb],
    ['/flushmemory', flushmemory],
    ['/stats', stats],
    ['/warnings', warningsCommand],
    ['/reactionrole remove', reactionrole],
  ])('%s gives Discord its first answer within three seconds', async (_name, command) => {
    expect(await run(command)).toBe('answered');
  });

  it('/flushdb reaches the staff log, however long it took', async () => {
    await run(flushdb);

    // What was deleted is gone by now, so this entry is all that is left to tell of it.
    expect(conversations.flushAll).toHaveBeenCalledTimes(1);
    expect(staffLog.record).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ eventType: 'data_flush', actorId: 'admin-1' })
    );
    expect(modLog.send).toHaveBeenCalledTimes(1);
  });
});
