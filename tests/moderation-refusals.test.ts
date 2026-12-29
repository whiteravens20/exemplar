import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MessageFlags, PermissionFlagsBits } from 'discord.js';

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../src/db/connection.js', () => ({
  default: { isAvailable: () => false, query: vi.fn() },
}));

import configManager from '../src/config/config.js';
import banCommand from '../src/slashcommands/ban.js';
import kickCommand from '../src/slashcommands/kick.js';
import muteCommand from '../src/slashcommands/mute.js';
import unbanCommand from '../src/slashcommands/unban.js';
import unmuteCommand from '../src/slashcommands/unmute.js';
import type { SlashCommand } from '../src/types/discord.js';
import { t } from '../src/utils/i18n.js';

const MODERATOR = 'mod-1';
const TARGET = '123456789012345678';
const { BanMembers, KickMembers, ModerateMembers } = PermissionFlagsBits;
const EVERY = [BanMembers, KickMembers, ModerateMembers];

function setUp() {
  const guild = {
    id: 'guild-1',
    name: 'Server',
    ownerId: 'owner-1',
    channels: { cache: new Map() },
    members: { fetch: vi.fn() },
    bans: { remove: vi.fn().mockResolvedValue(null) },
    client: { users: { fetch: async () => ({ id: TARGET, tag: 'mallory' }) } },
  };
  const user = { id: TARGET, tag: 'mallory', createDM: async () => ({ send: vi.fn() }) };
  const member = (id: string, position: number, permissions: bigint[]) => ({
    id,
    guild,
    user,
    permissions: { has: (wanted: bigint) => permissions.includes(wanted) },
    roles: { highest: { position } },
    bannable: true,
    kickable: true,
    moderatable: true,
    communicationDisabledUntilTimestamp: Date.now() + 60_000,
    ban: vi.fn(),
    kick: vi.fn(),
    timeout: vi.fn(),
  });
  const moderator = member(MODERATOR, 5, EVERY);
  const target = member(TARGET, 1, []);
  const members = new Map([
    [MODERATOR, moderator],
    [TARGET, target],
  ]);
  guild.members.fetch.mockImplementation(async (id: string) => {
    const found = members.get(id);
    if (!found) throw new Error('Unknown Member');
    return found;
  });
  return { guild, members, member, moderator, target };
}

let server: ReturnType<typeof setUp>;

/** Runs the command as the moderator, and gives back what they were answered. */
async function run(command: SlashCommand, more: { target?: string; options?: Record<string, string> } = {}) {
  const options: Record<string, string> = { duration: '1h', user_id: TARGET, ...more.options };
  const reply = vi.fn();
  const editReply = vi.fn();
  await command.execute({
    user: { id: MODERATOR, tag: 'bob' },
    client: { guilds: { cache: new Map([['guild-1', server.guild]]) } },
    options: {
      getUser: (name: string) => (name === 'user' ? { id: more.target ?? TARGET } : null),
      getString: (name: string) => options[name] ?? null,
    },
    reply,
    editReply,
    deferReply: vi.fn(),
  } as never);
  return { reply, editReply };
}

const done = () => [
  ...server.target.ban.mock.calls,
  ...server.target.kick.mock.calls,
  ...server.target.timeout.mock.calls,
  ...server.guild.bans.remove.mock.calls,
];

async function refused(command: SlashCommand, more?: Parameters<typeof run>[1]) {
  const { reply, editReply } = await run(command, more);
  expect(reply).toHaveBeenCalledTimes(1);
  expect(reply.mock.calls[0][0].flags).toBe(MessageFlags.Ephemeral);
  expect(editReply).not.toHaveBeenCalled();
  expect(done()).toEqual([]);
  return reply.mock.calls[0][0].content;
}

beforeEach(() => {
  configManager.config.discord.serverId = 'guild-1';
  server = setUp();
});

const commands: Array<[name: string, command: SlashCommand, permission: bigint]> = [
  ['/ban', banCommand, BanMembers],
  ['/kick', kickCommand, KickMembers],
  ['/mute', muteCommand, ModerateMembers],
  ['/unmute', unmuteCommand, ModerateMembers],
  ['/unban', unbanCommand, BanMembers],
];

describe.each(commands)('%s is refused', (_name, command, permission) => {
  it('to somebody who has every permission but the one it takes', async () => {
    server.moderator.permissions.has = (wanted) => wanted !== permission;

    expect(await refused(command)).toBe(t('errors.missingPermission'));
  });

  it('to somebody who is not on the server', async () => {
    server.members.delete(MODERATOR);

    expect(await refused(command)).toBe(t('errors.notAMember'));
  });

  it('while the bot does not see the server', async () => {
    configManager.config.discord.serverId = 'guild-2';

    expect(await refused(command)).toBe(t('errors.guildUnavailable'));
  });
});

describe.each(commands.slice(0, 4))('%s is refused about', (_name, command) => {
  it('somebody who has left', async () => {
    server.members.delete(TARGET);

    expect(await refused(command)).toBe(t('errors.targetNotAMember'));
  });

  it('oneself', async () => {
    expect(await refused(command, { target: MODERATOR })).toBe(t('moderation.errors.selfAction'));
  });

  it('the owner of the server, who may hold no role at all', async () => {
    server.guild.ownerId = TARGET;
    server.target.roles.highest.position = 0;

    expect(await refused(command)).toBe(t('moderation.errors.ownerAction'));
  });

  it.each([5, 6])('a member whose highest role stands at %i, and their own at 5', async (position) => {
    server.target.roles.highest.position = position;

    expect(await refused(command)).toBe(t('moderation.errors.hierarchy'));
  });
});

describe('the owner of the server', () => {
  it('may act on everybody, whatever their roles', async () => {
    server.guild.ownerId = MODERATOR;
    server.moderator.roles.highest.position = 0;
    server.target.roles.highest.position = 9;

    await run(kickCommand);

    expect(server.target.kick).toHaveBeenCalledTimes(1);
  });
});

describe('/unban', () => {
  it.each(['mallory', '1234567890123456', '123456789012345678901', `<@${TARGET}>`, ''])(
    'takes no "%s" for an ID',
    async (id) => {
      expect(await refused(unbanCommand, { options: { user_id: id } })).toBe(
        t('commands.unban.invalidId')
      );
    }
  );

  it('takes an ID with the blanks it was pasted with', async () => {
    await run(unbanCommand, { options: { user_id: ` ${TARGET}\n` } });

    expect(server.guild.bans.remove).toHaveBeenCalledWith(TARGET, expect.any(String));
  });
});

describe('a reason nobody gave', () => {
  it.each<[string, SlashCommand, () => unknown]>([
    ['/ban', banCommand, () => server.target.ban.mock.calls[0][0].reason],
    ['/kick', kickCommand, () => server.target.kick.mock.calls[0][0]],
    ['/mute', muteCommand, () => server.target.timeout.mock.calls[0][1]],
  ])('is said to be missing where %s writes it down', async (_name, command, written) => {
    await run(command);
    expect(written()).toBe(t('moderation.noReason'));

    server = setUp();
    await run(command, { options: { reason: 'raid' } });
    expect(written()).toBe('raid');
  });
});
