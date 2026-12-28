import {
  ChannelType,
  EmbedBuilder,
  escapeMarkdown,
  PermissionFlagsBits,
  type Guild,
  type GuildMember,
  type PartialGuildMember,
  type TextChannel,
  type User,
} from 'discord.js';
import configManager from '../config/config.js';
import moderationLogRepo from '../db/repositories/moderation-log-repository.js';
import logger from './logger.js';
import { t } from './i18n.js';
import type { BotRoleProblem } from './reaction-roles.js';
import type { ReactionChange } from './reaction-role-manager.js';
import type { Departure } from './member-departure.js';
import type { RoleRef, StaffAction } from './staff-actions.js';
import type {
  ModerationActorType,
  ModerationEventType,
  ModerationSeverity,
  ReactionRoleRow,
} from '../types/database.js';

/**
 * Entries for the server's staff about what happened besides moderation by the
 * bot: roles handed out through reactions, changes to the reaction-role
 * bindings, a cleared database, members who left, and what staff, other bots
 * and AutoMod did to members in Discord itself. Each one goes to the
 * dashboard's event log and, when MOD_LOG_CHANNEL_ID is set, to the mod-log
 * channel, as moderation does.
 */

/** Why bindings were removed without anyone running /reactionrole remove. */
export type ForgetCause =
  | 'messageDeleted'
  | 'roleDeleted'
  | 'messageDeletedOffline'
  | 'roleDeletedOffline';

/** Why a reaction role could not be granted or removed. */
export type RoleFailure =
  | { kind: 'roleMissing' }
  | { kind: 'problem'; problem: BotRoleProblem }
  | { kind: 'discord'; error: string };

/** Who did something, as the log names them; a partial user may lack a tag. */
interface Who {
  id: string;
  tag: string | null;
}

/** Someone an audit-log entry names, looked up for a name. */
export interface Person extends Who {
  bot: boolean;
}

/** Who did what to whom, from one audit-log entry. */
export interface StaffActionContext {
  executor: Person | null;
  target: Person | null;
  reason: string | null;
  auditLogEntryId: string;
}

/** One row of the dashboard's event log. */
interface Row {
  guild: Guild;
  eventType: ModerationEventType;
  severity: ModerationSeverity;
  actorType: ModerationActorType;
  actor?: Who | null;
  /** Shown when there is no actor, or in place of its tag. */
  actorLabel?: string;
  target?: Who | null;
  channelId?: string | null;
  action: string;
  reason: string | null;
  metadata: Record<string, unknown>;
}

interface Entry extends Row {
  embed: EmbedBuilder;
}

type Field = { name: string; value: string; inline?: boolean };

const COLOR = {
  grant: 0x2ecc71,
  revoke: 0x95a5a6,
  failure: 0xe67e22,
  binding: 0x3498db,
  flush: 0xe74c3c,
  left: 0x95a5a6,
  removed: 0xe74c3c,
};

async function record(row: Row): Promise<void> {
  await moderationLogRepo.record({
    guildId: row.guild.id,
    eventType: row.eventType,
    severity: row.severity,
    actorType: row.actorType,
    actorId: row.actor?.id ?? null,
    actorLabel: row.actorLabel ?? row.actor?.tag ?? row.actor?.id ?? null,
    targetUserId: row.target?.id ?? null,
    targetUsername: row.target?.tag ?? null,
    channelId: row.channelId ?? null,
    action: row.action,
    reason: row.reason,
    metadata: row.metadata,
  });
}

async function write(entry: Entry): Promise<void> {
  await record(entry);
  await postToModLog(entry.guild, entry.embed.setTimestamp(), entry.eventType);
}

/** Send an embed to the mod-log channel, when one is configured. */
async function postToModLog(guild: Guild, embed: EmbedBuilder, what: string): Promise<void> {
  const channelId = configManager.config.moderation.modLogChannelId;
  if (!channelId) return;
  const channel = guild.channels.cache.get(channelId);
  if (!channel || channel.type !== ChannelType.GuildText) return;
  try {
    await (channel as TextChannel).send({ embeds: [embed] });
  } catch (error) {
    logger.error('Failed to send mod-log entry', {
      error: (error as Error).message,
      entry: what,
    });
  }
}

/**
 * Say at startup what would keep entries out of the mod-log channel, or keep
 * the audit log from the bot, instead of losing them without a word.
 */
export async function checkStaffLogSetup(guild: Guild): Promise<void> {
  const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
  if (me && !me.permissions.has(PermissionFlagsBits.ViewAuditLog)) {
    logger.warn(
      'Staff log: the bot lacks View Audit Log. Departures cannot tell a kick, ban or prune from leaving, and what staff do in Discord is not logged'
    );
  }
  const channelId = configManager.config.moderation.modLogChannelId;
  if (!channelId) return;
  const channel = guild.channels.cache.get(channelId);
  if (!channel) {
    logger.warn(
      'Staff log: MOD_LOG_CHANNEL_ID is not a channel of the server; entries go to the dashboard only',
      { channelId }
    );
    return;
  }
  if (channel.type !== ChannelType.GuildText) {
    logger.warn(
      'Staff log: MOD_LOG_CHANNEL_ID is not a text channel; entries go to the dashboard only',
      { channelId, type: channel.type }
    );
    return;
  }
  // Every entry is an embed, and Discord refuses one without Embed Links.
  const missing = me
    ? channel
        .permissionsFor(me)
        .missing([
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.EmbedLinks,
        ])
    : [];
  if (missing.length > 0) {
    logger.warn('Staff log: the bot cannot post to the mod-log channel', { channelId, missing });
  }
}

function messageLink(row: ReactionRoleRow): string {
  return `https://discord.com/channels/${row.guild_id}/${row.channel_id}/${row.message_id}`;
}

/** As many whole items as fit in one embed field. */
export function fitField(items: string[]): string {
  let out = '';
  for (const item of items) {
    const next = out ? `${out} ${item}` : item;
    if (next.length > 1020) return `${out} …`;
    out = next;
  }
  return out;
}

/** Role mentions that fit in one embed field, whole ones only. */
function mentionList(roleIds: string[]): string {
  return fitField(roleIds.map((id) => `<@&${id}>`));
}

function userValue(user: Who): string {
  return `${user.tag ?? user.id} (${user.id})`;
}

/** What a binding gives, as the mod-log shows it: a role mention or a command. */
function bindingTarget(guild: Guild, row: ReactionRoleRow): string {
  if (row.command !== null) return `/${row.command}`;
  if (row.role_id !== null && guild.roles.cache.has(row.role_id)) return `<@&${row.role_id}>`;
  return `@${t('commands.reactionrole.deletedRole')}`;
}

/** The same as plain text, for the dashboard, which shows a mention as written. */
function bindingTargetText(guild: Guild, row: ReactionRoleRow): string {
  if (row.command !== null) return `/${row.command}`;
  const role = row.role_id !== null ? guild.roles.cache.get(row.role_id) : undefined;
  return `@${role?.name ?? t('commands.reactionrole.deletedRole')}`;
}

function bindingMetadata(row: ReactionRoleRow): Record<string, unknown> {
  return {
    bindingId: row.id,
    emoji: row.emoji_display,
    roleId: row.role_id,
    command: row.command,
    channelId: row.channel_id,
    messageId: row.message_id,
  };
}

/** A member got or lost a role by reacting. */
export async function logReactionRole(
  guild: Guild,
  member: GuildMember,
  row: ReactionRoleRow,
  roleId: string,
  change: ReactionChange
): Promise<void> {
  const grant = change === 'add';
  const roleName = guild.roles.cache.get(roleId)?.name ?? roleId;
  await write({
    guild,
    eventType: grant ? 'role_grant' : 'role_revoke',
    severity: 'info',
    actorType: 'system',
    actorLabel: t('reactionRoles.log.actor'),
    target: member.user,
    action: grant ? 'grant' : 'revoke',
    reason: t(grant ? 'reactionRoles.auditGrant' : 'reactionRoles.auditRevoke', {
      emoji: row.emoji_display,
    }),
    metadata: { ...bindingMetadata(row), roleName },
    embed: new EmbedBuilder()
      .setColor(grant ? COLOR.grant : COLOR.revoke)
      .setTitle(`🎭 ${t(grant ? 'reactionRoles.log.grantedTitle' : 'reactionRoles.log.revokedTitle')}`)
      .addFields(
        { name: t('moderation.fields.user'), value: userValue(member.user), inline: true },
        { name: t('reactionRoles.log.fields.role'), value: `<@&${roleId}>`, inline: true },
        { name: t('reactionRoles.log.fields.reaction'), value: `${row.emoji_display} ${messageLink(row)}` }
      ),
  });
}

function failureText(failure: RoleFailure): string {
  switch (failure.kind) {
    case 'roleMissing':
      return t('reactionRoles.log.problems.roleMissing');
    case 'problem':
      return t(`reactionRoles.log.problems.${failure.problem}`);
    case 'discord':
      return t('reactionRoles.log.problems.discord', { error: failure.error });
  }
}

/** A reaction should have granted or removed a role and could not. */
export async function logReactionRoleFailure(
  guild: Guild,
  member: GuildMember,
  row: ReactionRoleRow,
  roleId: string,
  change: ReactionChange,
  failure: RoleFailure
): Promise<void> {
  const grant = change === 'add';
  const problem = failureText(failure);
  await write({
    guild,
    eventType: 'role_failed',
    severity: 'medium',
    actorType: 'system',
    actorLabel: t('reactionRoles.log.actor'),
    target: member.user,
    action: grant ? 'grant' : 'revoke',
    reason: problem,
    metadata: bindingMetadata(row),
    embed: new EmbedBuilder()
      .setColor(COLOR.failure)
      .setTitle(
        `⚠️ ${t(grant ? 'reactionRoles.log.grantFailedTitle' : 'reactionRoles.log.revokeFailedTitle')}`
      )
      .addFields(
        { name: t('moderation.fields.user'), value: userValue(member.user), inline: true },
        {
          name: t('reactionRoles.log.fields.role'),
          value: failure.kind === 'roleMissing' ? roleId : `<@&${roleId}>`,
          inline: true,
        },
        { name: t('reactionRoles.log.fields.reaction'), value: `${row.emoji_display} ${messageLink(row)}` },
        { name: t('moderation.fields.problem'), value: problem.slice(0, 1024) }
      ),
  });
}

/** A member of staff added or removed a binding with /reactionrole. */
export async function logBindingChange(
  guild: Guild,
  row: ReactionRoleRow,
  actor: User,
  change: ReactionChange
): Promise<void> {
  const added = change === 'add';
  const target = bindingTarget(guild, row);
  await write({
    guild,
    eventType: 'reaction_role',
    severity: 'low',
    actorType: 'human',
    actor,
    action: added ? 'bind' : 'unbind',
    reason: `#${row.id}: ${row.emoji_display} → ${bindingTargetText(guild, row)}`,
    metadata: bindingMetadata(row),
    embed: new EmbedBuilder()
      .setColor(COLOR.binding)
      .setTitle(`🎭 ${t(added ? 'reactionRoles.log.boundTitle' : 'reactionRoles.log.unboundTitle')}`)
      .addFields(
        { name: t('reactionRoles.log.fields.binding'), value: `#${row.id}`, inline: true },
        { name: t('moderation.fields.moderator'), value: userValue(actor), inline: true },
        { name: t('reactionRoles.log.fields.gives'), value: target, inline: true },
        { name: t('reactionRoles.log.fields.reaction'), value: `${row.emoji_display} ${messageLink(row)}` }
      ),
  });
}

/** Bindings dropped because their message or role is gone. */
export async function logBindingsForgotten(
  guild: Guild,
  rows: ReactionRoleRow[],
  cause: ForgetCause
): Promise<void> {
  if (rows.length === 0) return;
  const reason = t(`reactionRoles.log.forgetCause.${cause}`);
  const lines = rows.map(
    (row) => `#${row.id}: ${row.emoji_display} → ${bindingTarget(guild, row)}`
  );
  let list = lines.join('\n');
  if (list.length > 1024) list = `${list.slice(0, 1020)}\n…`;
  await write({
    guild,
    eventType: 'reaction_role',
    severity: 'low',
    actorType: 'system',
    actorLabel: t('reactionRoles.log.actor'),
    action: 'forget',
    reason,
    metadata: { cause, bindings: rows.map(bindingMetadata) },
    embed: new EmbedBuilder()
      .setColor(COLOR.revoke)
      .setTitle(`🗑️ ${t('reactionRoles.log.forgottenTitle')}`)
      .addFields(
        { name: t('reactionRoles.log.fields.bindings'), value: list },
        { name: t('moderation.fields.reason'), value: reason }
      ),
  });
}

/** An admin cleared the bot's data with /flushdb. */
export async function logDatabaseFlush(
  guild: Guild,
  actor: User,
  conversationMessages: number
): Promise<void> {
  const reason = t('commands.flushdb.logDeleted', { count: conversationMessages });
  await write({
    guild,
    eventType: 'data_flush',
    severity: 'high',
    actorType: 'human',
    actor,
    action: 'flush',
    reason,
    metadata: { conversationMessages },
    embed: new EmbedBuilder()
      .setColor(COLOR.flush)
      .setTitle(`🧹 ${t('commands.flushdb.logTitle')}`)
      .addFields(
        { name: t('moderation.fields.moderator'), value: userValue(actor) },
        { name: t('commands.flushdb.logDeletedField'), value: reason }
      ),
  });
}

function departureText(departure: Exclude<Departure, { kind: 'byBot' }>): string {
  switch (departure.kind) {
    case 'left':
      return t('memberLeave.left');
    case 'kicked':
    case 'banned': {
      const moderator = departure.executor?.tag ?? t('memberLeave.unknownModerator');
      return departure.reason
        ? t(`memberLeave.${departure.kind}Reason`, { moderator, reason: departure.reason })
        : t(`memberLeave.${departure.kind}`, { moderator });
    }
    case 'pruned':
      return t('memberLeave.pruned', {
        moderator: departure.executor?.tag ?? t('memberLeave.unknownModerator'),
        count: departure.days,
      });
    case 'unknown':
      return t('memberLeave.unknown', { error: departure.error });
  }
}

/** Who acted, as the dashboard sorts it: another bot or an integration is the system. */
function actorTypeOf(user: { bot?: boolean | null } | null): ModerationActorType {
  return user?.bot ? 'system' : 'human';
}

/** A member joined the server; how old their account is helps to spot a raid. */
export async function logMemberJoin(member: GuildMember): Promise<void> {
  const created = member.user.createdTimestamp;
  await write({
    guild: member.guild,
    eventType: 'member_join',
    severity: 'info',
    actorType: actorTypeOf(member.user),
    actor: member.user,
    target: member.user,
    action: 'join',
    reason: t('memberJoin.created', { date: new Date(created) }),
    metadata: { accountCreatedAt: new Date(created).toISOString(), bot: member.user.bot },
    embed: new EmbedBuilder()
      .setColor(COLOR.grant)
      .setTitle(`📥 ${t('memberJoin.title')}`)
      .addFields(
        { name: t('moderation.fields.user'), value: userValue(member.user), inline: true },
        {
          name: t('memberJoin.fields.created'),
          value: `<t:${Math.floor(created / 1000)}:R>`,
          inline: true,
        }
      ),
  });
}

/**
 * A member left the server, on their own or removed by someone other than the
 * bot (the bot logs its own kicks and bans as moderation).
 */
export async function logMemberLeave(
  guild: Guild,
  member: GuildMember | PartialGuildMember,
  departure: Exclude<Departure, { kind: 'byBot' }>
): Promise<void> {
  const cause = departureText(departure);
  const removed =
    departure.kind === 'kicked' || departure.kind === 'banned' || departure.kind === 'pruned';
  // A member the bot had not cached arrives without join date or roles.
  const roles = member.partial
    ? null
    : [...member.roles.cache.values()].filter((role) => role.id !== guild.id);
  const joinedAt = member.joinedTimestamp;
  const actor = removed ? departure.executor : departure.kind === 'left' ? member.user : null;
  await write({
    guild,
    eventType: 'member_leave',
    severity: removed ? 'medium' : departure.kind === 'left' ? 'info' : 'low',
    actorType: departure.kind === 'unknown' ? 'system' : actorTypeOf(actor),
    actor,
    actorLabel: removed && !departure.executor ? t('memberLeave.unknownModerator') : undefined,
    target: member.user,
    action: { left: 'left', kicked: 'kick', banned: 'ban', pruned: 'prune', unknown: 'unknown' }[
      departure.kind
    ],
    reason: cause,
    metadata: {
      joinedAt: joinedAt ? new Date(joinedAt).toISOString() : null,
      roles: roles?.map((role) => ({ id: role.id, name: role.name })) ?? null,
    },
    embed: new EmbedBuilder()
      .setColor(removed ? COLOR.removed : departure.kind === 'left' ? COLOR.left : COLOR.failure)
      .setTitle(`📤 ${t('memberLeave.title')}`)
      .addFields(
        { name: t('moderation.fields.user'), value: userValue(member.user), inline: true },
        {
          name: t('memberLeave.fields.joined'),
          value: joinedAt ? `<t:${Math.floor(joinedAt / 1000)}:R>` : t('memberLeave.notKnown'),
          inline: true,
        },
        { name: t('memberLeave.fields.cause'), value: cause.slice(0, 1024) },
        {
          name: t('memberLeave.fields.roles'),
          value:
            roles === null
              ? t('memberLeave.notKnown')
              : roles.length === 0
                ? t('memberLeave.noRoles')
                : mentionList(roles.map((role) => role.id)),
        }
      ),
  });
}

// ── What staff, other bots and AutoMod do in Discord itself ──────────────────

const STAFF_COLOR = {
  mute: 0x9b59b6,
  unmute: 0x2ecc71,
  nickname: 0x3498db,
  ban: 0xe74c3c,
  unban: 0x2ecc71,
  prune: 0xe74c3c,
  delete: 0x95a5a6,
  automod: 0xe67e22,
};

/** Roles as the mod-log shows them: a mention, or the name of a deleted role. */
function roleList(guild: Guild, roles: RoleRef[]): string {
  return fitField(
    roles.map((role) => (guild.roles.cache.has(role.id) ? `<@&${role.id}>` : `@${role.name}`))
  );
}

/** The same as plain text, for the dashboard, which shows a mention as written. */
function roleNames(roles: RoleRef[]): string {
  return roles.map((role) => `@${role.name}`).join(', ');
}

function withReason(text: string, reason: string | null): string {
  return reason ? t('staffLog.withReason', { text, reason }) : text;
}

function nickValue(nick: string | null): string {
  return nick === null ? t('staffLog.none') : escapeMarkdown(nick);
}

/**
 * Something staff, another bot, an integration or AutoMod did in Discord
 * itself, read from the server's audit log. One embed per audit-log entry; a
 * role change that adds and removes roles at once is a row of each type in the
 * dashboard.
 */
export async function logStaffAction(
  guild: Guild,
  action: StaffAction,
  context: StaffActionContext
): Promise<void> {
  const { executor, target, reason } = context;
  const automod = action.kind === 'automod';
  const base = {
    guild,
    actorType: automod ? 'system' : actorTypeOf(executor),
    actor: automod ? null : executor,
    actorLabel: automod
      ? t('staffLog.automod.actor')
      : executor
        ? undefined
        : t('staffLog.unknownActor'),
    target,
  };
  const metadata = { source: 'discord', auditLogEntryId: context.auditLogEntryId };
  const who: Field[] = [];
  if (target) who.push({ name: t('moderation.fields.user'), value: userValue(target), inline: true });
  if (!automod) {
    who.push({
      name: t('moderation.fields.moderator'),
      value: executor ? userValue(executor) : t('staffLog.unknownActor'),
      inline: true,
    });
  }
  const reasonField = (fallback?: string): Field[] => {
    const text = reason ?? fallback;
    return text ? [{ name: t('moderation.fields.reason'), value: text.slice(0, 1024) }] : [];
  };
  const channelField = (id: string | null): Field[] =>
    id ? [{ name: t('moderation.fields.channel'), value: `<#${id}>`, inline: true }] : [];

  const rows: Row[] = [];
  const embed = new EmbedBuilder().setFooter({ text: t('staffLog.footer') });
  switch (action.kind) {
    case 'roles': {
      const { added, removed } = action;
      if (added.length > 0) {
        rows.push({
          ...base,
          eventType: 'role_grant',
          severity: 'info',
          action: 'grant',
          reason: withReason(roleNames(added), reason),
          metadata: { ...metadata, roles: added },
        });
      }
      if (removed.length > 0) {
        rows.push({
          ...base,
          eventType: 'role_revoke',
          severity: 'info',
          action: 'revoke',
          reason: withReason(roleNames(removed), reason),
          metadata: { ...metadata, roles: removed },
        });
      }
      const both = added.length > 0 && removed.length > 0;
      embed
        .setColor(both ? COLOR.binding : added.length > 0 ? COLOR.grant : COLOR.revoke)
        .setTitle(`🎭 ${t('staffLog.rolesTitle')}`)
        .addFields(
          ...who,
          ...(added.length > 0
            ? [{ name: t('staffLog.fields.added'), value: roleList(guild, added) }]
            : []),
          ...(removed.length > 0
            ? [{ name: t('staffLog.fields.removed'), value: roleList(guild, removed) }]
            : []),
          ...reasonField()
        );
      break;
    }
    case 'timeout': {
      rows.push({
        ...base,
        eventType: 'mute',
        severity: 'medium',
        action: 'timeout',
        reason,
        metadata: { ...metadata, until: action.until },
      });
      const until = Date.parse(action.until);
      embed
        .setColor(STAFF_COLOR.mute)
        .setTitle(`🔨 ${t('moderation.mute.logTitle')}`)
        .addFields(
          ...who,
          ...(Number.isNaN(until)
            ? []
            : [
                {
                  name: t('moderation.fields.expires'),
                  value: `<t:${Math.floor(until / 1000)}:R>`,
                  inline: true,
                },
              ]),
          ...reasonField(t('moderation.noReason'))
        );
      break;
    }
    case 'timeoutLifted':
      rows.push({ ...base, eventType: 'unmute', severity: 'info', action: 'unmute', reason, metadata });
      embed
        .setColor(STAFF_COLOR.unmute)
        .setTitle(`🔨 ${t('moderation.unmute.logTitle')}`)
        .addFields(...who, ...reasonField());
      break;
    case 'nickname': {
      const change = `${action.before ?? t('staffLog.none')} → ${action.after ?? t('staffLog.none')}`;
      rows.push({
        ...base,
        eventType: 'nickname',
        severity: 'info',
        action: 'nickname',
        reason: withReason(change, reason),
        metadata: { ...metadata, before: action.before, after: action.after },
      });
      embed
        .setColor(STAFF_COLOR.nickname)
        .setTitle(`✏️ ${t('staffLog.nicknameTitle')}`)
        .addFields(
          ...who,
          { name: t('staffLog.fields.before'), value: nickValue(action.before), inline: true },
          { name: t('staffLog.fields.after'), value: nickValue(action.after), inline: true },
          ...reasonField()
        );
      break;
    }
    case 'ban':
      rows.push({ ...base, eventType: 'ban', severity: 'high', action: 'ban', reason, metadata });
      embed
        .setColor(STAFF_COLOR.ban)
        .setTitle(`🔨 ${t('moderation.ban.logTitle')}`)
        .addFields(...who, ...reasonField(t('moderation.noReason')));
      break;
    case 'unban':
      rows.push({ ...base, eventType: 'unban', severity: 'info', action: 'unban', reason, metadata });
      embed
        .setColor(STAFF_COLOR.unban)
        .setTitle(`🔨 ${t('moderation.unban.logTitle')}`)
        .addFields(...who, ...reasonField(t('moderation.noReason')));
      break;
    case 'prune':
      rows.push({
        ...base,
        eventType: 'prune',
        severity: 'medium',
        action: 'prune',
        reason: withReason(
          t('staffLog.pruneReason', { removed: action.removed, count: action.days }),
          reason
        ),
        metadata: { ...metadata, removed: action.removed, days: action.days },
      });
      embed
        .setColor(STAFF_COLOR.prune)
        .setTitle(`🔨 ${t('staffLog.pruneTitle')}`)
        .addFields(
          ...who,
          { name: t('staffLog.fields.membersRemoved'), value: String(action.removed), inline: true },
          {
            name: t('staffLog.fields.inactiveFor'),
            value: t('staffLog.days', { count: action.days }),
            inline: true,
          },
          ...reasonField()
        );
      break;
    case 'messageDelete':
      rows.push({
        ...base,
        eventType: 'delete',
        severity: 'low',
        action: 'delete',
        channelId: action.channelId,
        reason,
        metadata: { ...metadata, count: action.count },
      });
      embed
        .setColor(STAFF_COLOR.delete)
        .setTitle(t('moderation.delete.logTitle'))
        .addFields(
          ...who,
          ...channelField(action.channelId),
          ...(action.count > 1
            ? [
                {
                  name: t('staffLog.fields.messages'),
                  value: t('staffLog.messages', { count: action.count }),
                  inline: true,
                },
              ]
            : []),
          ...reasonField()
        );
      break;
    case 'bulkDelete': {
      const messages = t('staffLog.messages', { count: action.count });
      rows.push({
        ...base,
        eventType: 'delete',
        severity: 'low',
        action: 'bulk_delete',
        channelId: action.channelId,
        reason: withReason(messages, reason),
        metadata: { ...metadata, count: action.count },
      });
      embed
        .setColor(STAFF_COLOR.delete)
        .setTitle(`🗑️ ${t('staffLog.bulkDeleteTitle')}`)
        .addFields(
          ...who,
          ...channelField(action.channelId),
          { name: t('staffLog.fields.messages'), value: messages, inline: true },
          ...reasonField()
        );
      break;
    }
    case 'automod': {
      const rule = action.rule ?? t('staffLog.automod.unknownRule');
      rows.push({
        ...base,
        eventType: 'automod',
        severity: action.action === 'block' || action.action === 'flag' ? 'low' : 'medium',
        action: action.action,
        channelId: action.channelId,
        reason: t('staffLog.automod.rule', { rule }),
        // Whom Discord names as the one who did it on these entries is kept
        // here: the mod-log names AutoMod.
        metadata: { ...metadata, rule: action.rule, executorId: executor?.id ?? null },
      });
      embed
        .setColor(STAFF_COLOR.automod)
        .setTitle(`🛡️ ${t(`staffLog.automod.${action.action}`)}`)
        .addFields(
          ...who,
          { name: t('staffLog.fields.rule'), value: rule.slice(0, 1024), inline: true },
          ...channelField(action.channelId)
        );
      break;
    }
  }
  for (const row of rows) await record(row);
  await postToModLog(guild, embed.setTimestamp(), rows[0]?.eventType ?? action.kind);
}
