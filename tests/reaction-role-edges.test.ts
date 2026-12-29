import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../src/db/connection.js', () => ({
  default: { isAvailable: () => true, query: vi.fn() },
}));
vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
// What reaches the staff log is tested with it.
vi.mock('../src/utils/admin-log.js', () => ({
  logReactionRole: vi.fn(),
  logReactionRoleFailure: vi.fn(),
  logBindingsForgotten: vi.fn(),
}));

import configManager from '../src/config/config.js';
import bindingsTable from '../src/db/repositories/reaction-role-repository.js';
import type { ReactionRoleRow } from '../src/types/database.js';
import { logBindingsForgotten } from '../src/utils/admin-log.js';
import { t } from '../src/utils/i18n.js';
import logger from '../src/utils/logger.js';
import reactionRoles from '../src/utils/reaction-role-manager.js';

const row = (id: number, more: Partial<ReactionRoleRow> = {}): ReactionRoleRow => ({
  id,
  guild_id: 'guild-1',
  channel_id: 'channel-1',
  message_id: `message-${id}`,
  emoji_key: '👍',
  emoji_display: '👍',
  role_id: 'role-1',
  command: null,
  created_by: 'admin',
  created_at: new Date(),
  ...more,
});

function setUp() {
  const member = {
    id: 'user-1',
    user: { bot: false },
    roles: { cache: new Set<string>(), add: vi.fn(), remove: vi.fn() },
  };
  const bot = { permissions: { has: () => true }, roles: { highest: { position: 10 } } };
  const guild = {
    id: 'guild-1',
    roles: { cache: new Map<string, unknown>() },
    members: {
      me: bot as typeof bot | null,
      fetch: vi.fn(async () => member),
      fetchMe: vi.fn(async () => bot),
    },
    channels: { fetch: vi.fn() },
  };
  guild.roles.cache.set('role-1', { id: 'role-1', position: 1, guild, managed: false });
  const messages = { fetch: vi.fn() };
  guild.channels.fetch.mockResolvedValue({ isTextBased: () => true, messages });
  const guilds = new Map([['guild-1', guild]]);
  const client = { user: { id: 'bot-1' }, guilds: { cache: guilds } };

  const react = (emoji: object = { id: null, name: '👍' }, change: 'add' | 'remove' = 'add') =>
    reactionRoles.handleReaction(
      { client, message: { id: 'message-1', guildId: 'guild-1' }, emoji } as never,
      { id: 'user-1' } as never,
      change
    );
  return { client: client as never, guild, guilds, member, react };
}

let server: ReturnType<typeof setUp>;

beforeEach(async () => {
  vi.resetAllMocks();
  configManager.config.discord.serverId = 'guild-1';
  server = setUp();
  vi.spyOn(bindingsTable, 'findAll').mockResolvedValue([row(1)]);
  vi.spyOn(bindingsTable, 'deleteByMessages').mockResolvedValue(undefined as never);
  vi.spyOn(bindingsTable, 'delete').mockResolvedValue(null);
  await reactionRoles.load(server.client);
  vi.mocked(logger.info).mockClear();
});
afterEach(() => vi.restoreAllMocks());

describe('the bindings at the start', () => {
  it('are not read for a server the bot is not in', async () => {
    server.guilds.clear();
    vi.mocked(bindingsTable.findAll).mockClear();

    await reactionRoles.load(server.client);

    expect(bindingsTable.findAll).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      'Reaction roles not loaded: configured server unavailable'
    );
    // Those it has stay in use.
    expect(reactionRoles.bindings()).toHaveLength(1);
  });

  it.each([
    ['is gone', null],
    ['is no longer one for messages', { isTextBased: () => false }],
  ])('are dropped when their channel %s', async (_title, channel) => {
    server.guild.channels.fetch.mockResolvedValue(channel);

    await reactionRoles.load(server.client);

    expect(reactionRoles.bindings()).toEqual([]);
    expect(bindingsTable.deleteByMessages).toHaveBeenCalledExactlyOnceWith(['message-1']);
    expect(logBindingsForgotten).toHaveBeenCalledExactlyOnceWith(
      server.guild,
      [expect.objectContaining({ id: 1 })],
      'messageDeletedOffline'
    );
  });
});

describe('a binding', () => {
  it('is found by its number', () => {
    expect(reactionRoles.binding(1)).toMatchObject({ id: 1, role_id: 'role-1' });
    expect(reactionRoles.binding(2)).toBeUndefined();
  });

  it('that is there already is not added again', async () => {
    vi.spyOn(bindingsTable, 'create').mockResolvedValue(null);

    expect(await reactionRoles.bind({} as never)).toBeNull();

    expect(reactionRoles.bindings()).toHaveLength(1);
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('that somebody else removed from the database goes from memory, too', async () => {
    expect(await reactionRoles.unbind(1, 'admin')).toBeNull();

    expect(reactionRoles.bindings()).toEqual([]);
    expect(logger.info).not.toHaveBeenCalled();
  });
});

describe('a reaction', () => {
  it('leaves in the audit log of the server why the bot changed a role', async () => {
    const role = server.guild.roles.cache.get('role-1');

    await server.react();
    expect(server.member.roles.add).toHaveBeenCalledExactlyOnceWith(
      role,
      t('reactionRoles.auditGrant', { emoji: '👍' })
    );

    server.member.roles.cache.add('role-1');
    await server.react({ id: null, name: '👍' }, 'remove');
    expect(server.member.roles.remove).toHaveBeenCalledExactlyOnceWith(
      role,
      t('reactionRoles.auditRevoke', { emoji: '👍' })
    );
  });

  it('with an emoji Discord does not name does nothing', async () => {
    await server.react({ id: null, name: null });

    expect(server.guild.members.fetch).not.toHaveBeenCalled();
  });

  it('of one who has left meanwhile does nothing', async () => {
    server.guild.members.fetch.mockRejectedValue(new Error('Unknown Member'));

    await server.react();

    expect(server.member.roles.add).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('gives no role by a binding removed while it waited for its turn', async () => {
    let leave = (_error: Error) => {};
    server.guild.members.fetch.mockReturnValueOnce(
      new Promise<never>((_resolve, reject) => (leave = reject))
    );
    const waiting = [server.react(), server.react()];
    await vi.waitFor(() => expect(server.guild.members.fetch).toHaveBeenCalledTimes(1));

    await reactionRoles.unbind(1, 'admin');
    leave(new Error('Unknown Member'));
    await Promise.all(waiting);

    // The second one does not even ask Discord for the member any more.
    expect(server.guild.members.fetch).toHaveBeenCalledTimes(1);
    expect(server.member.roles.add).not.toHaveBeenCalled();
  });

  it('has the bot ask who it is itself, when it does not know yet', async () => {
    server.guild.members.me = null;

    await server.react();

    expect(server.guild.members.fetchMe).toHaveBeenCalledTimes(1);
    expect(server.member.roles.add).toHaveBeenCalledTimes(1);
  });

  it('that fails is written down, and the next one is dealt with', async () => {
    server.guild.members.me = null;
    server.guild.members.fetchMe.mockRejectedValueOnce(new Error('Service Unavailable'));

    await server.react();
    expect(logger.error).toHaveBeenCalledExactlyOnceWith('Reaction role handling failed', {
      userId: 'user-1',
      messageId: 'message-1',
      error: 'Service Unavailable',
    });
    expect(server.member.roles.add).not.toHaveBeenCalled();

    await server.react();
    expect(server.member.roles.add).toHaveBeenCalledTimes(1);
  });
});
