import {
  AuditLogEvent,
  type Guild,
  type GuildAuditLogsEntry,
  type PartialUser,
  type User,
} from 'discord.js';

/** Why a member is no longer on the server. */
export type Departure =
  | { kind: 'left' }
  | { kind: 'kicked' | 'banned'; executor: User | PartialUser | null; reason: string | null }
  /** Removed with the server's prune, which takes members inactive for `days` days. */
  | { kind: 'pruned'; executor: User | PartialUser | null; days: number }
  /** Kicked or banned by the bot itself, which logs that as moderation. */
  | { kind: 'byBot' }
  /** The audit log could not be read, most often for want of View Audit Log. */
  | { kind: 'unknown'; error: string };

/** How far apart a departure and the audit-log entry that explains it may be. */
export const MATCH_WINDOW_MS = 15_000;
/** The audit-log entry can trail the gateway event: look again after these pauses. */
const LOOKUP_DELAYS_MS = [0, 1_000, 2_000];
/** The most entries Discord returns from one read of the audit log. */
const AUDIT_PAGE = 100;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Every kick or ban from `since` on. One read returns a page at most, and a
 * mass ban (up to 200 members at once) or a burst of kicks puts more in the
 * window: read back page by page until a page reaches past its start.
 */
async function removalsSince(
  guild: Guild,
  type: AuditLogEvent.MemberKick | AuditLogEvent.MemberBanAdd,
  since: number
): Promise<GuildAuditLogsEntry[]> {
  const found: GuildAuditLogsEntry[] = [];
  let before: string | undefined;
  for (;;) {
    const log = await guild.fetchAuditLogs({ type, limit: AUDIT_PAGE, before });
    const page: GuildAuditLogsEntry[] = [...log.entries.values()];
    found.push(...page);
    if (page.length < AUDIT_PAGE) return found;
    const oldest = page.reduce((a, b) => (BigInt(a.id) < BigInt(b.id) ? a : b));
    // A page that did not move on would be read again forever.
    if (oldest.createdTimestamp < since || oldest.id === before) return found;
    before = oldest.id;
  }
}

/**
 * Tell a member who left on their own from one who was kicked, banned or
 * pruned, from the server's audit log: Discord sends the same event for all
 * four. A prune entry names no member, only how many were removed, so a member
 * who leaves on their own within the window of a prune is taken as pruned.
 */
export async function findDeparture(
  guild: Guild,
  userId: string,
  delays: readonly number[] = LOOKUP_DELAYS_MS
): Promise<Departure> {
  // Entries are matched to when the member left, not to when a lookup returns:
  // during a mass prune or ban the lookups wait their turn behind each other.
  const leftAt = Date.now();
  const near = (entry: GuildAuditLogsEntry) =>
    Math.abs(entry.createdTimestamp - leftAt) <= MATCH_WINDOW_MS;
  const newest = (entries: GuildAuditLogsEntry[]) =>
    entries.filter(near).sort((a, b) => b.createdTimestamp - a.createdTimestamp)[0];

  for (const delay of delays) {
    if (delay > 0) await sleep(delay);
    let removals: GuildAuditLogsEntry[];
    let prunes: GuildAuditLogsEntry[];
    try {
      const since = leftAt - MATCH_WINDOW_MS;
      const [kicks, bans, pruneLog] = await Promise.all([
        removalsSince(guild, AuditLogEvent.MemberKick, since),
        removalsSince(guild, AuditLogEvent.MemberBanAdd, since),
        guild.fetchAuditLogs({ type: AuditLogEvent.MemberPrune, limit: 1 }),
      ]);
      removals = [...kicks, ...bans];
      prunes = [...pruneLog.entries.values()];
    } catch (error) {
      return { kind: 'unknown', error: (error as Error).message };
    }
    const match = newest(removals.filter((entry) => entry.targetId === userId)) ?? newest(prunes);
    if (match) {
      if (match.executorId === guild.client.user.id) return { kind: 'byBot' };
      if (match.action === AuditLogEvent.MemberPrune) {
        const extra = match.extra as { days: number } | null;
        return { kind: 'pruned', executor: match.executor, days: extra?.days ?? 0 };
      }
      return {
        kind: match.action === AuditLogEvent.MemberKick ? 'kicked' : 'banned',
        executor: match.executor,
        reason: match.reason,
      };
    }
  }
  return { kind: 'left' };
}

/** Departures still within the match window, with what their lookup found. */
const recent = new Map<string, { at: number; departure: Promise<Departure> }>();

/**
 * Find out why a member left, and keep the answer for the audit-log entry of a
 * ban, which arrives on its own: a ban of a member is logged as their departure.
 */
export function trackDeparture(
  guild: Guild,
  userId: string,
  delays: readonly number[] = LOOKUP_DELAYS_MS
): Promise<Departure> {
  const at = Date.now();
  for (const [id, earlier] of recent) {
    if (at - earlier.at > MATCH_WINDOW_MS) recent.delete(id);
  }
  const departure = findDeparture(guild, userId, delays);
  recent.set(userId, { at, departure });
  return departure;
}

/** The departure of a member within the match window of `at`, if there was one. */
export function departureNear(userId: string, at: number): Promise<Departure> | null {
  const found = recent.get(userId);
  return found && Math.abs(found.at - at) <= MATCH_WINDOW_MS ? found.departure : null;
}
