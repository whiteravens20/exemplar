import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ChannelType, PermissionFlagsBits, PermissionsBitField } from 'discord.js';

vi.mock('../src/db/repositories/moderation-log-repository.js', () => ({
  default: { record: vi.fn(async () => true) },
}));

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  checkStaffLogSetup,
  logBindingChange,
  logBindingsForgotten,
  logDatabaseFlush,
  logMemberJoin,
  logMemberLeave,
  logReactionRole,
  logReactionRoleFailure,
  logStaffAction,
  type StaffActionContext,
} from '../src/utils/admin-log.js';
import moderationLogRepo from '../src/db/repositories/moderation-log-repository.js';
import logger from '../src/utils/logger.js';
import configManager from '../src/config/config.js';
import { t } from '../src/utils/i18n.js';
import type { ReactionRoleRow } from '../src/types/database.js';

const record = vi.mocked(moderationLogRepo.record);
const MOD_LOG = '900';

function row(overrides: Partial<ReactionRoleRow> = {}): ReactionRoleRow {
  return {
    id: 7,
    guild_id: 'g1',
    channel_id: 'c1',
    message_id: 'm1',
    emoji_key: '👍',
    emoji_display: '👍',
    role_id: 'r1',
    command: null,
    created_by: 'admin',
    created_at: new Date(),
    ...overrides,
  };
}

function setup() {
  const send = vi.fn(async () => undefined);
  const channel = { type: ChannelType.GuildText, send };
  const roles = new Map<string, { id: string; name: string }>([
    ['g1', { id: 'g1', name: '@everyone' }],
    ['r1', { id: 'r1', name: 'Gamer' }],
    ['r2', { id: 'r2', name: 'Artist' }],
  ]);
  const guild: any = {
    id: 'g1',
    roles: { cache: roles },
    channels: { cache: new Map([[MOD_LOG, channel]]) },
  };
  const user = { id: 'u1', tag: 'member' };
  const member: any = {
    id: 'u1',
    user,
    partial: false,
    joinedTimestamp: Date.UTC(2026, 0, 2, 3, 4, 5),
    roles: { cache: new Map([...roles].filter(([id]) => id !== 'r2')) },
  };
  const admin: any = { id: 'a1', tag: 'admin' };
  /** The fields of the embed sent to the mod-log, by name. */
  const sent = () => {
    const embed = send.mock.calls.at(-1)?.[0]?.embeds[0]?.data;
    return {
      title: embed?.title,
      color: embed?.color,
      footer: embed?.footer?.text,
      names: (embed?.fields ?? []).map((f: any) => f.name),
      fields: Object.fromEntries((embed?.fields ?? []).map((f: any) => [f.name, f.value])),
    };
  };
  return { guild, member, user, admin, send, sent };
}

beforeEach(() => {
  vi.clearAllMocks();
  configManager.config.moderation.modLogChannelId = MOD_LOG;
});

describe('reaction roles in the admin log', () => {
  it('records a granted role and posts it to the mod-log', async () => {
    const { guild, member, sent } = setup();
    await logReactionRole(guild, member, row(), 'r1', 'add');
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        guildId: 'g1',
        eventType: 'role_grant',
        severity: 'info',
        actorType: 'system',
        actorLabel: t('reactionRoles.log.actor'),
        targetUserId: 'u1',
        targetUsername: 'member',
        action: 'grant',
        reason: t('reactionRoles.auditGrant', { emoji: '👍' }),
        metadata: expect.objectContaining({ bindingId: 7, roleId: 'r1', roleName: 'Gamer' }),
      })
    );
    const { title, fields } = sent();
    expect(title).toBe(`🎭 ${t('reactionRoles.log.grantedTitle')}`);
    expect(fields[t('moderation.fields.user')]).toBe('member (u1)');
    expect(fields[t('reactionRoles.log.fields.role')]).toBe('<@&r1>');
    expect(fields[t('reactionRoles.log.fields.reaction')]).toBe('👍 https://discord.com/channels/g1/c1/m1');
  });

  it('records a removed role as a revoke', async () => {
    const { guild, member, sent } = setup();
    await logReactionRole(guild, member, row(), 'r1', 'remove');
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'role_revoke', action: 'revoke' })
    );
    expect(sent().title).toBe(`🎭 ${t('reactionRoles.log.revokedTitle')}`);
  });

  it('still records an entry without a mod-log channel', async () => {
    const { guild, member, send } = setup();
    configManager.config.moderation.modLogChannelId = undefined;
    await logReactionRole(guild, member, row(), 'r1', 'add');
    expect(record).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
  });

  it('logs and swallows a mod-log channel that refuses the entry', async () => {
    const { guild, member, send } = setup();
    send.mockRejectedValueOnce(new Error('Missing Access'));
    await expect(logReactionRole(guild, member, row(), 'r1', 'add')).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith(
      'Failed to send mod-log entry',
      expect.objectContaining({ error: 'Missing Access' })
    );
  });

  it('records a failed grant with the problem in words', async () => {
    const { guild, member, sent } = setup();
    await logReactionRoleFailure(guild, member, row(), 'r1', 'add', {
      kind: 'problem',
      problem: 'botHierarchy',
    });
    const problem = t('reactionRoles.log.problems.botHierarchy');
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'role_failed',
        severity: 'medium',
        action: 'grant',
        reason: problem,
      })
    );
    const { title, fields } = sent();
    expect(title).toBe(`⚠️ ${t('reactionRoles.log.grantFailedTitle')}`);
    expect(fields[t('moderation.fields.problem')]).toBe(problem);
  });

  it("records Discord's refusal and a missing role", async () => {
    const { guild, member, sent } = setup();
    await logReactionRoleFailure(guild, member, row(), 'r1', 'remove', {
      kind: 'discord',
      error: 'Missing Permissions',
    });
    expect(sent().title).toBe(`⚠️ ${t('reactionRoles.log.revokeFailedTitle')}`);
    expect(sent().fields[t('moderation.fields.problem')]).toBe(
      t('reactionRoles.log.problems.discord', { error: 'Missing Permissions' })
    );

    await logReactionRoleFailure(guild, member, row({ role_id: 'gone' }), 'gone', 'add', {
      kind: 'roleMissing',
    });
    // A mention of a deleted role would show as "@deleted-role"; the ID says which.
    expect(sent().fields[t('reactionRoles.log.fields.role')]).toBe('gone');
    expect(sent().fields[t('moderation.fields.problem')]).toBe(
      t('reactionRoles.log.problems.roleMissing')
    );
  });

  it('records who added or removed a binding and what it gives', async () => {
    const { guild, admin, sent } = setup();
    await logBindingChange(guild, row(), admin, 'add');
    expect(record).toHaveBeenLastCalledWith(
      expect.objectContaining({
        eventType: 'reaction_role',
        actorType: 'human',
        actorId: 'a1',
        actorLabel: 'admin',
        action: 'bind',
        reason: '#7: 👍 → @Gamer',
      })
    );
    expect(sent().title).toBe(`🎭 ${t('reactionRoles.log.boundTitle')}`);
    expect(sent().fields[t('moderation.fields.moderator')]).toBe('admin (a1)');

    await logBindingChange(guild, row({ role_id: null, command: 'rules' }), admin, 'remove');
    expect(record).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: 'unbind', reason: '#7: 👍 → /rules' })
    );
    expect(sent().title).toBe(`🎭 ${t('reactionRoles.log.unboundTitle')}`);
    expect(sent().fields[t('reactionRoles.log.fields.gives')]).toBe('/rules');

    // The dashboard shows a mention as written, so its text names the role.
    await logBindingChange(guild, row({ role_id: 'gone' }), admin, 'remove');
    expect(record).toHaveBeenLastCalledWith(
      expect.objectContaining({ reason: `#7: 👍 → @${t('commands.reactionrole.deletedRole')}` })
    );
  });

  it('lists dropped bindings with the cause, a deleted role by name', async () => {
    const { guild, sent } = setup();
    await logBindingsForgotten(guild, [row(), row({ id: 8, role_id: 'gone' })], 'roleDeleted');
    const reason = t('reactionRoles.log.forgetCause.roleDeleted');
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'reaction_role', actorType: 'system', action: 'forget', reason })
    );
    expect(sent().fields[t('reactionRoles.log.fields.bindings')]).toBe(
      `#7: 👍 → <@&r1>\n#8: 👍 → @${t('commands.reactionrole.deletedRole')}`
    );
    expect(sent().fields[t('moderation.fields.reason')]).toBe(reason);
  });

  it('keeps a long list of dropped bindings within an embed field', async () => {
    const { guild, sent } = setup();
    const rows = Array.from({ length: 100 }, (_, i) => row({ id: 1000 + i }));
    await logBindingsForgotten(guild, rows, 'messageDeleted');
    expect(sent().fields[t('reactionRoles.log.fields.bindings')].length).toBeLessThanOrEqual(1024);
  });

  it('writes nothing for an empty list', async () => {
    const { guild, send } = setup();
    await logBindingsForgotten(guild, [], 'messageDeleted');
    expect(record).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
});

describe('a cleared database in the admin log', () => {
  it('records the admin and what was deleted', async () => {
    const { guild, admin, sent } = setup();
    await logDatabaseFlush(guild, admin, 12);
    const reason = t('commands.flushdb.logDeleted', { count: 12 });
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'data_flush',
        severity: 'high',
        actorType: 'human',
        actorId: 'a1',
        action: 'flush',
        reason,
        metadata: { conversationMessages: 12 },
      })
    );
    expect(sent().title).toBe(`🧹 ${t('commands.flushdb.logTitle')}`);
    expect(sent().fields[t('commands.flushdb.logDeletedField')]).toBe(reason);
  });
});

describe('a member joining in the admin log', () => {
  it('records who joined and how old their account is', async () => {
    const { guild, member, sent } = setup();
    const created = Date.UTC(2026, 11, 1, 12, 0, 0);
    member.guild = guild;
    member.user = { ...member.user, bot: false, createdTimestamp: created };
    await logMemberJoin(member);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'member_join',
        severity: 'info',
        actorType: 'human',
        actorId: 'u1',
        targetUserId: 'u1',
        action: 'join',
        reason: t('memberJoin.created', { date: new Date(created) }),
        metadata: { accountCreatedAt: '2026-12-01T12:00:00.000Z', bot: false },
      })
    );
    expect(sent().title).toBe(`📥 ${t('memberJoin.title')}`);
    expect(sent().fields[t('moderation.fields.user')]).toBe('member (u1)');
    expect(sent().fields[t('memberJoin.fields.created')]).toBe(`<t:${created / 1000}:R>`);
  });

  it('records a bot that joins as the system', async () => {
    const { guild, member } = setup();
    member.guild = guild;
    member.user = { ...member.user, bot: true, createdTimestamp: Date.UTC(2026, 11, 1) };
    await logMemberJoin(member);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'member_join',
        actorType: 'system',
        actorId: 'u1',
        metadata: expect.objectContaining({ bot: true }),
      })
    );
  });
});

describe('a departure in the admin log', () => {
  it('records a member who left on their own, with join date and roles', async () => {
    const { guild, member, sent } = setup();
    await logMemberLeave(guild, member, { kind: 'left' });
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'member_leave',
        severity: 'info',
        actorType: 'human',
        actorId: 'u1',
        targetUserId: 'u1',
        action: 'left',
        reason: t('memberLeave.left'),
        metadata: { joinedAt: '2026-01-02T03:04:05.000Z', roles: [{ id: 'r1', name: 'Gamer' }] },
      })
    );
    const { title, fields } = sent();
    expect(title).toBe(`📤 ${t('memberLeave.title')}`);
    expect(fields[t('memberLeave.fields.cause')]).toBe(t('memberLeave.left'));
    expect(fields[t('memberLeave.fields.joined')]).toBe(`<t:${Date.UTC(2026, 0, 2, 3, 4, 5) / 1000}:R>`);
    // @everyone is not listed.
    expect(fields[t('memberLeave.fields.roles')]).toBe('<@&r1>');
  });

  it('names the moderator and reason of a kick or ban done outside the bot', async () => {
    const { guild, member, admin, sent } = setup();
    await logMemberLeave(guild, member, { kind: 'kicked', executor: admin, reason: 'spam' });
    const kicked = t('memberLeave.kickedReason', { moderator: 'admin', reason: 'spam' });
    expect(record).toHaveBeenLastCalledWith(
      expect.objectContaining({
        severity: 'medium',
        actorType: 'human',
        actorId: 'a1',
        action: 'kick',
        reason: kicked,
      })
    );
    expect(sent().fields[t('memberLeave.fields.cause')]).toBe(kicked);

    await logMemberLeave(guild, member, { kind: 'banned', executor: null, reason: null });
    const banned = t('memberLeave.banned', { moderator: t('memberLeave.unknownModerator') });
    expect(record).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: 'ban',
        actorId: null,
        actorLabel: t('memberLeave.unknownModerator'),
        reason: banned,
      })
    );
  });

  it('records a kick or ban by another bot, and a bot that leaves, as the system', async () => {
    const { guild, member } = setup();
    const helper: any = { id: 'b1', tag: 'Helper#0001', bot: true };
    await logMemberLeave(guild, member, { kind: 'banned', executor: helper, reason: 'raid' });
    expect(record).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: 'ban', actorType: 'system', actorId: 'b1' })
    );

    member.user = { ...member.user, bot: true };
    await logMemberLeave(guild, member, { kind: 'left' });
    expect(record).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: 'left', actorType: 'system', actorId: 'u1' })
    );
  });

  it('says who pruned a member and after how many days', async () => {
    const { guild, member, admin, sent } = setup();
    await logMemberLeave(guild, member, { kind: 'pruned', executor: admin, days: 7 });
    const pruned = t('memberLeave.pruned', { moderator: 'admin', count: 7 });
    expect(pruned).toContain('7');
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: 'medium',
        actorType: 'human',
        actorId: 'a1',
        action: 'prune',
        reason: pruned,
      })
    );
    expect(sent().fields[t('memberLeave.fields.cause')]).toBe(pruned);
  });

  it('says so when the cause could not be read', async () => {
    const { guild, member } = setup();
    await logMemberLeave(guild, member, { kind: 'unknown', error: 'Missing Permissions' });
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: 'low',
        actorType: 'system',
        actorId: null,
        action: 'unknown',
        reason: t('memberLeave.unknown', { error: 'Missing Permissions' }),
      })
    );
  });

  it('marks join date and roles unknown for a member the bot had not cached', async () => {
    const { guild, user, sent } = setup();
    const partial: any = { id: 'u1', user, partial: true, joinedTimestamp: null };
    await logMemberLeave(guild, partial, { kind: 'left' });
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { joinedAt: null, roles: null } })
    );
    expect(sent().fields[t('memberLeave.fields.joined')]).toBe(t('memberLeave.notKnown'));
    expect(sent().fields[t('memberLeave.fields.roles')]).toBe(t('memberLeave.notKnown'));
  });

  it('says a member had no roles', async () => {
    const { guild, member, sent } = setup();
    member.roles.cache = new Map([['g1', { id: 'g1', name: '@everyone' }]]);
    await logMemberLeave(guild, member, { kind: 'left' });
    expect(sent().fields[t('memberLeave.fields.roles')]).toBe(t('memberLeave.noRoles'));
  });

  it('lists only whole role mentions when they do not fit', async () => {
    const { guild, member, sent } = setup();
    const many = Array.from({ length: 60 }, (_, i) => {
      const id = String(10_000_000_000_000_000n + BigInt(i));
      return [id, { id, name: `role ${i}` }] as const;
    });
    member.roles.cache = new Map(many);
    await logMemberLeave(guild, member, { kind: 'left' });
    const value: string = sent().fields[t('memberLeave.fields.roles')];
    expect(value.length).toBeLessThanOrEqual(1024);
    expect(value.endsWith(' …')).toBe(true);
    expect(value.replace(/ …$/, '').split(' ').every((m) => /^<@&\d+>$/.test(m))).toBe(true);
  });
});

describe('what staff, other bots and AutoMod do in Discord, in the admin log', () => {
  const moderator = { id: 'a1', tag: 'admin', bot: false };
  const target = { id: 'u1', tag: 'member', bot: false };
  const context = (overrides: Partial<StaffActionContext> = {}): StaffActionContext => ({
    executor: moderator,
    target,
    reason: null,
    auditLogEntryId: 'e1',
    ...overrides,
  });
  const fromDiscord = { source: 'discord', auditLogEntryId: 'e1' };
  const field = (key: string) => t(key as any) as string;

  it('records roles added and removed at once as two rows, in one embed', async () => {
    const { guild, sent, send } = setup();
    const added = [{ id: 'r1', name: 'Gamer' }];
    const removed = [{ id: 'r2', name: 'Artist' }, { id: 'gone', name: 'Old role' }];
    await logStaffAction(guild, { kind: 'roles', added, removed }, context());
    expect(record).toHaveBeenCalledTimes(2);
    expect(record).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        eventType: 'role_grant',
        severity: 'info',
        actorType: 'human',
        actorId: 'a1',
        actorLabel: 'admin',
        targetUserId: 'u1',
        action: 'grant',
        reason: '@Gamer',
        metadata: { ...fromDiscord, roles: added },
      })
    );
    expect(record).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ eventType: 'role_revoke', action: 'revoke', reason: '@Artist, @Old role' })
    );
    expect(send).toHaveBeenCalledTimes(1);
    const embed = sent();
    expect(embed.title).toBe(`🎭 ${t('staffLog.rolesTitle')}`);
    expect(embed.footer).toBe(t('staffLog.footer'));
    expect(embed.fields[field('moderation.fields.user')]).toBe('member (u1)');
    expect(embed.fields[field('moderation.fields.moderator')]).toBe('admin (a1)');
    expect(embed.fields[field('staffLog.fields.added')]).toBe('<@&r1>');
    // A role deleted since is shown by the name the audit log kept.
    expect(embed.fields[field('staffLog.fields.removed')]).toBe('<@&r2> @Old role');
  });

  it('adds the reason to what the dashboard shows', async () => {
    const { guild } = setup();
    await logStaffAction(
      guild,
      { kind: 'roles', added: [{ id: 'r1', name: 'Gamer' }], removed: [] },
      context({ reason: 'event winner' })
    );
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ reason: t('staffLog.withReason', { text: '@Gamer', reason: 'event winner' }) })
    );
  });

  it('records a timeout with when it ends, and one lifted', async () => {
    const { guild, sent } = setup();
    const until = '2026-12-14T10:00:00.000000+00:00';
    await logStaffAction(guild, { kind: 'timeout', until }, context());
    expect(record).toHaveBeenLastCalledWith(
      expect.objectContaining({
        eventType: 'mute',
        severity: 'medium',
        action: 'timeout',
        reason: null,
        metadata: { ...fromDiscord, until },
      })
    );
    expect(sent().title).toBe(`🔨 ${t('moderation.mute.logTitle')}`);
    expect(sent().fields[field('moderation.fields.expires')]).toBe(`<t:${Date.parse(until) / 1000}:R>`);
    expect(sent().fields[field('moderation.fields.reason')]).toBe(t('moderation.noReason'));

    await logStaffAction(guild, { kind: 'timeoutLifted' }, context());
    expect(record).toHaveBeenLastCalledWith(
      expect.objectContaining({ eventType: 'unmute', severity: 'info', action: 'unmute' })
    );
    expect(sent().title).toBe(`🔨 ${t('moderation.unmute.logTitle')}`);
  });

  it('records a nickname changed by someone else, as written', async () => {
    const { guild, sent } = setup();
    await logStaffAction(guild, { kind: 'nickname', before: 'my_*name*', after: null }, context());
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'nickname',
        severity: 'info',
        action: 'nickname',
        reason: `my_*name* → ${t('staffLog.none')}`,
        metadata: { ...fromDiscord, before: 'my_*name*', after: null },
      })
    );
    expect(sent().title).toBe(`✏️ ${t('staffLog.nicknameTitle')}`);
    expect(sent().fields[field('staffLog.fields.before')]).toBe('my\\_\\*name\\*');
    expect(sent().fields[field('staffLog.fields.after')]).toBe(t('staffLog.none'));
  });

  it('records a ban and an unban', async () => {
    const { guild, sent } = setup();
    await logStaffAction(guild, { kind: 'ban' }, context({ reason: 'raid' }));
    expect(record).toHaveBeenLastCalledWith(
      expect.objectContaining({ eventType: 'ban', severity: 'high', action: 'ban', reason: 'raid' })
    );
    expect(sent().title).toBe(`🔨 ${t('moderation.ban.logTitle')}`);
    expect(sent().fields[field('moderation.fields.reason')]).toBe('raid');

    await logStaffAction(guild, { kind: 'unban' }, context());
    expect(record).toHaveBeenLastCalledWith(
      expect.objectContaining({ eventType: 'unban', severity: 'info', action: 'unban', reason: null })
    );
    expect(sent().title).toBe(`🔨 ${t('moderation.unban.logTitle')}`);
  });

  it('records a prune, which names nobody', async () => {
    const { guild, sent } = setup();
    await logStaffAction(guild, { kind: 'prune', removed: 3, days: 7 }, context({ target: null }));
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'prune',
        severity: 'medium',
        action: 'prune',
        targetUserId: null,
        reason: t('staffLog.pruneReason', { removed: 3, count: 7 }),
        metadata: { ...fromDiscord, removed: 3, days: 7 },
      })
    );
    expect(sent().names).not.toContain(field('moderation.fields.user'));
    expect(sent().fields[field('staffLog.fields.membersRemoved')]).toBe('3');
    expect(sent().fields[field('staffLog.fields.inactiveFor')]).toBe(t('staffLog.days', { count: 7 }));
  });

  it('records a deleted message with its channel, and a bulk delete', async () => {
    const { guild, sent } = setup();
    await logStaffAction(guild, { kind: 'messageDelete', channelId: 'c1', count: 1 }, context());
    expect(record).toHaveBeenLastCalledWith(
      expect.objectContaining({ eventType: 'delete', severity: 'low', action: 'delete', channelId: 'c1' })
    );
    expect(sent().title).toBe(t('moderation.delete.logTitle'));
    expect(sent().fields[field('moderation.fields.channel')]).toBe('<#c1>');
    // One message is the usual count: Discord sends no event for the later ones.
    expect(sent().names).not.toContain(field('staffLog.fields.messages'));

    await logStaffAction(
      guild,
      { kind: 'bulkDelete', channelId: 'c1', count: 12 },
      context({ target: null })
    );
    expect(record).toHaveBeenLastCalledWith(
      expect.objectContaining({
        eventType: 'delete',
        action: 'bulk_delete',
        channelId: 'c1',
        targetUserId: null,
        reason: t('staffLog.messages', { count: 12 }),
      })
    );
    expect(sent().title).toBe(`🗑️ ${t('staffLog.bulkDeleteTitle')}`);
    expect(sent().fields[field('staffLog.fields.messages')]).toBe(t('staffLog.messages', { count: 12 }));
  });

  it('names AutoMod, and keeps the ID Discord gave as the one who did it', async () => {
    const { guild, sent } = setup();
    await logStaffAction(
      guild,
      { kind: 'automod', action: 'timeout', rule: 'No slurs', channelId: 'c1' },
      context({ executor: target })
    );
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'automod',
        severity: 'medium',
        actorType: 'system',
        actorId: null,
        actorLabel: t('staffLog.automod.actor'),
        targetUserId: 'u1',
        channelId: 'c1',
        action: 'timeout',
        reason: t('staffLog.automod.rule', { rule: 'No slurs' }),
        metadata: { ...fromDiscord, rule: 'No slurs', executorId: 'u1' },
      })
    );
    expect(sent().title).toBe(`🛡️ ${t('staffLog.automod.timeout')}`);
    expect(sent().names).not.toContain(field('moderation.fields.moderator'));
    expect(sent().fields[field('staffLog.fields.rule')]).toBe('No slurs');

    await logStaffAction(
      guild,
      { kind: 'automod', action: 'quarantine', rule: null, channelId: null },
      context({ executor: target })
    );
    expect(sent().fields[field('staffLog.fields.rule')]).toBe(t('staffLog.automod.unknownRule'));
  });

  it('marks another bot as a system actor, and says when nobody is named', async () => {
    const { guild, sent } = setup();
    const helper = { id: 'b1', tag: 'Helper#0001', bot: true };
    await logStaffAction(guild, { kind: 'unban' }, context({ executor: helper }));
    expect(record).toHaveBeenLastCalledWith(
      expect.objectContaining({ actorType: 'system', actorId: 'b1', actorLabel: 'Helper#0001' })
    );
    expect(sent().fields[field('moderation.fields.moderator')]).toBe('Helper#0001 (b1)');

    await logStaffAction(guild, { kind: 'unban' }, context({ executor: null }));
    expect(record).toHaveBeenLastCalledWith(
      expect.objectContaining({ actorType: 'human', actorId: null, actorLabel: t('staffLog.unknownActor') })
    );
    expect(sent().fields[field('moderation.fields.moderator')]).toBe(t('staffLog.unknownActor'));
  });

  it('keeps every field within what Discord accepts', async () => {
    const { guild, send } = setup();
    const many = Array.from({ length: 80 }, (_, i) => ({
      id: String(10_000_000_000_000_000n + BigInt(i)),
      name: `role ${i}`,
    }));
    const long = 'x'.repeat(2_000);
    const actions = [
      { kind: 'roles', added: many, removed: many },
      { kind: 'nickname', before: null, after: null },
      { kind: 'ban' },
      { kind: 'prune', removed: 0, days: 1 },
      { kind: 'automod', action: 'block', rule: long, channelId: null },
    ] as const;
    for (const action of actions) {
      await logStaffAction(guild, action as any, context({ reason: long }));
    }
    for (const call of send.mock.calls as any[]) {
      for (const f of call[0].embeds[0].data.fields) {
        expect(f.value.length, f.name).toBeGreaterThan(0);
        expect(f.value.length, f.name).toBeLessThanOrEqual(1024);
      }
    }
  });
});

describe('the startup check of the staff log', () => {
  const ALL = [
    PermissionFlagsBits.ViewAuditLog,
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.EmbedLinks,
  ];
  /** A server where the bot holds `server` and, in the mod-log channel, `channel`. */
  function server({
    server = ALL,
    channel = ALL,
    type = ChannelType.GuildText,
  }: { server?: bigint[]; channel?: bigint[]; type?: ChannelType } = {}) {
    const me = { permissions: new PermissionsBitField(server) };
    const modLog = { type, permissionsFor: () => new PermissionsBitField(channel) };
    return {
      members: { me, fetchMe: vi.fn() },
      channels: { cache: new Map([[MOD_LOG, modLog]]) },
    } as any;
  }
  const warnings = () => vi.mocked(logger.warn).mock.calls.map((call) => call[0]);

  it('is silent when the bot can read the audit log and post to the channel', async () => {
    await checkStaffLogSetup(server());
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('warns when the bot lacks View Audit Log', async () => {
    await checkStaffLogSetup(server({ server: ALL.slice(1) }));
    expect(warnings()).toEqual([expect.stringContaining('View Audit Log')]);
  });

  it('warns about a channel that is missing or not a text channel', async () => {
    configManager.config.moderation.modLogChannelId = '404';
    await checkStaffLogSetup(server());
    expect(logger.warn).toHaveBeenLastCalledWith(expect.stringContaining('not a channel'), {
      channelId: '404',
    });

    configManager.config.moderation.modLogChannelId = MOD_LOG;
    await checkStaffLogSetup(server({ type: ChannelType.GuildAnnouncement }));
    expect(logger.warn).toHaveBeenLastCalledWith(expect.stringContaining('not a text channel'), {
      channelId: MOD_LOG,
      type: ChannelType.GuildAnnouncement,
    });
  });

  it('names the permissions the bot lacks in the channel', async () => {
    await checkStaffLogSetup(server({ channel: [PermissionFlagsBits.ViewChannel] }));
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('cannot post'), {
      channelId: MOD_LOG,
      missing: ['SendMessages', 'EmbedLinks'],
    });
  });

  it('warns when the bot may post in the channel but not embed links', async () => {
    await checkStaffLogSetup(
      server({ channel: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages] })
    );
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('cannot post'), {
      channelId: MOD_LOG,
      missing: ['EmbedLinks'],
    });
  });

  it('checks no channel when none is set', async () => {
    configManager.config.moderation.modLogChannelId = undefined;
    await checkStaffLogSetup(server({ type: ChannelType.GuildVoice }));
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
