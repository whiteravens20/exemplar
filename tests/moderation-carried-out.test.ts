import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChannelType, DiscordAPIError, EmbedBuilder, RESTJSONErrorCodes } from 'discord.js';

const { db } = vi.hoisted(() => ({ db: { isAvailable: vi.fn(), query: vi.fn() } }));

vi.mock('../src/db/connection.js', () => ({ default: db }));
vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import configManager from '../src/config/config.js';
import mutes from '../src/db/repositories/ai-mod-mute-repository.js';
import staffLog from '../src/db/repositories/moderation-log-repository.js';
import warnings from '../src/db/repositories/warning-repository.js';
import {
  applyBan,
  applyDeleteMessage,
  applyKick,
  applyTimeout,
  applyUnban,
  applyUntimeout,
  applyWarn,
  checkBasePermissions,
  fetchMember,
  formatDuration,
  type ActionResult,
  type Actor,
} from '../src/utils/moderation-actions.js';
import { t } from '../src/utils/i18n.js';
import logger from '../src/utils/logger.js';

const USER = '123456789012345678';
const MODERATOR: Actor = { id: 'mod-1', label: 'bob' };
const HOUR = 60 * 60 * 1000;
const NOW = new Date('2026-06-01T12:00:00Z');
/** As Discord shows "in an hour". */
const IN_AN_HOUR = `<t:${(NOW.getTime() + HOUR) / 1000}:R>`;

function setUp() {
  const modLog = { type: ChannelType.GuildText, send: vi.fn() };
  const guild = {
    id: 'guild-1',
    name: 'Server',
    channels: { cache: new Map<string, unknown>([['mod-log', modLog]]) },
    members: { fetch: vi.fn() },
    bans: { remove: vi.fn(), create: vi.fn() },
    client: { users: { fetch: vi.fn() } },
  };
  const dm = vi.fn();
  const user = {
    id: USER,
    tag: 'mallory',
    username: 'mallory',
    bot: false,
    createDM: vi.fn(async () => ({ send: dm })),
  };
  const member = {
    id: USER,
    user,
    guild,
    kickable: true,
    bannable: true,
    moderatable: true,
    communicationDisabledUntilTimestamp: NOW.getTime() + HOUR,
    kick: vi.fn(),
    ban: vi.fn(),
    timeout: vi.fn(),
  };
  const message = {
    id: 'message-1',
    content: 'buy now',
    channelId: 'channel-1',
    guild: guild as unknown,
    author: user,
    delete: vi.fn(),
  };
  guild.members.fetch.mockResolvedValue(member);
  guild.client.users.fetch.mockResolvedValue(user);
  return { guild, modLog, user, member, message, dm };
}

let server: ReturnType<typeof setUp>;

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  server = setUp();
  db.isAvailable.mockReturnValue(true);
  configManager.config.moderation.modLogChannelId = 'mod-log';
  configManager.config.moderation.warnMuteThreshold = 3;
  configManager.config.moderation.warnBanThreshold = 100;
  vi.spyOn(staffLog, 'record').mockResolvedValue(true);
  vi.spyOn(mutes, 'delete').mockResolvedValue(undefined);
  vi.spyOn(mutes, 'upsert').mockResolvedValue(undefined);
  vi.spyOn(warnings, 'addWarning').mockResolvedValue(1);
  vi.spyOn(warnings, 'getTotalWarnings').mockResolvedValue(1);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const field = (name: string, value: string) => ({ name: t(`moderation.fields.${name}` as never), value });
const inline = (name: string, value: string) => ({ ...field(name, value), inline: true });
const USER_FIELD = () => inline('user', `mallory (${USER})`);
const DM_FIELD = () => inline('dm', t('moderation.dmDelivered'));

/**
 * Every action: how it is carried out, what of Discord it calls and with what,
 * and what is told of it to whom.
 */
const ACTIONS = [
  {
    name: 'kick',
    carryOut: (reason = 'spam', actor = MODERATOR) =>
      applyKick(server.member as never, reason, actor),
    onDiscord: () => server.member.kick,
    calledWith: ['spam'],
    entry: { eventType: 'kick', action: 'kick', severity: 'medium' },
    color: 0xf39c12,
    dm: [],
    shown: () => [DM_FIELD()],
    mayNot: 'kickable',
  },
  {
    name: 'ban',
    carryOut: (reason = 'spam', actor = MODERATOR) =>
      applyBan(server.member as never, reason, actor),
    onDiscord: () => server.member.ban,
    calledWith: [{ reason: 'spam' }],
    entry: { eventType: 'ban', action: 'ban', severity: 'high' },
    color: 0xe74c3c,
    dm: [['duration', 'Permanent']],
    shown: () => [DM_FIELD()],
    mayNot: 'bannable',
  },
  {
    name: 'mute',
    carryOut: (reason = 'spam', actor = MODERATOR) =>
      applyTimeout(server.member as never, HOUR, reason, actor),
    onDiscord: () => server.member.timeout,
    calledWith: [HOUR, 'spam'],
    entry: {
      eventType: 'mute',
      action: 'timeout',
      severity: 'medium',
      metadata: { durationMs: HOUR },
    },
    color: 0x9b59b6,
    dm: [
      ['duration', '1h 0m'],
      ['expires', IN_AN_HOUR],
    ],
    shown: () => [inline('duration', '1h 0m'), inline('expires', IN_AN_HOUR), DM_FIELD()],
    mayNot: 'moderatable',
  },
] as const;

const embedOf = (result: ActionResult) => result.embed?.data;
const modLogEntry = () => {
  const [{ embeds }] = server.modLog.send.mock.lastCall as [{ embeds: EmbedBuilder[] }];
  expect(embeds).toHaveLength(1);
  return embeds[0].data;
};

describe.each(ACTIONS)('a $name', (action) => {
  const { name, carryOut, onDiscord, entry } = action;
  const text = (key: string, more = {}) => t(`moderation.${name}.${key}` as never, more) as string;

  it('is carried out with its reason, and answered with what was done', async () => {
    const result = await carryOut();

    expect(onDiscord()).toHaveBeenCalledExactlyOnceWith(...action.calledWith);
    expect(result.success).toBe(true);
    expect(embedOf(result)).toEqual({
      color: action.color,
      title: `✅ ${text('done')}`,
      fields: [USER_FIELD(), inline('reason', 'spam'), ...action.shown()],
      timestamp: NOW.toISOString(),
    });
  });

  it('is told to the member first, while the bot still shares a server with them', async () => {
    await carryOut();

    expect(server.dm).toHaveBeenCalledExactlyOnceWith({
      embeds: [
        {
          color: action.color,
          title: text('dmTitle'),
          fields: [
            field('server', 'Server'),
            field('reason', 'spam'),
            ...action.dm.map(([key, value]) => field(key, value)),
          ],
          timestamp: NOW.toISOString(),
        },
      ],
    });
    expect(server.dm.mock.invocationCallOrder[0]).toBeLessThan(
      onDiscord().mock.invocationCallOrder[0]
    );
  });

  it('is written down for the dashboard and told in the mod-log channel', async () => {
    await carryOut();

    expect(staffLog.record).toHaveBeenCalledExactlyOnceWith({
      guildId: 'guild-1',
      actorType: 'human',
      actorId: 'mod-1',
      actorLabel: 'bob',
      targetUserId: USER,
      targetUsername: 'mallory',
      reason: 'spam',
      ...entry,
    });
    expect(modLogEntry()).toEqual({
      color: 0xe74c3c,
      title: `🔨 ${text('logTitle')}`,
      fields: [USER_FIELD(), inline('moderator', 'bob'), field('reason', 'spam')],
      timestamp: NOW.toISOString(),
    });
  });

  it('of the AI is written down as the AI’s', async () => {
    await carryOut('spam', { id: 'bot-1', label: 'AI', type: 'ai' });

    expect(staffLog.record).toHaveBeenCalledWith(
      expect.objectContaining({ actorType: 'ai', actorId: 'bot-1' })
    );
  });

  it('without a reason says so', async () => {
    const result = await carryOut('');

    const none = t('moderation.noReason');
    expect(embedOf(result)?.fields).toContainEqual(inline('reason', none));
    expect(server.dm.mock.lastCall?.[0].embeds[0].fields).toContainEqual(field('reason', none));
    expect(modLogEntry().fields).toContainEqual(field('reason', none));
    expect(staffLog.record).toHaveBeenCalledWith(expect.objectContaining({ reason: null }));
  });

  it('is not begun against somebody the bot may not touch', async () => {
    Object.assign(server.member, { [action.mayNot]: false });

    expect(await carryOut()).toEqual({ success: false, content: text('cannot') });
    expect(onDiscord()).not.toHaveBeenCalled();
    expect(server.dm).not.toHaveBeenCalled();
    expect(staffLog.record).not.toHaveBeenCalled();
  });

  it('Discord refuses is not written down as done', async () => {
    onDiscord().mockRejectedValue(new Error('Missing Permissions'));

    expect(await carryOut()).toEqual({
      success: false,
      content: text('failed', { error: 'Missing Permissions' }),
    });
    expect(staffLog.record).not.toHaveBeenCalled();
    expect(server.modLog.send).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
      targetId: USER,
      error: 'Missing Permissions',
    });
  });

  it('goes on when the member takes no DM, and says that they were not told', async () => {
    server.user.createDM.mockRejectedValue(new Error('Cannot send messages to this user'));

    const result = await carryOut();

    expect(result.success).toBe(true);
    expect(onDiscord()).toHaveBeenCalledTimes(1);
    expect(embedOf(result)?.fields).toContainEqual(inline('dm', t('moderation.dmNotDelivered')));
    expect(logger.warn).toHaveBeenCalledWith('Could not DM moderated user', {
      userId: USER,
      error: 'Cannot send messages to this user',
    });
  });

  it('of another bot sends that bot no DM', async () => {
    server.user.bot = true;

    const result = await carryOut();

    expect(server.user.createDM).not.toHaveBeenCalled();
    expect(embedOf(result)?.fields).toContainEqual(inline('dm', t('moderation.dmNotDelivered')));
  });
});

describe('the mod-log channel', () => {
  const kick = () => applyKick(server.member as never, 'spam', MODERATOR);

  it.each([
    ['that is not set', () => (configManager.config.moderation.modLogChannelId = undefined)],
    ['that is not there', () => server.guild.channels.cache.clear()],
    ['of another kind', () => Object.assign(server.modLog, { type: ChannelType.GuildForum })],
  ])('%s keeps nothing from the dashboard', async (_title, change) => {
    change();

    expect((await kick()).success).toBe(true);
    expect(staffLog.record).toHaveBeenCalledTimes(1);
    expect(server.modLog.send).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('that takes no message does not undo what was done', async () => {
    server.modLog.send.mockRejectedValue(new Error('Missing Access'));

    expect((await kick()).success).toBe(true);
    expect(logger.error).toHaveBeenCalledExactlyOnceWith('Failed to send mod-log entry', {
      error: 'Missing Access',
      action: 'kick',
      targetId: USER,
    });
  });
});

describe('a mute', () => {
  const mute = (length: number) => applyTimeout(server.member as never, length, 'spam', MODERATOR);
  const DAYS = 24 * HOUR;

  it('says when it ends, and takes the place of an automatic one', async () => {
    expect((await mute(HOUR)).mutedUntil).toBe(NOW.getTime() + HOUR);
    expect(mutes.delete).toHaveBeenCalledExactlyOnceWith(USER);
  });

  it.each([0, -HOUR, 28 * DAYS + 1])('of %d ms is none Discord takes', async (length) => {
    expect(await mute(length)).toEqual({
      success: false,
      content: t('moderation.mute.tooLong'),
    });
    expect(server.member.timeout).not.toHaveBeenCalled();
    expect(server.dm).not.toHaveBeenCalled();
  });

  it('of 28 days is the longest', async () => {
    expect((await mute(28 * DAYS)).success).toBe(true);
    expect(server.member.timeout).toHaveBeenCalledWith(28 * DAYS, 'spam');
  });

  it('that failed leaves the record of the automatic one', async () => {
    server.member.timeout.mockRejectedValue(new Error('Missing Permissions'));
    await mute(HOUR);

    expect(mutes.delete).not.toHaveBeenCalled();
  });
});

describe('an end of a mute', () => {
  const unmute = () => applyUntimeout(server.member as never, MODERATOR);
  const done = t('moderation.unmute.done');

  it('is given to Discord, written down and answered', async () => {
    const result = await unmute();

    expect(server.member.timeout).toHaveBeenCalledExactlyOnceWith(
      null,
      t('moderation.unmute.auditReason')
    );
    expect(mutes.delete).toHaveBeenCalledExactlyOnceWith(USER);
    expect(staffLog.record).toHaveBeenCalledExactlyOnceWith({
      guildId: 'guild-1',
      eventType: 'unmute',
      action: 'unmute',
      severity: 'info',
      actorType: 'human',
      actorId: 'mod-1',
      actorLabel: 'bob',
      targetUserId: USER,
      targetUsername: 'mallory',
      reason: done,
    });
    expect(modLogEntry().title).toBe(`🔨 ${t('moderation.unmute.logTitle')}`);
    expect(result.success).toBe(true);
    expect(embedOf(result)).toMatchObject({
      color: 0x2ecc71,
      title: `✅ ${done}`,
      fields: [USER_FIELD(), inline('reason', done)],
    });
    // Nobody is written to about it.
    expect(server.dm).not.toHaveBeenCalled();
  });

  it.each([
    ['somebody the bot may not touch', { moderatable: false }, 'cannot'],
    ['one who was never muted', { communicationDisabledUntilTimestamp: null }, 'notMuted'],
    [
      'one whose mute is just over',
      { communicationDisabledUntilTimestamp: NOW.getTime() },
      'notMuted',
    ],
  ] as const)('is not given for %s', async (_title, change, why) => {
    Object.assign(server.member, change);

    expect(await unmute()).toEqual({ success: false, content: t(`moderation.unmute.${why}`) });
    expect(server.member.timeout).not.toHaveBeenCalled();
  });

  it('Discord refuses is not written down as done', async () => {
    server.member.timeout.mockRejectedValue(new Error('Missing Permissions'));

    expect(await unmute()).toEqual({
      success: false,
      content: t('moderation.unmute.failed', { error: 'Missing Permissions' }),
    });
    expect(logger.error).toHaveBeenCalledWith('Untimeout failed', {
      targetId: USER,
      error: 'Missing Permissions',
    });
    expect(staffLog.record).not.toHaveBeenCalled();
    expect(mutes.delete).not.toHaveBeenCalled();
  });
});

describe('an end of a ban', () => {
  const unban = () => applyUnban(server.guild as never, USER, MODERATOR);
  const done = t('moderation.unban.done');

  it('is given to Discord, written down and answered', async () => {
    const result = await unban();

    expect(server.guild.bans.remove).toHaveBeenCalledExactlyOnceWith(USER, done);
    expect(staffLog.record).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        eventType: 'unban',
        action: 'unban',
        severity: 'info',
        targetUserId: USER,
        targetUsername: 'mallory',
        reason: done,
      })
    );
    expect(modLogEntry().title).toBe(`🔨 ${t('moderation.unban.logTitle')}`);
    expect(result.success).toBe(true);
    expect(embedOf(result)).toMatchObject({
      color: 0x2ecc71,
      title: `✅ ${done}`,
      fields: [USER_FIELD(), inline('reason', done)],
    });
  });

  it('has the ID stand for a name Discord does not give', async () => {
    server.guild.client.users.fetch.mockRejectedValue(new Error('Unknown User'));

    const result = await unban();

    const unnamed = inline('user', `${USER} (${USER})`);
    expect(result.success).toBe(true);
    expect(embedOf(result)?.fields).toContainEqual(unnamed);
    expect(modLogEntry().fields).toContainEqual(unnamed);
    expect(staffLog.record).toHaveBeenCalledWith(expect.objectContaining({ targetUsername: null }));
  });

  it('Discord refuses is not written down as done', async () => {
    server.guild.bans.remove.mockRejectedValue(new Error('Unknown Ban'));

    expect(await unban()).toEqual({ success: false, content: t('moderation.unban.failed') });
    expect(logger.warn).toHaveBeenCalledWith('Unban failed', {
      userId: USER,
      error: 'Unknown Ban',
    });
    expect(staffLog.record).not.toHaveBeenCalled();
  });
});

describe('a warning', () => {
  const warn = () => applyWarn(server.guild as never, server.user as never, 'spam', MODERATOR);

  it('is saved, told and answered with how many there are', async () => {
    vi.mocked(warnings.addWarning).mockResolvedValue(2);

    const result = await warn();

    expect(warnings.addWarning).toHaveBeenCalledExactlyOnceWith(USER, 'mallory', 'spam', 'mod-1');
    expect(server.dm).toHaveBeenCalledExactlyOnceWith({
      embeds: [
        {
          color: 0xffaa00,
          title: t('moderation.warn.dmTitle'),
          fields: [
            field('server', 'Server'),
            field('reason', 'spam'),
            field('expires', t('moderation.warn.expiresValue')),
          ],
          footer: { text: t('moderation.warn.dmFooter') },
          timestamp: NOW.toISOString(),
        },
      ],
    });
    expect(staffLog.record).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ eventType: 'warn', action: 'warn', severity: 'low' })
    );
    expect(modLogEntry().title).toBe(`🔨 ${t('moderation.warn.logTitle')}`);
    expect(result).toEqual({ success: true, embed: expect.any(EmbedBuilder) });
    expect(embedOf(result)).toMatchObject({
      color: 0xffaa00,
      title: `✅ ${t('moderation.warn.done')}`,
      fields: [USER_FIELD(), inline('reason', 'spam'), inline('activeWarnings', '2'), DM_FIELD()],
    });
  });

  it.each([
    ['without a database', () => db.isAvailable.mockReturnValue(false), 'databaseUnavailable'],
    ['to a bot', () => Object.assign(server.user, { bot: true }), 'botTarget'],
  ] as const)('is not given %s', async (_title, change, why) => {
    change();

    expect(await warn()).toEqual({ success: false, content: t(`moderation.warn.${why}`) });
    expect(warnings.addWarning).not.toHaveBeenCalled();
    expect(server.dm).not.toHaveBeenCalled();
  });

  it('that could not be saved is announced to nobody', async () => {
    vi.mocked(warnings.addWarning).mockResolvedValue(0);

    expect(await warn()).toEqual({ success: false, content: t('moderation.warn.saveFailed') });
    expect(server.dm).not.toHaveBeenCalled();
    expect(staffLog.record).not.toHaveBeenCalled();
    expect(server.modLog.send).not.toHaveBeenCalled();
  });

  describe('that brings the member to the mute', () => {
    const DAY = 24 * HOUR;
    const reason = t('moderation.autoMute.reason', { count: 3 });

    beforeEach(() => {
      vi.mocked(warnings.addWarning).mockResolvedValue(3);
      vi.spyOn(warnings, 'getOldestActiveExpiry').mockResolvedValue(
        new Date(NOW.getTime() + 5 * DAY)
      );
    });

    it('has them muted until the first of the warnings is over, and says for what', async () => {
      const result = await warn();

      expect(warnings.getOldestActiveExpiry).toHaveBeenCalledExactlyOnceWith(USER, 3);
      expect(server.member.timeout).toHaveBeenCalledExactlyOnceWith(5 * DAY, reason);
      expect(staffLog.record).toHaveBeenLastCalledWith(
        expect.objectContaining({
          eventType: 'mute',
          reason,
          actorId: 'mod-1',
          actorLabel: t('moderation.autoMute.actor', { actor: 'bob' }),
        })
      );
      // The job that lifts it later knows it by this.
      expect(mutes.upsert).toHaveBeenCalledExactlyOnceWith(
        USER,
        new Date(NOW.getTime() + 5 * DAY)
      );
      expect(result.autoMute?.success).toBe(true);
      expect(result.autoBan).toBeUndefined();
    });

    it('one before the last has nobody muted', async () => {
      vi.mocked(warnings.addWarning).mockResolvedValue(2);

      expect((await warn()).autoMute).toBeUndefined();
      expect(server.member.timeout).not.toHaveBeenCalled();
    });

    it.each([
      ['was taken back meanwhile', null],
      ['runs out this very moment', NOW],
    ])('has nobody muted when one of the warnings %s', async (_title, end) => {
      vi.mocked(warnings.getOldestActiveExpiry).mockResolvedValue(end);

      const result = await warn();

      expect(result.success).toBe(true);
      expect(result.autoMute).toBeUndefined();
      expect(result.failedStep).toBeUndefined();
      expect(server.member.timeout).not.toHaveBeenCalled();
    });
  });

  describe('that brings the member to the ban', () => {
    const reason = t('moderation.autoBan.reason', { count: 100 });
    const actorLabel = t('moderation.autoBan.actor', { actor: 'bob' });

    beforeEach(() => {
      vi.mocked(warnings.getTotalWarnings).mockResolvedValue(100);
      // Enough for the mute as well: the ban comes before it.
      vi.mocked(warnings.addWarning).mockResolvedValue(3);
    });

    it('has them banned, and says for what', async () => {
      const result = await warn();

      expect(server.member.ban).toHaveBeenCalledExactlyOnceWith({ reason });
      expect(server.member.timeout).not.toHaveBeenCalled();
      expect(result.autoBan?.success).toBe(true);
      expect(result.autoMute).toBeUndefined();
      expect(staffLog.record).toHaveBeenLastCalledWith(
        expect.objectContaining({ eventType: 'ban', reason, actorId: 'mod-1', actorLabel })
      );
    });

    it('one before the last has nobody banned', async () => {
      vi.mocked(warnings.getTotalWarnings).mockResolvedValue(99);
      vi.mocked(warnings.addWarning).mockResolvedValue(1);

      expect((await warn()).autoBan).toBeUndefined();
      expect(server.member.ban).not.toHaveBeenCalled();
    });

    it('has one who has left banned all the same', async () => {
      server.guild.members.fetch.mockRejectedValue(new Error('Unknown Member'));

      const result = await warn();

      expect(server.guild.bans.create).toHaveBeenCalledExactlyOnceWith(USER, { reason });
      expect(server.dm).toHaveBeenLastCalledWith({
        embeds: [
          {
            color: 0xe74c3c,
            title: t('moderation.ban.dmTitle'),
            fields: [
              field('server', 'Server'),
              field('reason', reason),
              field('duration', t('moderation.ban.permanent')),
            ],
            timestamp: NOW.toISOString(),
          },
        ],
      });
      expect(staffLog.record).toHaveBeenLastCalledWith({
        guildId: 'guild-1',
        eventType: 'ban',
        action: 'ban',
        severity: 'high',
        actorType: 'human',
        actorId: 'mod-1',
        actorLabel,
        targetUserId: USER,
        targetUsername: 'mallory',
        reason,
      });
      expect(modLogEntry().title).toBe(`🔨 ${t('moderation.ban.logTitle')}`);
      expect(result.autoBan?.success).toBe(true);
      expect(embedOf(result.autoBan as ActionResult)).toMatchObject({
        color: 0xe74c3c,
        title: `✅ ${t('moderation.ban.done')}`,
        fields: [USER_FIELD(), inline('reason', reason)],
      });
    });

    it('tells the moderator when Discord does not ban one who has left', async () => {
      server.guild.members.fetch.mockRejectedValue(new Error('Unknown Member'));
      server.guild.bans.create.mockRejectedValue(new Error('Missing Permissions'));

      const result = await warn();

      const problem = t('moderation.autoBan.failed', { error: 'Missing Permissions' });
      expect(result.success).toBe(true);
      expect(result.autoBan).toEqual({ success: false, content: problem });
      expect(result.failedStep).toEqual({ name: t('moderation.fields.autoBan'), problem });
      expect(embedOf(result)?.fields?.at(-1)).toEqual(field('autoBan', problem));
      expect(logger.error).toHaveBeenCalledWith('Auto-ban failed', {
        targetId: USER,
        error: 'Missing Permissions',
      });
    });

    it('is saved and answered also when the problem is a long story', async () => {
      server.guild.members.fetch.mockRejectedValue(new Error('Unknown Member'));
      server.guild.bans.create.mockRejectedValue(new Error('x'.repeat(3000)));

      const result = await warn();

      expect(result.success).toBe(true);
      expect(embedOf(result)?.fields?.at(-1)?.value).toHaveLength(1024);
    });
  });
});

describe('a deleted message', () => {
  const remove = (reason = 'spam', actor = MODERATOR) =>
    applyDeleteMessage(server.message as never, reason, actor);
  const preview = (text: string) => `\`\`\`\n${text}\n\`\`\``;

  it('is taken down, told to its author with what it said, and answered', async () => {
    const result = await remove();

    expect(server.message.delete).toHaveBeenCalledTimes(1);
    expect(server.dm).toHaveBeenCalledExactlyOnceWith({
      embeds: [
        {
          color: 0x95a5a6,
          title: t('moderation.delete.dmTitle'),
          fields: [
            field('server', 'Server'),
            field('reason', 'spam'),
            field('channel', '<#channel-1>'),
            field('content', preview('buy now')),
          ],
          timestamp: NOW.toISOString(),
        },
      ],
    });
    expect(result.success).toBe(true);
    expect(embedOf(result)).toMatchObject({
      color: 0x95a5a6,
      title: `✅ ${t('moderation.delete.done')}`,
      fields: [USER_FIELD(), inline('reason', 'spam'), inline('channel', '<#channel-1>'), DM_FIELD()],
    });
  });

  it('is written down for the dashboard and told in the mod-log channel', async () => {
    await remove();

    expect(staffLog.record).toHaveBeenCalledExactlyOnceWith({
      guildId: 'guild-1',
      eventType: 'delete',
      action: 'delete',
      severity: 'low',
      actorType: 'human',
      actorId: 'mod-1',
      actorLabel: 'bob',
      targetUserId: USER,
      targetUsername: 'mallory',
      channelId: 'channel-1',
      reason: 'spam',
    });
    expect(modLogEntry()).toEqual({
      color: 0x95a5a6,
      title: t('moderation.delete.logTitle'),
      fields: [
        USER_FIELD(),
        inline('moderator', 'bob'),
        inline('channel', '<#channel-1>'),
        field('reason', 'spam'),
        field('content', preview('buy now')),
      ],
      timestamp: NOW.toISOString(),
    });
  });

  it('by the AI and without a reason is written down so', async () => {
    await remove('', { id: 'bot-1', label: 'AI', type: 'ai' });

    expect(staffLog.record).toHaveBeenCalledWith(
      expect.objectContaining({ actorType: 'ai', reason: null })
    );
    expect(modLogEntry().fields).toContainEqual(field('reason', t('moderation.noReason')));
  });

  it.each([
    ['  spaces around  ', preview('spaces around')],
    ['', t('moderation.emptyMessage')],
    ['   ', t('moderation.emptyMessage')],
    ['x'.repeat(200), preview('x'.repeat(200))],
    ['x'.repeat(201), preview(`${'x'.repeat(200)}…`)],
    // A fence in the message would end the one around it.
    ['```js\n@everyone\n```', preview('` ` `js\n@everyone\n` ` `')],
  ])('shows %j so that nothing of it takes effect', async (content, shown) => {
    server.message.content = content;

    await remove();

    expect(modLogEntry().fields?.at(-1)).toEqual(field('content', shown));
  });

  it.each([
    ['from a DM', () => Object.assign(server.message, { guild: null }), 'notFromGuild'],
    ['of a bot', () => Object.assign(server.user, { bot: true }), 'botMessage'],
  ] as const)('is none %s', async (_title, change, why) => {
    change();

    expect(await remove()).toEqual({ success: false, content: t(`moderation.delete.${why}`) });
    expect(server.message.delete).not.toHaveBeenCalled();
  });

  it('Discord refuses to take down is not written down as gone', async () => {
    server.message.delete.mockRejectedValue(new Error('Missing Permissions'));

    expect(await remove()).toEqual({
      success: false,
      content: t('moderation.delete.failed', { error: 'Missing Permissions' }),
    });
    expect(logger.error).toHaveBeenCalledWith('Delete message failed', {
      messageId: 'message-1',
      error: 'Missing Permissions',
    });
    expect(server.dm).not.toHaveBeenCalled();
    expect(staffLog.record).not.toHaveBeenCalled();
  });

  it.each([
    ['that is not set', () => (configManager.config.moderation.modLogChannelId = undefined)],
    ['that is not there', () => server.guild.channels.cache.clear()],
    ['of another kind', () => Object.assign(server.modLog, { type: ChannelType.GuildForum })],
  ])('reaches the dashboard also with a mod-log channel %s', async (_title, change) => {
    change();

    expect((await remove()).success).toBe(true);
    expect(staffLog.record).toHaveBeenCalledTimes(1);
    expect(server.modLog.send).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('stays deleted when the mod-log channel takes no message', async () => {
    server.modLog.send.mockRejectedValue(new Error('Missing Access'));

    expect((await remove()).success).toBe(true);
    expect(logger.error).toHaveBeenCalledExactlyOnceWith('Failed to send delete mod-log entry', {
      error: 'Missing Access',
      targetId: USER,
    });
  });
});

describe('whether a moderator may do it', () => {
  const position = (highest: number) => ({ highest: { position: highest } });
  const may = (more: object = {}, target: object = {}) =>
    checkBasePermissions(
      {
        id: 'mod-1',
        guild: { ownerId: 'owner-1' },
        permissions: { has: () => true },
        roles: position(5),
        ...more,
      } as never,
      { id: USER, roles: position(1), ...target } as never,
      1n
    );
  const no = (key: string) => ({ success: false, content: t(key as never) });

  it('is a yes, or a no that says why', () => {
    expect(may()).toBeNull();
    expect(may({ permissions: { has: () => false } })).toEqual(no('errors.missingPermission'));
    expect(may({}, { id: 'mod-1' })).toEqual(no('moderation.errors.selfAction'));
    expect(may({}, { id: 'owner-1' })).toEqual(no('moderation.errors.ownerAction'));
    expect(may({}, { roles: position(5) })).toEqual(no('moderation.errors.hierarchy'));
  });
});

describe('whether somebody is on the server', () => {
  const refusal = (code: number, status: number) =>
    new DiscordAPIError({ code, message: 'no' }, code, status, 'GET', '/members', {});
  const look = () => fetchMember(server.guild as never, USER);

  it.each([RESTJSONErrorCodes.UnknownMember, RESTJSONErrorCodes.UnknownUser])(
    'is a no when Discord says so with %d',
    async (code) => {
      server.guild.members.fetch.mockRejectedValue(refusal(code, 404));

      expect(await look()).toBeNull();
    }
  );

  it.each([
    ['another refusal of Discord', refusal(RESTJSONErrorCodes.MissingAccess, 403)],
    ['a request that was lost', new Error('Service Unavailable')],
  ])('is not taken for a no after %s', async (_title, error) => {
    server.guild.members.fetch.mockRejectedValue(error);

    await expect(look()).rejects.toBe(error);
  });
});

it.each([
  [59_000, '59s'],
  [60_000, '1m 0s'],
  [HOUR - 1000, '59m 59s'],
  [HOUR, '1h 0m'],
  [24 * HOUR - 1000, '23h 59m'],
  [24 * HOUR, '1d 0h'],
  [28 * 24 * HOUR, '28d 0h'],
])('%d ms are written as %s', (length, text) => {
  expect(formatDuration(length)).toBe(text);
});
