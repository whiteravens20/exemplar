import { ChannelType } from 'discord.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../src/db/connection.js', () => ({
  default: {
    isAvailable: () => true,
    query: vi.fn(async () => ({ rows: [{ count: 1 }], rowCount: 1 })),
  },
}));

import configManager from '../src/config/config.js';
import banCommand from '../src/slashcommands/ban.js';
import kickCommand from '../src/slashcommands/kick.js';
import muteCommand from '../src/slashcommands/mute.js';
import unbanCommand from '../src/slashcommands/unban.js';
import unmuteCommand from '../src/slashcommands/unmute.js';
import warnCommand from '../src/slashcommands/warn.js';
import type { SlashCommand } from '../src/types/discord.js';
import { t } from '../src/utils/i18n.js';

const SECOND = 1000;
const USER = '123456789012345678';

interface Answer {
  content?: string;
  embeds?: Array<{ data: { title: string } }>;
}

/** A server whose mod-log channel takes `wait` for an entry, with one member. */
function setup(wait: number) {
  const send = vi.fn(() => new Promise((resolve) => setTimeout(resolve, wait)));
  const user = {
    id: USER,
    tag: 'mallory',
    username: 'mallory',
    createDM: async () => ({ send: async () => undefined }),
  };
  const members = new Map<string, unknown>();
  const guild = {
    id: 'guild-1',
    name: 'Server',
    ownerId: 'owner-1',
    channels: { cache: new Map([['modlog-1', { type: ChannelType.GuildText, send }]]) },
    members: { fetch: async (id: string) => members.get(id) },
    bans: { remove: vi.fn().mockResolvedValue(null) },
    client: { users: { fetch: async () => user } },
  };
  members.set('mod-1', {
    id: 'mod-1',
    guild,
    permissions: { has: () => true },
    roles: { highest: { position: 5 } },
  });
  const member = {
    id: USER,
    guild,
    user,
    roles: { highest: { position: 1 } },
    bannable: true,
    kickable: true,
    moderatable: true,
    communicationDisabledUntilTimestamp: null as number | null,
    ban: vi.fn().mockResolvedValue(undefined),
    kick: vi.fn().mockResolvedValue(undefined),
    timeout: vi.fn().mockResolvedValue(undefined),
  };
  members.set(USER, member);
  return { guild, member, user };
}

/** Run a command as Discord does: a first answer within three seconds, edits after it. */
async function run(
  command: SlashCommand,
  { guild, user }: ReturnType<typeof setup>,
  options: Record<string, string>
): Promise<Answer> {
  const asked = Date.now();
  const answers: Answer[] = [];
  let answered = false;
  const first = () => {
    if (Date.now() - asked > 3 * SECOND) throw new Error('Unknown interaction');
    answered = true;
  };
  const done = command.execute({
    user: { id: 'mod-1', tag: 'bob' },
    client: { guilds: { cache: new Map([['guild-1', guild]]) } },
    options: { getUser: () => user, getString: (name: string) => options[name] ?? null },
    deferReply: async () => first(),
    reply: async (message: Answer) => {
      first();
      answers.push(message);
    },
    editReply: async (message: Answer) => {
      if (!answered) throw new Error('The reply to this interaction has not been sent or deferred.');
      answers.push(message);
    },
  } as never);
  const outcome = done.then(
    () => 'answered',
    (error: Error) => error.message
  );
  await vi.advanceTimersByTimeAsync(31 * SECOND);
  expect(await outcome).toBe('answered');
  expect(answers).toHaveLength(1);
  return answers[0];
}

beforeEach(() => {
  vi.useFakeTimers();
  configManager.config.discord.serverId = 'guild-1';
  configManager.config.moderation.modLogChannelId = 'modlog-1';
});

afterEach(() => {
  vi.useRealTimers();
});

describe('a moderation command while the staff log is busy with a raid', () => {
  // Thirty joins are being logged there, and Discord takes them one a second.
  it.each<[string, SlashCommand, Record<string, string>, string]>([
    ['/ban', banCommand, { reason: 'raid' }, t('moderation.ban.done')],
    ['/kick', kickCommand, { reason: 'raid' }, t('moderation.kick.done')],
    ['/mute', muteCommand, { duration: '1h', reason: 'raid' }, t('moderation.mute.done')],
    ['/unmute', unmuteCommand, {}, t('moderation.unmute.done')],
    ['/unban', unbanCommand, { user_id: USER }, t('moderation.unban.done')],
    ['/warn', warnCommand, { reason: 'raid' }, t('moderation.warn.done')],
  ])('%s tells the moderator what was done', async (name, command, options, done) => {
    const server = setup(30 * SECOND);
    if (name === '/unmute') {
      server.member.communicationDisabledUntilTimestamp = Date.now() + 60 * 60 * SECOND;
    }

    const answer = await run(command, server, options);

    expect(answer.embeds?.[0].data.title).toBe(`✅ ${done}`);
  });
});

describe('a moderation command that cannot be carried out', () => {
  it('says why', async () => {
    const server = setup(0);
    server.member.bannable = false;

    expect(await run(banCommand, server, { reason: 'raid' })).toEqual({
      content: t('moderation.ban.cannot'),
    });
  });

  it('does not take 0s for a duration', async () => {
    const server = setup(0);

    const answer = await run(muteCommand, server, { duration: '0s' });

    expect(answer.content).toBe(t('commands.mute.invalidDuration'));
    expect(server.member.timeout).not.toHaveBeenCalled();
  });
});
