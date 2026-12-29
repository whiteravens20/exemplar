import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Collection, MessageFlags, PermissionFlagsBits } from 'discord.js';

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../src/db/connection.js', () => ({ default: { isAvailable: vi.fn() } }));
vi.mock('../src/utils/reaction-role-manager.js', () => ({
  default: { bindings: vi.fn(), binding: vi.fn(), match: vi.fn(), bind: vi.fn(), unbind: vi.fn() },
}));
vi.mock('../src/utils/admin-log.js', () => ({ logBindingChange: vi.fn() }));

import configManager from '../src/config/config.js';
import db from '../src/db/connection.js';
import command from '../src/slashcommands/reactionrole.js';
import { logBindingChange } from '../src/utils/admin-log.js';
import { t } from '../src/utils/i18n.js';
import reactionRoles from '../src/utils/reaction-role-manager.js';
import type { ReactionRoleInput, ReactionRoleRow } from '../src/types/database.js';

const GUILD = '100000000000000001';
const CHANNEL = '200000000000000001';
const MESSAGE = '300000000000000001';
const LINK = `https://discord.com/channels/${GUILD}/${CHANNEL}/${MESSAGE}`;
const GAMER = '400000000000000001';
const ADMIN = { id: 'admin-1', tag: 'admin' };

const bindings = vi.mocked(reactionRoles);

/** Somebody on the server whose highest role stands at `position`. */
const member = (id: string, position: number, ...permissions: bigint[]) => ({
  id,
  permissions: { has: (wanted: bigint) => permissions.includes(wanted) },
  roles: { highest: { position } },
});

function setUp() {
  const guild = {
    id: GUILD,
    ownerId: 'owner-1',
    client: { user: { id: 'bot-1' } },
    roles: { cache: new Collection<string, object>() },
    members: {
      me: member('bot-1', 50, PermissionFlagsBits.ManageRoles) as ReturnType<typeof member> | null,
      fetchMe: vi.fn(async () => member('bot-1', 50, PermissionFlagsBits.ManageRoles)),
      fetch: vi.fn(async (id: string) => member(id, 40, PermissionFlagsBits.ManageRoles)),
    },
    channels: { fetch: vi.fn() },
  };
  const role = (id: string, name: string, position: number, managed = false) =>
    guild.roles.cache.set(id, { id, name, position, managed, guild });
  role(GUILD, '@everyone', 0);
  role(GAMER, 'Gamer', 10);
  role('400000000000000002', 'Music Bot', 11, true);
  role('400000000000000003', 'Moderator', 45);

  const ownReaction = {
    emoji: { id: null, name: '👍' },
    users: { remove: vi.fn(async (_userId: string) => undefined) },
  };
  const message = {
    id: MESSAGE,
    channelId: CHANNEL,
    url: LINK,
    react: vi.fn(async (emoji: string) => ({
      emoji: { id: null as string | null, name: emoji, toString: () => emoji },
    })),
    reactions: { cache: new Collection([['👍', ownReaction]]) },
  };
  const channel = {
    isTextBased: () => true,
    messages: { fetch: vi.fn(async (_id: string) => message) },
  };
  guild.channels.fetch.mockResolvedValue(channel);
  return { guild, role, message, channel, ownReaction };
}

let server: ReturnType<typeof setUp>;

const client = () => ({ user: { id: 'bot-1' }, guilds: { cache: new Map([[GUILD, server.guild]]) } });

/** Runs `/reactionrole <subcommand>` and gives back what was answered. */
async function run(
  subcommand: string,
  options: Record<string, string | number | null>,
  editReply = vi.fn()
) {
  const interaction = {
    user: ADMIN,
    client: client(),
    options: {
      getSubcommand: () => subcommand,
      getString: (name: string) => options[name] ?? null,
      getInteger: (name: string) => options[name],
    },
    reply: vi.fn(),
    deferReply: vi.fn(),
    editReply,
  };
  await command.execute(interaction as never);
  return interaction;
}

const add = (options: Record<string, string | null>) =>
  run('add', { message: LINK, emoji: '👍', role: GAMER, command: null, ...options });

const row = (more: Partial<ReactionRoleRow> = {}): ReactionRoleRow => ({
  id: 5,
  guild_id: GUILD,
  channel_id: CHANNEL,
  message_id: MESSAGE,
  emoji_key: '👍',
  emoji_display: '👍',
  role_id: GAMER,
  command: null,
  created_by: ADMIN.id,
  created_at: new Date('2026-12-29T12:00:00Z'),
  ...more,
});

beforeEach(() => {
  vi.clearAllMocks();
  configManager.config.discord.serverId = GUILD;
  vi.mocked(db.isAvailable).mockReturnValue(true);
  server = setUp();
  bindings.bind.mockImplementation(async (input: ReactionRoleInput) => row(input));
  bindings.bindings.mockReturnValue([]);
  bindings.match.mockReturnValue([]);
});

describe('/reactionrole add', () => {
  it('reacts to the message, binds the role and tells the event log', async () => {
    const { reply, deferReply, editReply } = await add({});

    expect(server.guild.channels.fetch).toHaveBeenCalledWith(CHANNEL);
    expect(server.channel.messages.fetch).toHaveBeenCalledWith(MESSAGE);
    expect(server.message.react).toHaveBeenCalledWith('👍');
    expect(bindings.bind).toHaveBeenCalledWith({
      guild_id: GUILD,
      channel_id: CHANNEL,
      message_id: MESSAGE,
      emoji_key: '👍',
      emoji_display: '👍',
      role_id: GAMER,
      command: null,
      created_by: ADMIN.id,
    });
    // Discord waits three seconds for a first answer, and all of this can take longer.
    expect(deferReply.mock.invocationCallOrder[0]).toBeLessThan(
      server.message.react.mock.invocationCallOrder[0]
    );
    expect(reply).not.toHaveBeenCalled();
    expect(editReply).toHaveBeenCalledWith(
      t('commands.reactionrole.added', { id: 5, emoji: '👍', role: 'Gamer', link: LINK })
    );
    expect(logBindingChange).toHaveBeenCalledWith(
      server.guild,
      expect.objectContaining({ id: 5, role_id: GAMER }),
      ADMIN,
      'add'
    );
  });

  it('binds a command in place of a role', async () => {
    const { editReply } = await add({ role: null, command: 'rules' });

    expect(bindings.bind).toHaveBeenCalledWith(
      expect.objectContaining({ role_id: null, command: 'rules' })
    );
    expect(editReply).toHaveBeenCalledWith(
      t('commands.reactionrole.addedCommand', { id: 5, emoji: '👍', command: 'rules', link: LINK })
    );
  });

  it('keeps the emoji as reaction events will report it, not as it was typed', async () => {
    const custom = '500000000000000001';
    server.message.react.mockResolvedValue({
      emoji: { id: custom, name: 'party', toString: () => `<:party:${custom}>` },
    });
    await add({ emoji: `party:${custom}` });
    expect(bindings.bind).toHaveBeenLastCalledWith(
      expect.objectContaining({ emoji_key: custom, emoji_display: `<:party:${custom}>` })
    );

    // Without a name there is nothing better than what was typed.
    server.message.react.mockResolvedValue({ emoji: { id: null, name: '', toString: () => '❤️' } });
    await add({ emoji: '❤️' });
    expect(bindings.bind).toHaveBeenLastCalledWith(expect.objectContaining({ emoji_key: '❤' }));
  });

  it.each([
    ['its mention', `<@&${GAMER}>`],
    ['its name, however it is written', ' @gaMER'],
  ])('finds the role by %s', async (_how, role) => {
    await add({ role });

    expect(bindings.bind).toHaveBeenCalledWith(expect.objectContaining({ role_id: GAMER }));
  });

  it('takes the pair of numbers that "Copy ID" gives, which names no server', async () => {
    await add({ message: `${CHANNEL}-${MESSAGE}` });

    expect(bindings.bind).toHaveBeenCalledTimes(1);
  });

  it('asks Discord for its own roles when it does not have them', async () => {
    server.guild.members.me = null;
    server.guild.members.fetchMe.mockResolvedValue(
      member('bot-1', 5, PermissionFlagsBits.ManageRoles)
    );

    const { reply } = await add({});

    expect(reply.mock.calls[0][0].content).toBe(
      t('commands.reactionrole.roleProblem.botHierarchy', { role: 'Gamer' })
    );
  });

  const other = LINK.replace(GUILD, '100000000000000009');
  it.each<[string, Record<string, string | null>, string]>([
    ['a text that is no message', { message: 'the one above' }, t('commands.reactionrole.invalidMessage')],
    ['a message of another server', { message: other }, t('commands.reactionrole.wrongServer')],
    ['a word that is no emoji', { emoji: 'thumbs up' }, t('commands.reactionrole.invalidEmoji')],
    ['neither a role nor a command', { role: null }, t('commands.reactionrole.targetRequired')],
    ['both of them', { command: 'help' }, t('commands.reactionrole.targetRequired')],
    ['a role there is not', { role: 'Pilot' }, t('commands.reactionrole.roleNotFound')],
    ['the number of a role there is not', { role: '400000000000000009' }, t('commands.reactionrole.roleNotFound')],
    [
      'a role of an integration',
      { role: 'Music Bot' },
      t('commands.reactionrole.roleProblem.managed', { role: 'Music Bot' }),
    ],
    [
      'a role above their own',
      { role: 'Moderator' },
      t('commands.reactionrole.roleProblem.invokerHierarchy', { role: 'Moderator' }),
    ],
  ])('refuses %s, which only the administrator gets to see', async (_what, options, told) => {
    const { reply, deferReply } = await add(options);

    expect(reply).toHaveBeenCalledWith({ content: told, flags: MessageFlags.Ephemeral });
    expect(deferReply).not.toHaveBeenCalled();
    expect(server.message.react).not.toHaveBeenCalled();
    expect(bindings.bind).not.toHaveBeenCalled();
  });

  it('does not guess between two roles of one name', async () => {
    server.role('400000000000000004', 'gamer', 12);

    const { reply } = await add({ role: 'Gamer' });

    expect(reply.mock.calls[0][0].content).toBe(t('commands.reactionrole.roleNotFound'));
  });

  it.each<[string, () => void]>([
    ['the channel is gone', () => server.guild.channels.fetch.mockRejectedValue(new Error('gone'))],
    ['the channel has no messages', () => (server.channel.isTextBased = () => false)],
    ['the message is gone', () => server.channel.messages.fetch.mockRejectedValue(new Error('gone'))],
  ])('says that the message is not found when %s', async (_why, happen) => {
    happen();

    const { editReply } = await add({});

    expect(editReply).toHaveBeenCalledWith(t('commands.reactionrole.messageNotFound'));
    expect(bindings.bind).not.toHaveBeenCalled();
  });

  it('binds nothing it cannot react with, and says why', async () => {
    server.message.react.mockRejectedValue(new Error('Unknown Emoji'));

    const { editReply } = await add({});

    expect(editReply).toHaveBeenCalledWith(
      t('commands.reactionrole.emojiUnusable', { error: 'Unknown Emoji' })
    );
    expect(bindings.bind).not.toHaveBeenCalled();
  });

  it('says that a binding is there already, and logs nothing', async () => {
    bindings.bind.mockResolvedValue(null);

    const { editReply } = await add({});

    expect(editReply).toHaveBeenCalledTimes(1);
    expect(editReply).toHaveBeenCalledWith(t('commands.reactionrole.alreadyBound'));
    expect(logBindingChange).not.toHaveBeenCalled();
  });
});

describe('/reactionrole remove', () => {
  /** What the one who asked reads, whether it came at once or after "is thinking". */
  const remove = async () => {
    const { reply, editReply } = await run('remove', { id: 5 });
    const answers = [...reply.mock.calls, ...editReply.mock.calls];
    expect(answers).toHaveLength(1);
    return answers[0][0];
  };
  const unbinds = (binding: ReactionRoleRow | null) => {
    bindings.binding.mockReturnValue(row());
    bindings.unbind.mockResolvedValue(binding);
  };
  const removed = (target: string) =>
    t('commands.reactionrole.removed', { id: 5, emoji: '👍', target });

  it('takes the binding and the own reaction of the bot away', async () => {
    unbinds(row());

    const answer = await remove();

    expect(bindings.unbind).toHaveBeenCalledWith(5, ADMIN.id);
    expect(server.ownReaction.users.remove).toHaveBeenCalledWith('bot-1');
    expect(answer).toBe(removed('@Gamer'));
    expect(logBindingChange).toHaveBeenCalledWith(server.guild, row(), ADMIN, 'remove');
  });

  it('leaves the reaction where another binding still needs it', async () => {
    unbinds(row());
    bindings.match.mockReturnValue([row({ id: 6 })]);

    await remove();

    expect(bindings.match).toHaveBeenCalledWith(MESSAGE, '👍');
    expect(server.ownReaction.users.remove).not.toHaveBeenCalled();
  });

  it('takes no reaction with another emoji away', async () => {
    unbinds(row({ emoji_key: '🎮' }));

    await remove();

    expect(server.ownReaction.users.remove).not.toHaveBeenCalled();
  });

  it.each<[string, () => void]>([
    ['the reaction cannot be removed', () => server.ownReaction.users.remove.mockRejectedValue(new Error('no'))],
    ['the message is gone', () => server.channel.messages.fetch.mockRejectedValue(new Error('gone'))],
  ])('is done all the same when %s', async (_why, happen) => {
    unbinds(row());
    happen();

    expect(await remove()).toBe(removed('@Gamer'));
  });

  it.each<[string, Partial<ReactionRoleRow>, string]>([
    ['a command', { role_id: null, command: 'rules' }, '/rules'],
    ['a role that was deleted', { role_id: '499' }, `@${t('commands.reactionrole.deletedRole')}`],
    ['no role at all', { role_id: null }, `@${t('commands.reactionrole.deletedRole')}`],
  ])('names %s as what the binding was for', async (_what, more, target) => {
    unbinds(row(more));

    expect(await remove()).toBe(removed(target));
  });

  it('deletes nothing that is not a binding of this server', async () => {
    bindings.binding.mockReturnValue(undefined);

    expect(await remove()).toEqual({
      content: t('commands.reactionrole.notFound', { id: 5 }),
      flags: MessageFlags.Ephemeral,
    });
    expect(bindings.unbind).not.toHaveBeenCalled();
  });

  it('says so when somebody else was faster', async () => {
    unbinds(null);

    expect(JSON.stringify(await remove())).toContain(t('commands.reactionrole.notFound', { id: 5 }));
    expect(logBindingChange).not.toHaveBeenCalled();
  });
});

describe('what Discord is told of /reactionrole', () => {
  it('is which options it has to ask for, and which it can suggest or limit', () => {
    const subcommands = command.data.toJSON().options as unknown as Array<{
      name: string;
      options: Array<Record<string, unknown> & { name: string }>;
    }>;
    const told = Object.fromEntries(
      subcommands.map((sub) => [
        sub.name,
        Object.fromEntries(
          sub.options.map(({ name, required, autocomplete, max_length, min_value }) => [
            name,
            { required, autocomplete, max_length, min_value },
          ])
        ),
      ])
    );

    expect(told).toMatchObject({
      add: {
        message: { required: true, max_length: 200 },
        emoji: { required: true, max_length: 100 },
        role: { required: false, autocomplete: true, max_length: 100 },
        command: { required: false },
      },
      remove: { id: { required: true, autocomplete: true, min_value: 1 } },
      list: { message: { required: false, max_length: 200 } },
    });
    const commands = subcommands[0].options[3].choices as Array<{ name: string; value: string }>;
    expect(commands).toEqual([
      expect.objectContaining({ name: '/help', value: 'help' }),
      expect.objectContaining({ name: '/rules', value: 'rules' }),
    ]);
  });
});

describe('who may use /reactionrole', () => {
  const refused = async () => {
    const { reply } = await run('list', {});
    expect(reply).toHaveBeenCalledTimes(1);
    expect(reply.mock.calls[0][0].flags).toBe(MessageFlags.Ephemeral);
    expect(bindings.bindings).not.toHaveBeenCalled();
    return reply.mock.calls[0][0].content;
  };

  it('is nobody without Manage Roles', async () => {
    server.guild.members.fetch.mockResolvedValue(
      member(ADMIN.id, 40, PermissionFlagsBits.ManageMessages)
    );
    expect(await refused()).toBe(t('commands.reactionrole.missingPermission'));
  });

  it('is nobody who is not on the server', async () => {
    server.guild.members.fetch.mockRejectedValue(new Error('Unknown Member'));
    expect(await refused()).toBe(t('errors.notAMember'));
  });

  it('is nobody while there is no database to keep a binding in', async () => {
    vi.mocked(db.isAvailable).mockReturnValue(false);
    expect(await refused()).toBe(t('commands.reactionrole.databaseUnavailable'));
  });
});

describe('what /reactionrole suggests', () => {
  async function suggested(name: 'role' | 'id', value: string | number) {
    const respond = vi.fn();
    await command.autocomplete?.({
      user: ADMIN,
      client: client(),
      options: { getFocused: (whole?: boolean) => (whole ? { name, value } : value) },
      respond,
    } as never);
    expect(respond).toHaveBeenCalledTimes(1);
    return respond.mock.calls[0][0] as Array<{ name: string; value: string | number }>;
  }

  it('is nothing for those who may not use it', async () => {
    server.guild.members.fetch.mockResolvedValue(member(ADMIN.id, 40));
    bindings.bindings.mockReturnValue([row()]);

    expect(await suggested('role', '')).toEqual([]);
    expect(await suggested('id', '')).toEqual([]);
  });

  it('is the roles they may bind, the highest first', async () => {
    server.role('400000000000000005', 'Artist', 20);

    // Not @everyone, the role of an integration, or one above their own.
    expect(await suggested('role', '')).toEqual([
      { name: '@Artist', value: '400000000000000005' },
      { name: '@Gamer', value: GAMER },
    ]);
    expect(await suggested('role', ' @GAM')).toEqual([{ name: '@Gamer', value: GAMER }]);
  });

  it('asks Discord for the roles of the bot when it does not have them', async () => {
    server.guild.members.me = null;
    server.guild.members.fetchMe.mockResolvedValue(member('bot-1', 50));

    expect(await suggested('role', '')).toEqual([]);
  });

  it('is the bindings, with the name of an emoji that would not be drawn there', async () => {
    bindings.bindings.mockReturnValue([
      row(),
      row({ id: 12, emoji_display: '<a:party:500000000000000001>', role_id: null, command: 'rules' }),
    ]);

    expect(await suggested('id', '')).toEqual([
      { name: '#5 👍 → @Gamer', value: 5 },
      { name: '#12 :party: → /rules', value: 12 },
    ]);
    expect((await suggested('id', '#12')).map((choice) => choice.value)).toEqual([12]);
    expect((await suggested('id', 'gamer')).map((choice) => choice.value)).toEqual([5]);
  });

  it('is never more, and never longer, than Discord takes', async () => {
    for (let number = 0; number < 30; number += 1) {
      server.role(`41000000000000000${number}`, `${number} ${'x'.repeat(120)}`, 12);
    }
    bindings.bindings.mockReturnValue(
      Array.from({ length: 30 }, (_, number) => row({ id: number + 1, role_id: `41000000000000000${number}` }))
    );

    for (const choices of [await suggested('role', ''), await suggested('id', '')]) {
      expect(choices).toHaveLength(25);
      for (const { name } of choices) expect(name).toHaveLength(100);
    }
  });
});

describe('a changed binding of which Discord does not take the answer', () => {
  it.each([
    ['add', { message: LINK, emoji: '👍', role: GAMER, command: null }],
    ['remove', { id: 5 }],
  ])('is in the staff log all the same: %s', async (subcommand, options) => {
    bindings.binding.mockReturnValue(row());
    bindings.unbind.mockResolvedValue(row());
    const refused = vi.fn().mockRejectedValue(new Error('Service Unavailable'));

    await expect(run(subcommand, options, refused)).rejects.toThrow('Service Unavailable');

    expect(logBindingChange).toHaveBeenCalledExactlyOnceWith(
      server.guild,
      expect.objectContaining({ id: 5 }),
      ADMIN,
      subcommand
    );
  });
});
