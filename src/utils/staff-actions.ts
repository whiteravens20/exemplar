import { AuditLogEvent } from 'discord.js';

/** A role as an audit-log entry names it, with its name at the time. */
export interface RoleRef {
  id: string;
  name: string;
}

/** What AutoMod did, one kind per audit-log entry it writes. */
export type AutoModAction = 'block' | 'flag' | 'timeout' | 'quarantine';

/**
 * Something done to members in Discord itself rather than through the bot: by
 * staff, another bot, an integration or AutoMod.
 */
export type StaffAction =
  | { kind: 'roles'; added: RoleRef[]; removed: RoleRef[] }
  | { kind: 'timeout'; until: string }
  | { kind: 'timeoutLifted' }
  | { kind: 'nickname'; before: string | null; after: string | null }
  | { kind: 'ban' }
  | { kind: 'unban' }
  | { kind: 'prune'; removed: number; days: number }
  | { kind: 'messageDelete'; channelId: string | null; count: number }
  | { kind: 'bulkDelete'; channelId: string | null; count: number }
  | { kind: 'automod'; action: AutoModAction; rule: string | null; channelId: string | null };

/** The parts of a `GuildAuditLogsEntry` the staff log reads. */
export interface AuditEntry {
  action: AuditLogEvent;
  executorId: string | null;
  targetId: string | null;
  changes: ReadonlyArray<{ key: string; old?: unknown; new?: unknown }>;
  extra: unknown;
}

const AUTOMOD = new Map<AuditLogEvent, AutoModAction>([
  [AuditLogEvent.AutoModerationBlockMessage, 'block'],
  [AuditLogEvent.AutoModerationFlagToChannel, 'flag'],
  [AuditLogEvent.AutoModerationUserCommunicationDisabled, 'timeout'],
  [AuditLogEvent.AutoModerationQuarantineUser, 'quarantine'],
]);

function roles(value: unknown): RoleRef[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((role): role is { id: unknown; name?: unknown } => typeof role?.id === 'string')
    .map((role) => ({ id: role.id as string, name: String(role.name ?? role.id) }));
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/**
 * What the staff log takes from one audit-log entry. A list, because one entry
 * can carry two changes: a nickname and a timeout set in one request. Kicks are
 * left to the departure log, which adds the roles held and the join date; voice
 * moderation and a member's own nickname are not logged.
 */
export function staffActions(entry: AuditEntry): StaffAction[] {
  const change = (key: string) => entry.changes.find((c) => c.key === key);
  switch (entry.action) {
    case AuditLogEvent.MemberRoleUpdate: {
      const added = roles(change('$add')?.new);
      const removed = roles(change('$remove')?.new);
      return added.length > 0 || removed.length > 0 ? [{ kind: 'roles', added, removed }] : [];
    }
    case AuditLogEvent.MemberUpdate: {
      const actions: StaffAction[] = [];
      const timeout = change('communication_disabled_until');
      if (timeout) {
        const until = text(timeout.new);
        actions.push(until ? { kind: 'timeout', until } : { kind: 'timeoutLifted' });
      }
      const nick = change('nick');
      if (nick && entry.executorId !== entry.targetId) {
        actions.push({ kind: 'nickname', before: text(nick.old), after: text(nick.new) });
      }
      return actions;
    }
    case AuditLogEvent.MemberBanAdd:
      return [{ kind: 'ban' }];
    case AuditLogEvent.MemberBanRemove:
      return [{ kind: 'unban' }];
    case AuditLogEvent.MemberPrune: {
      const extra = entry.extra as { removed?: number; days?: number } | null;
      return [{ kind: 'prune', removed: extra?.removed ?? 0, days: extra?.days ?? 0 }];
    }
    case AuditLogEvent.MessageDelete: {
      const extra = entry.extra as { channel?: { id?: string }; count?: number } | null;
      return [
        { kind: 'messageDelete', channelId: extra?.channel?.id ?? null, count: extra?.count ?? 1 },
      ];
    }
    case AuditLogEvent.MessageBulkDelete: {
      const extra = entry.extra as { count?: number } | null;
      // Discord names the channel as the target of a bulk delete.
      return [{ kind: 'bulkDelete', channelId: entry.targetId, count: extra?.count ?? 0 }];
    }
    default: {
      const action = AUTOMOD.get(entry.action);
      if (!action) return [];
      // discord.js reads the rule and the channel of the first three kinds only.
      const extra = entry.extra as {
        autoModerationRuleName?: string;
        channel?: { id?: string };
      } | null;
      return [
        {
          kind: 'automod',
          action,
          rule: text(extra?.autoModerationRuleName),
          channelId: extra?.channel?.id ?? null,
        },
      ];
    }
  }
}

/** The member an action was done to, when it names one. */
export function memberOf(entry: AuditEntry, action: StaffAction): string | null {
  switch (action.kind) {
    case 'prune':
    case 'bulkDelete':
      // A prune names nobody; a bulk delete names its channel.
      return null;
    case 'automod':
      // Which of the two names the member on an AutoMod entry is not documented.
      return entry.targetId ?? entry.executorId;
    default:
      return entry.targetId;
  }
}
