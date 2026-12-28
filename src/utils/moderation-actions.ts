import {
  EmbedBuilder,
  ChannelType,
  DiscordAPIError,
  RESTJSONErrorCodes,
  type Client,
  type Guild,
  type GuildMember,
  type Message,
  type User,
  type TextChannel,
} from 'discord.js';
import logger from './logger.js';
import { t } from './i18n.js';
import warningRepo from '../db/repositories/warning-repository.js';
import aiModMuteRepo from '../db/repositories/ai-mod-mute-repository.js';
import moderationLogRepo from '../db/repositories/moderation-log-repository.js';
import db from '../db/connection.js';
import configManager from '../config/config.js';
import type {
  ModerationActorType,
  ModerationEventType,
  ModerationSeverity,
} from '../types/database.js';

/**
 * Shared moderation action layer.
 *
 * These functions perform moderation actions and are deliberately
 * caller-agnostic: they take a resolved guild/target plus an `Actor`
 * descriptor, and never depend on a slash `interaction` or a `Message`.
 * Both the slash command handlers and the future AI-driven automated
 * moderation path (issue #16) call into this module.
 */

/** Who is performing the action — a human moderator or an automated source. */
export interface Actor {
  /** Discord user ID (used for the `issued_by` column on warnings). */
  id: string;
  /** Human-readable label shown in the mod-log (e.g. a tag or "AI moderation"). */
  label: string;
  /**
   * Origin of the action, recorded on the dashboard event log. Defaults to
   * `human`; the AI moderation path sets `ai`. Used to distinguish manual and
   * automated moderation in the dashboard.
   */
  type?: ModerationActorType;
}

/**
 * Static descriptor for a moderation action: how it appears in the Discord
 * mod-log embed (`title`) plus how it is classified on the dashboard event log
 * (`eventType`, `action`, `severity`).
 */
interface ModLogDescriptor {
  title: string;
  eventType: ModerationEventType;
  action: string;
  severity: ModerationSeverity;
}

/** Somebody an entry names. Without a name from Discord the ID stands for it. */
interface Named {
  id: string;
  tag: string | null;
}

export interface ActionResult {
  success: boolean;
  /** Plain-text message — used for failures / denials. */
  content?: string;
  /** Success embed. */
  embed?: EmbedBuilder;
  /** Set when the escalation ladder auto-banned the user as part of this warn. */
  autoBan?: ActionResult;
  /** Set when the escalation ladder auto-muted the user as part of this warn. */
  autoMute?: ActionResult;
  /** What should have followed from this warn and could not be carried out. */
  failedStep?: { name: string; problem: string };
  /** When a timeout that was set ends, epoch ms. */
  mutedUntil?: number;
}

const MAX_TIMEOUT_MS = 28 * 24 * 60 * 60 * 1000;

// ── Duration parsing ─────────────────────────────────────────────────────────

export function parseDuration(input: string): number | null {
  const match = input.match(/^(\d+)([smhd])$/);
  if (!match) return null;
  const value = parseInt(match[1], 10);
  const unit = match[2];
  switch (unit) {
    case 's':
      return value * 1000;
    case 'm':
      return value * 60 * 1000;
    case 'h':
      return value * 60 * 60 * 1000;
    case 'd':
      return value * 24 * 60 * 60 * 1000;
    default:
      return null;
  }
}

export function formatDuration(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days > 0) return `${days}d ${hours % 24}h`;
  if (hours > 0) return `${hours}h ${minutes % 60}m`;
  if (minutes > 0) return `${minutes}m ${seconds % 60}s`;
  return `${seconds}s`;
}

/** Whether Discord takes a timeout of this length: more than nothing, up to 28 days. */
export function isTimeoutLength(durationMs: number | null): durationMs is number {
  return durationMs !== null && durationMs > 0 && durationMs <= MAX_TIMEOUT_MS;
}

// ── Guild / member resolution ────────────────────────────────────────────────

/** Resolve the single configured server (`DISCORD_SERVER_ID`). */
export function getConfiguredGuild(client: Client): Guild | null {
  const serverId = configManager.config.discord.serverId;
  return client.guilds.cache.get(serverId) ?? null;
}

/** Fetch a user as a member of the given guild, or null if not a member. */
export async function resolveInvokingMember(
  guild: Guild,
  userId: string
): Promise<GuildMember | null> {
  return guild.members.fetch(userId).catch(() => null);
}

/** What Discord answers for somebody who is not on the server. */
const NOT_A_MEMBER = new Set<unknown>([
  RESTJSONErrorCodes.UnknownMember,
  RESTJSONErrorCodes.UnknownUser,
]);

/**
 * The member, or null when they are not on the server. Throws when Discord does
 * not say, for a caller that would otherwise take a lost request for somebody
 * who has left.
 */
export async function fetchMember(
  guild: Guild,
  userId: string
): Promise<GuildMember | null> {
  try {
    return await guild.members.fetch(userId);
  } catch (error) {
    if (error instanceof DiscordAPIError && NOT_A_MEMBER.has(error.code)) return null;
    throw error;
  }
}

/** When the member's timeout ends, epoch ms. Discord keeps the end of one that is over. */
export function timeoutEnd(member: GuildMember): number {
  return member.communicationDisabledUntilTimestamp ?? 0;
}

// ── Validation helpers ───────────────────────────────────────────────────────

export function canModerate(moderator: GuildMember, target: GuildMember): boolean {
  if (target.id === moderator.guild.ownerId) return false;
  if (target.id === moderator.id) return false;
  // The owner outranks every role, as on Discord itself — including when they
  // hold no role at all.
  if (moderator.id === moderator.guild.ownerId) return true;
  if (target.roles.highest.position >= moderator.roles.highest.position)
    return false;
  return true;
}

/**
 * Check that `member` holds `requiredPerm` and outranks `target`.
 * Returns an error `ActionResult` on failure, or `null` when the check passes.
 */
export function checkBasePermissions(
  member: GuildMember,
  target: GuildMember,
  requiredPerm: bigint
): ActionResult | null {
  if (!member.permissions.has(requiredPerm)) {
    return { success: false, content: t('errors.missingPermission') };
  }
  if (!canModerate(member, target)) {
    if (target.id === member.id) {
      return { success: false, content: t('moderation.errors.selfAction') };
    }
    if (target.id === member.guild.ownerId) {
      return { success: false, content: t('moderation.errors.ownerAction') };
    }
    return { success: false, content: t('moderation.errors.hierarchy') };
  }
  return null;
}

// ── Mod-log + embeds ─────────────────────────────────────────────────────────

async function sendModLog(
  guild: Guild,
  descriptor: ModLogDescriptor,
  target: Named,
  reason: string,
  actor: Actor,
  extra?: { metadata?: Record<string, unknown> }
): Promise<void> {
  // Persist to the dashboard event log first, independent of whether a Discord
  // mod-log channel is configured — the dashboard must see every action even on
  // servers that don't route mod-logs to a channel.
  await moderationLogRepo.record({
    guildId: guild.id,
    eventType: descriptor.eventType,
    severity: descriptor.severity,
    actorType: actor.type ?? 'human',
    actorId: actor.id,
    actorLabel: actor.label,
    targetUserId: target.id,
    targetUsername: target.tag,
    action: descriptor.action,
    reason: reason || null,
    metadata: extra?.metadata,
  });

  const modLogChannelId = configManager.config.moderation.modLogChannelId;
  if (!modLogChannelId) return;

  try {
    const channel = guild.channels.cache.get(modLogChannelId);
    if (!channel || channel.type !== ChannelType.GuildText) return;

    const embed = new EmbedBuilder()
      .setColor(0xe74c3c)
      .setTitle(`🔨 ${descriptor.title}`)
      .addFields(
        {
          name: t('moderation.fields.user'),
          value: `${target.tag ?? target.id} (${target.id})`,
          inline: true,
        },
        { name: t('moderation.fields.moderator'), value: actor.label, inline: true },
        { name: t('moderation.fields.reason'), value: reason || t('moderation.noReason') }
      )
      .setTimestamp();

    await (channel as TextChannel).send({ embeds: [embed] });
  } catch (error) {
    logger.error('Failed to send mod-log entry', {
      error: (error as Error).message,
      action: descriptor.action,
      targetId: target.id,
    });
  }
}

export function buildModEmbed(
  action: string,
  target: Named,
  reason: string,
  color: number,
  extraFields?: { name: string; value: string; inline?: boolean }[]
): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(color)
    .setTitle(`✅ ${action}`)
    .addFields(
      {
        name: t('moderation.fields.user'),
        value: `${target.tag ?? target.id} (${target.id})`,
        inline: true,
      },
      {
        name: t('moderation.fields.reason'),
        value: reason || t('moderation.noReason'),
        inline: true,
      }
    )
    .setTimestamp();

  if (extraFields) embed.addFields(extraFields);
  return embed;
}

/**
 * DM the moderated user with the action, reason and any extra detail
 * (e.g. duration). Returns whether the DM was delivered. Must be called
 * *before* a kick/ban — afterwards the bot shares no guild with the user.
 */
async function notifyTarget(
  user: User,
  guildName: string,
  title: string,
  color: number,
  reason: string,
  extraFields: { name: string; value: string }[] = [],
  footer?: string
): Promise<boolean> {
  if (user.bot) return false;
  try {
    const dm = await user.createDM();
    await dm.send({
      embeds: [
        {
          color,
          title,
          fields: [
            { name: t('moderation.fields.server'), value: guildName },
            {
              name: t('moderation.fields.reason'),
              value: reason || t('moderation.noReason'),
            },
            ...extraFields,
          ],
          ...(footer ? { footer: { text: footer } } : {}),
          timestamp: new Date().toISOString(),
        },
      ],
    });
    return true;
  } catch (error) {
    logger.warn('Could not DM moderated user', {
      userId: user.id,
      error: (error as Error).message,
    });
    return false;
  }
}

/** Field shown on the moderator-facing embed reporting DM delivery. */
function dmStatusField(dmSent: boolean): { name: string; value: string; inline: boolean } {
  return {
    name: t('moderation.fields.dm'),
    value: dmSent ? t('moderation.dmDelivered') : t('moderation.dmNotDelivered'),
    inline: true,
  };
}

// ── Actions ──────────────────────────────────────────────────────────────────

export async function applyKick(
  target: GuildMember,
  reason: string,
  actor: Actor
): Promise<ActionResult> {
  if (!target.kickable) {
    return { success: false, content: t('moderation.kick.cannot') };
  }
  // DM before kicking — afterwards the bot shares no guild with the user.
  const dmSent = await notifyTarget(
    target.user,
    target.guild.name,
    t('moderation.kick.dmTitle'),
    0xf39c12,
    reason
  );
  try {
    await target.kick(reason);
  } catch (error) {
    logger.error('Kick failed', { targetId: target.id, error: (error as Error).message });
    return {
      success: false,
      content: t('moderation.kick.failed', { error: (error as Error).message }),
    };
  }
  await sendModLog(
    target.guild,
    {
      title: t('moderation.kick.logTitle'),
      eventType: 'kick',
      action: 'kick',
      severity: 'medium',
    },
    target.user,
    reason,
    actor
  );
  return {
    success: true,
    embed: buildModEmbed(t('moderation.kick.done'), target.user, reason, 0xf39c12, [
      dmStatusField(dmSent),
    ]),
  };
}

export async function applyBan(
  target: GuildMember,
  reason: string,
  actor: Actor
): Promise<ActionResult> {
  if (!target.bannable) {
    return { success: false, content: t('moderation.ban.cannot') };
  }
  // DM before banning — afterwards the bot shares no guild with the user.
  const dmSent = await notifyTarget(
    target.user,
    target.guild.name,
    t('moderation.ban.dmTitle'),
    0xe74c3c,
    reason,
    [{ name: t('moderation.fields.duration'), value: t('moderation.ban.permanent') }]
  );
  try {
    await target.ban({ reason });
  } catch (error) {
    logger.error('Ban failed', { targetId: target.id, error: (error as Error).message });
    return {
      success: false,
      content: t('moderation.ban.failed', { error: (error as Error).message }),
    };
  }
  await sendModLog(
    target.guild,
    {
      title: t('moderation.ban.logTitle'),
      eventType: 'ban',
      action: 'ban',
      severity: 'high',
    },
    target.user,
    reason,
    actor
  );
  return {
    success: true,
    embed: buildModEmbed(t('moderation.ban.done'), target.user, reason, 0xe74c3c, [
      dmStatusField(dmSent),
    ]),
  };
}

export async function applyUnban(
  guild: Guild,
  userId: string,
  actor: Actor
): Promise<ActionResult> {
  const done = t('moderation.unban.done');
  try {
    await guild.bans.remove(userId, done);
  } catch (error) {
    logger.warn('Unban failed', { userId, error: (error as Error).message });
    return {
      success: false,
      content: t('moderation.unban.failed'),
    };
  }
  // The ban is lifted by now, so a name that cannot be had is no failure.
  const user = await guild.client.users.fetch(userId).catch(() => null);
  const target: Named = { id: userId, tag: user?.tag ?? null };
  await sendModLog(
    guild,
    {
      title: t('moderation.unban.logTitle'),
      eventType: 'unban',
      action: 'unban',
      severity: 'info',
    },
    target,
    done,
    actor
  );
  return {
    success: true,
    embed: buildModEmbed(done, target, done, 0x2ecc71),
  };
}

export async function applyTimeout(
  target: GuildMember,
  durationMs: number,
  reason: string,
  actor: Actor
): Promise<ActionResult> {
  if (!target.moderatable) {
    return { success: false, content: t('moderation.mute.cannot') };
  }
  if (!isTimeoutLength(durationMs)) {
    return { success: false, content: t('moderation.mute.tooLong') };
  }
  const expiresUnix = Math.floor((Date.now() + durationMs) / 1000);
  const dmSent = await notifyTarget(
    target.user,
    target.guild.name,
    t('moderation.mute.dmTitle'),
    0x9b59b6,
    reason,
    [
      { name: t('moderation.fields.duration'), value: formatDuration(durationMs) },
      { name: t('moderation.fields.expires'), value: `<t:${expiresUnix}:R>` },
    ]
  );
  const mutedUntil = Date.now() + durationMs;
  try {
    await target.timeout(durationMs, reason);
  } catch (error) {
    logger.error('Timeout failed', { targetId: target.id, error: (error as Error).message });
    return {
      success: false,
      content: t('moderation.mute.failed', { error: (error as Error).message }),
    };
  }
  // It took the place of an automatic one, if there was one; what the
  // escalation ladder mutes, it records itself.
  await aiModMuteRepo.delete(target.id);
  await sendModLog(
    target.guild,
    {
      title: t('moderation.mute.logTitle'),
      eventType: 'mute',
      action: 'timeout',
      severity: 'medium',
    },
    target.user,
    reason,
    actor,
    { metadata: { durationMs } }
  );
  return {
    success: true,
    mutedUntil,
    embed: buildModEmbed(t('moderation.mute.done'), target.user, reason, 0x9b59b6, [
      {
        name: t('moderation.fields.duration'),
        value: formatDuration(durationMs),
        inline: true,
      },
      {
        name: t('moderation.fields.expires'),
        value: `<t:${expiresUnix}:R>`,
        inline: true,
      },
      dmStatusField(dmSent),
    ]),
  };
}

export async function applyUntimeout(
  target: GuildMember,
  actor: Actor
): Promise<ActionResult> {
  if (!target.moderatable) {
    return { success: false, content: t('moderation.unmute.cannot') };
  }
  if (timeoutEnd(target) <= Date.now()) {
    return { success: false, content: t('moderation.unmute.notMuted') };
  }
  try {
    await target.timeout(null, t('moderation.unmute.auditReason'));
  } catch (error) {
    logger.error('Untimeout failed', { targetId: target.id, error: (error as Error).message });
    return {
      success: false,
      content: t('moderation.unmute.failed', { error: (error as Error).message }),
    };
  }
  // The reconciliation job would put an automatic mute on again.
  await aiModMuteRepo.delete(target.id);
  const done = t('moderation.unmute.done');
  await sendModLog(
    target.guild,
    {
      title: t('moderation.unmute.logTitle'),
      eventType: 'unmute',
      action: 'unmute',
      severity: 'info',
    },
    target.user,
    done,
    actor
  );
  return {
    success: true,
    embed: buildModEmbed(done, target.user, done, 0x2ecc71),
  };
}

export async function applyWarn(
  guild: Guild,
  target: User,
  reason: string,
  actor: Actor
): Promise<ActionResult> {
  if (!db.isAvailable()) {
    return {
      success: false,
      content: t('moderation.warn.databaseUnavailable'),
    };
  }
  if (target.bot) {
    return { success: false, content: t('moderation.warn.botTarget') };
  }

  // Persist first: a warning that failed to save must not be announced.
  const activeWarnings = await warningRepo.addWarning(
    target.id,
    target.username,
    reason,
    actor.id
  );
  if (activeWarnings === 0) {
    return { success: false, content: t('moderation.warn.saveFailed') };
  }

  const dmSent = await notifyTarget(
    target,
    guild.name,
    t('moderation.warn.dmTitle'),
    0xffaa00,
    reason,
    [{ name: t('moderation.fields.expires'), value: t('moderation.warn.expiresValue') }],
    t('moderation.warn.dmFooter')
  );

  await sendModLog(
    guild,
    {
      title: t('moderation.warn.logTitle'),
      eventType: 'warn',
      action: 'warn',
      severity: 'low',
    },
    target,
    reason,
    actor
  );

  const embed = buildModEmbed(t('moderation.warn.done'), target, reason, 0xffaa00, [
    {
      name: t('moderation.fields.activeWarnings'),
      value: `${activeWarnings}`,
      inline: true,
    },
    dmStatusField(dmSent),
  ]);

  // Escalation ladder — runs for every warn regardless of source. AI and human
  // warns share the same warnings table; the threshold queries don't filter by
  // issuer, so they aggregate naturally.
  const escalation = await runEscalationLadder(
    guild,
    target,
    actor,
    activeWarnings
  );
  const result: ActionResult = { success: true, embed, ...escalation };

  const step = escalation.autoBan ?? escalation.autoMute;
  if (step && !step.success) {
    // It has no embed of its own, so the warning's tells the moderator.
    result.failedStep = {
      name: escalation.autoBan
        ? t('moderation.fields.autoBan')
        : t('moderation.fields.autoMute'),
      problem: step.content ?? t('errors.operationFailed'),
    };
    embed.addFields({
      name: result.failedStep.name,
      value: result.failedStep.problem.slice(0, 1024),
    });
  }

  return result;
}

// ── Escalation ladder ───────────────────────────────────────────────────────

async function runEscalationLadder(
  guild: Guild,
  target: User,
  actor: Actor,
  activeWarnings: number
): Promise<{ autoBan?: ActionResult; autoMute?: ActionResult }> {
  const { warnMuteThreshold, warnBanThreshold } =
    configManager.config.moderation;

  const historical = await warningRepo.getTotalWarnings(target.id);

  // Ban supersedes mute — once the lifetime threshold is hit, the user is gone.
  if (historical >= warnBanThreshold) {
    const autoBan = await autoBanForThreshold(
      guild,
      target,
      actor,
      historical
    );
    return { autoBan };
  }

  if (activeWarnings >= warnMuteThreshold) {
    try {
      const autoMute = await reconcileMuteForUser(
        guild,
        target,
        actor,
        activeWarnings
      );
      if (autoMute) return { autoMute };
    } catch (error) {
      // The warning is saved and announced by now; only the mute is missing.
      const { message } = error as Error;
      logger.error('Auto-mute failed', { targetId: target.id, error: message });
      return {
        autoMute: {
          success: false,
          content: t('moderation.autoMute.failed', { error: message }),
        },
      };
    }
  }

  return {};
}

async function autoBanForThreshold(
  guild: Guild,
  target: User,
  actor: Actor,
  historical: number
): Promise<ActionResult> {
  const reason = t('moderation.autoBan.reason', { count: historical });
  const escalatedActor: Actor = {
    id: actor.id,
    label: t('moderation.autoBan.actor', { actor: actor.label }),
    type: actor.type,
  };

  const member = await resolveInvokingMember(guild, target.id);
  if (member) {
    return applyBan(member, reason, escalatedActor);
  }

  // User already left the guild — issue the ban by ID directly. notifyTarget
  // would normally DM first, but a user not in the guild can't be DM'd via
  // member; try a direct DM by user object instead.
  await notifyTarget(
    target,
    guild.name,
    t('moderation.ban.dmTitle'),
    0xe74c3c,
    reason,
    [{ name: t('moderation.fields.duration'), value: t('moderation.ban.permanent') }]
  ).catch(() => undefined);

  try {
    await guild.bans.create(target.id, { reason });
    await sendModLog(
      guild,
      {
        title: t('moderation.ban.logTitle'),
        eventType: 'ban',
        action: 'ban',
        severity: 'high',
      },
      target,
      reason,
      escalatedActor
    );
    return {
      success: true,
      embed: buildModEmbed(t('moderation.ban.done'), target, reason, 0xe74c3c),
    };
  } catch (error) {
    logger.error('Auto-ban failed', {
      targetId: target.id,
      error: (error as Error).message,
    });
    return {
      success: false,
      content: t('moderation.autoBan.failed', { error: (error as Error).message }),
    };
  }
}

/**
 * Apply (or extend) an auto-mute for a user who has crossed the active-warning
 * threshold. Duration = time until the oldest of their `warnMuteThreshold`
 * most-recent active warnings expires, capped at Discord's 28-day timeout
 * maximum. Records the mute in `ai_mod_active_mutes` so the reconciliation
 * job can lift or extend it as warnings come and go.
 *
 * Returns the `ActionResult` of the timeout, or null when there is nothing to
 * do: the user is not in the guild, has fewer than threshold active warnings,
 * or is timed out for longer already. Throws when Discord or the database does
 * not say.
 */
export async function reconcileMuteForUser(
  guild: Guild,
  target: User,
  actor: Actor,
  activeCount: number
): Promise<ActionResult | null> {
  const { warnMuteThreshold } = configManager.config.moderation;

  const oldestExpiry = await warningRepo.getOldestActiveExpiry(
    target.id,
    warnMuteThreshold
  );
  if (!oldestExpiry) return null;

  const member = await fetchMember(guild, target.id);
  if (!member) return null;

  const now = Date.now();
  const capExpiry = now + MAX_TIMEOUT_MS;
  const expiresAt = Math.min(oldestExpiry.getTime(), capExpiry);
  const durationMs = expiresAt - now;
  if (durationMs <= 0) return null;
  // Applied or extended, never shortened: a longer one was set by a person.
  if (timeoutEnd(member) >= expiresAt) return null;

  const reason = t('moderation.autoMute.reason', { count: activeCount });
  const escalatedActor: Actor = {
    id: actor.id,
    label: t('moderation.autoMute.actor', { actor: actor.label }),
    type: actor.type,
  };

  const result = await applyTimeout(
    member,
    durationMs,
    reason,
    escalatedActor
  );

  if (result.success) {
    // The end Discord was given: the notice to the member went out before it.
    await aiModMuteRepo.upsert(target.id, new Date(result.mutedUntil ?? expiresAt));
  }

  return result;
}

/**
 * Delete a message and notify the user + mod-log channel. The original content
 * and channel reference are captured *before* the delete call since they're
 * gone afterwards. Mirrors the side-effect surface of every other action
 * (DM target + mod-log) so AI-triggered deletes have parity with hypothetical
 * human deletes.
 */
export async function applyDeleteMessage(
  message: Message,
  reason: string,
  actor: Actor
): Promise<ActionResult> {
  if (!message.guild) {
    return { success: false, content: t('moderation.delete.notFromGuild') };
  }
  if (message.author.bot) {
    return { success: false, content: t('moderation.delete.botMessage') };
  }

  const channelRef = `<#${message.channelId}>`;
  const preview = buildContentPreview(message.content);
  const guild = message.guild;
  const target = message.author;

  try {
    await message.delete();
  } catch (error) {
    logger.error('Delete message failed', {
      messageId: message.id,
      error: (error as Error).message,
    });
    return {
      success: false,
      content: t('moderation.delete.failed', { error: (error as Error).message }),
    };
  }

  const dmSent = await notifyTarget(
    target,
    guild.name,
    t('moderation.delete.dmTitle'),
    0x95a5a6,
    reason,
    [
      { name: t('moderation.fields.channel'), value: channelRef },
      { name: t('moderation.fields.content'), value: preview },
    ]
  );

  await sendDeleteModLog(
    guild,
    target,
    reason,
    actor,
    message.channelId,
    channelRef,
    preview
  );

  return {
    success: true,
    embed: buildModEmbed(t('moderation.delete.done'), target, reason, 0x95a5a6, [
      { name: t('moderation.fields.channel'), value: channelRef, inline: true },
      dmStatusField(dmSent),
    ]),
  };
}

function buildContentPreview(content: string): string {
  const trimmed = (content || '').trim();
  if (!trimmed) return t('moderation.emptyMessage');
  const truncated =
    trimmed.length > 200 ? `${trimmed.slice(0, 200)}…` : trimmed;
  // Code-block fence so Discord renders the preview verbatim and doesn't try
  // to parse markdown/mentions inside it.
  return `\`\`\`\n${truncated.replace(/```/g, '` ` `')}\n\`\`\``;
}

async function sendDeleteModLog(
  guild: Guild,
  target: User,
  reason: string,
  actor: Actor,
  channelId: string,
  channelRef: string,
  preview: string
): Promise<void> {
  await moderationLogRepo.record({
    guildId: guild.id,
    eventType: 'delete',
    severity: 'low',
    actorType: actor.type ?? 'human',
    actorId: actor.id,
    actorLabel: actor.label,
    targetUserId: target.id,
    targetUsername: target.tag,
    channelId,
    action: 'delete',
    reason: reason || null,
  });

  const modLogChannelId = configManager.config.moderation.modLogChannelId;
  if (!modLogChannelId) return;

  try {
    const channel = guild.channels.cache.get(modLogChannelId);
    if (!channel || channel.type !== ChannelType.GuildText) return;

    const embed = new EmbedBuilder()
      .setColor(0x95a5a6)
      .setTitle(t('moderation.delete.logTitle'))
      .addFields(
        {
          name: t('moderation.fields.user'),
          value: `${target.tag} (${target.id})`,
          inline: true,
        },
        { name: t('moderation.fields.moderator'), value: actor.label, inline: true },
        { name: t('moderation.fields.channel'), value: channelRef, inline: true },
        { name: t('moderation.fields.reason'), value: reason || t('moderation.noReason') },
        { name: t('moderation.fields.content'), value: preview }
      )
      .setTimestamp();

    await (channel as TextChannel).send({ embeds: [embed] });
  } catch (error) {
    logger.error('Failed to send delete mod-log entry', {
      error: (error as Error).message,
      targetId: target.id,
    });
  }
}
