import { describe, it, expect, vi, afterEach } from 'vitest';
import { AuditLogEvent } from 'discord.js';
import { departureNear, findDeparture, trackDeparture } from '../src/utils/member-departure.js';

const NO_WAIT = [0, 0, 0];
/** What one lookup reads, in this order. */
const READS = [AuditLogEvent.MemberKick, AuditLogEvent.MemberBanAdd, AuditLogEvent.MemberPrune];

interface FakeEntry {
  id: string;
  action: AuditLogEvent;
  targetId: string | null;
  executorId: string;
  executor: { id: string; tag: string } | null;
  reason: string | null;
  extra?: unknown;
  createdTimestamp: number;
}

let made = 0;
function entry(action: AuditLogEvent, overrides: Partial<FakeEntry> = {}): FakeEntry {
  const createdTimestamp = overrides.createdTimestamp ?? Date.now() - 1_000;
  return {
    // Ordered by time like a snowflake, and unique.
    id: String(BigInt(createdTimestamp) * 1000n + BigInt(made++ % 1000)),
    action,
    targetId: 'u1',
    executorId: 'mod',
    executor: { id: 'mod', tag: 'moderator' },
    reason: null,
    createdTimestamp,
    ...overrides,
  };
}

/** A prune entry: it names no member, only how many it removed and after how many days. */
function prune(overrides: Partial<FakeEntry> = {}): FakeEntry {
  return entry(AuditLogEvent.MemberPrune, {
    targetId: null,
    extra: { removed: 3, days: 7 },
    ...overrides,
  });
}

/**
 * A guild whose audit log holds `lookups[i]` on the i-th attempt (then the
 * last one), read like Discord's: newest first, at most `limit` entries (50
 * when not given), only those older than `before`.
 */
function guildWith(...lookups: FakeEntry[][]) {
  let attempt = -1;
  const fetchAuditLogs = vi.fn(
    async ({ type, limit = 50, before }: { type: AuditLogEvent; limit?: number; before?: string }) => {
      // Every attempt reads the first page of kicks first.
      if (type === AuditLogEvent.MemberKick && before === undefined) attempt++;
      const entries = lookups[Math.min(attempt, lookups.length - 1)]
        .filter((e) => e.action === type && (before === undefined || BigInt(e.id) < BigInt(before)))
        .sort((a, b) => (BigInt(b.id) > BigInt(a.id) ? 1 : -1))
        .slice(0, limit);
      return { entries: new Map(entries.map((e) => [e.id, e])) };
    }
  );
  return { client: { user: { id: 'bot' } }, fetchAuditLogs } as any;
}

/**
 * `count` entries of `action` by `executorId` on other members, from `at` on:
 * by default all newer than the member's own.
 */
function burst(
  action: AuditLogEvent,
  count: number,
  executorId = 'mod',
  at = Date.now() - 900
): FakeEntry[] {
  return Array.from({ length: count }, (_, i) =>
    entry(action, {
      targetId: `other-${i}`,
      executorId,
      executor: { id: executorId, tag: executorId === 'bot' ? 'the bot' : 'moderator' },
      createdTimestamp: at + (i % 800),
    })
  );
}

afterEach(() => {
  vi.useRealTimers();
});

describe('findDeparture', () => {
  it('finds a member who left when no kick or ban names them', async () => {
    const guild = guildWith([entry(AuditLogEvent.MemberKick, { targetId: 'someone-else' })]);
    expect(await findDeparture(guild, 'u1', NO_WAIT)).toEqual({ kind: 'left' });
    // It looked on every attempt before deciding.
    expect(guild.fetchAuditLogs).toHaveBeenCalledTimes(3 * READS.length);
  });

  it('finds a kick, with who did it and why', async () => {
    const kick = entry(AuditLogEvent.MemberKick, { reason: 'spam' });
    const guild = guildWith([kick]);
    expect(await findDeparture(guild, 'u1', NO_WAIT)).toEqual({
      kind: 'kicked',
      executor: kick.executor,
      reason: 'spam',
    });
  });

  it('finds a ban', async () => {
    const ban = entry(AuditLogEvent.MemberBanAdd);
    expect(await findDeparture(guildWith([ban]), 'u1', NO_WAIT)).toEqual({
      kind: 'banned',
      executor: ban.executor,
      reason: null,
    });
  });

  it('recognises a kick or ban the bot made itself', async () => {
    const guild = guildWith([entry(AuditLogEvent.MemberBanAdd, { executorId: 'bot' })]);
    expect(await findDeparture(guild, 'u1', NO_WAIT)).toEqual({ kind: 'byBot' });
  });

  it('ignores an old kick of the same member', async () => {
    const old = entry(AuditLogEvent.MemberKick, { createdTimestamp: Date.now() - 60_000 });
    expect(await findDeparture(guildWith([old]), 'u1', NO_WAIT)).toEqual({ kind: 'left' });
  });

  it('takes the newest of several matching entries', async () => {
    const older = entry(AuditLogEvent.MemberKick, { createdTimestamp: Date.now() - 10_000 });
    const newer = entry(AuditLogEvent.MemberBanAdd, { createdTimestamp: Date.now() - 500 });
    expect((await findDeparture(guildWith([older, newer]), 'u1', NO_WAIT)).kind).toBe('banned');
  });

  it('looks again for an entry that arrives after the event', async () => {
    const kick = entry(AuditLogEvent.MemberKick);
    const guild = guildWith([], [kick]);
    expect((await findDeparture(guild, 'u1', NO_WAIT)).kind).toBe('kicked');
    expect(guild.fetchAuditLogs).toHaveBeenCalledTimes(2 * READS.length);
  });

  it('matches entries to when the member left, not to when a slow lookup returns', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const kick = entry(AuditLogEvent.MemberKick);
    const guild = guildWith([kick]);
    // Lookups that wait their turn behind others, as in a mass prune.
    guild.fetchAuditLogs.mockImplementation(async ({ type }: { type: AuditLogEvent }) => {
      vi.setSystemTime(Date.now() + 20_000);
      const entries = type === AuditLogEvent.MemberKick ? [kick] : [];
      return { entries: new Map(entries.map((e, i) => [String(i), e])) };
    });
    expect((await findDeparture(guild, 'u1', NO_WAIT)).kind).toBe('kicked');
  });

  it('finds a member removed by a prune, which names nobody', async () => {
    const pruneEntry = prune();
    expect(await findDeparture(guildWith([pruneEntry]), 'u1', NO_WAIT)).toEqual({
      kind: 'pruned',
      executor: pruneEntry.executor,
      days: 7,
    });
  });

  it('prefers a kick or ban of the member to a prune at the same time', async () => {
    const guild = guildWith([prune(), entry(AuditLogEvent.MemberBanAdd)]);
    expect((await findDeparture(guild, 'u1', NO_WAIT)).kind).toBe('banned');
  });

  it('ignores an old prune', async () => {
    const old = prune({ createdTimestamp: Date.now() - 60_000 });
    expect(await findDeparture(guildWith([old]), 'u1', NO_WAIT)).toEqual({ kind: 'left' });
  });

  it('reports an audit log it cannot read', async () => {
    const guild: any = {
      client: { user: { id: 'bot' } },
      fetchAuditLogs: vi.fn(async () => {
        throw new Error('Missing Permissions');
      }),
    };
    expect(await findDeparture(guild, 'u1', NO_WAIT)).toEqual({
      kind: 'unknown',
      error: 'Missing Permissions',
    });
  });
});

describe('findDeparture in a burst of kicks or bans', () => {
  it('finds a ban that newer bans of a mass ban push down the log', async () => {
    const ban = entry(AuditLogEvent.MemberBanAdd, { reason: 'raid' });
    const guild = guildWith([ban, ...burst(AuditLogEvent.MemberBanAdd, 10)]);
    expect(await findDeparture(guild, 'u1', NO_WAIT)).toEqual({
      kind: 'banned',
      executor: ban.executor,
      reason: 'raid',
    });
  });

  it('finds a kick that newer kicks push down the log', async () => {
    const kick = entry(AuditLogEvent.MemberKick, { reason: 'spam' });
    const guild = guildWith([kick, ...burst(AuditLogEvent.MemberKick, 10)]);
    expect(await findDeparture(guild, 'u1', NO_WAIT)).toEqual({
      kind: 'kicked',
      executor: kick.executor,
      reason: 'spam',
    });
  });

  it('recognises its own ban among its own newer bans', async () => {
    const ban = entry(AuditLogEvent.MemberBanAdd, { executorId: 'bot' });
    const guild = guildWith([ban, ...burst(AuditLogEvent.MemberBanAdd, 10, 'bot')]);
    expect(await findDeparture(guild, 'u1', NO_WAIT)).toEqual({ kind: 'byBot' });
  });

  it('reads back page by page when the window holds more than one page', async () => {
    const ban = entry(AuditLogEvent.MemberBanAdd);
    const guild = guildWith([ban, ...burst(AuditLogEvent.MemberBanAdd, 250)]);
    expect((await findDeparture(guild, 'u1', NO_WAIT)).kind).toBe('banned');
    const banReads = guild.fetchAuditLogs.mock.calls.filter(
      ([options]: any[]) => options.type === AuditLogEvent.MemberBanAdd
    );
    expect(banReads.map(([options]: any[]) => options.limit)).toEqual([100, 100, 100]);
    expect(banReads[0][0].before).toBeUndefined();
    expect(banReads[1][0].before).toBeDefined();
  });

  it('reads no further back than the match window', async () => {
    const guild = guildWith(burst(AuditLogEvent.MemberBanAdd, 150, 'mod', Date.now() - 60_000));
    expect(await findDeparture(guild, 'u1', NO_WAIT)).toEqual({ kind: 'left' });
    expect(guild.fetchAuditLogs).toHaveBeenCalledTimes(3 * READS.length);
  });

  it('stops reading when a page does not move on', async () => {
    const page = burst(AuditLogEvent.MemberBanAdd, 100);
    const guild = guildWith([]);
    // A log that ignores `before` and returns the same full page every time.
    guild.fetchAuditLogs.mockImplementation(async ({ type }: { type: AuditLogEvent }) => {
      const entries = type === AuditLogEvent.MemberBanAdd ? page : [];
      return { entries: new Map(entries.map((e) => [e.id, e])) };
    });
    expect(await findDeparture(guild, 'u1', NO_WAIT)).toEqual({ kind: 'left' });
    // Per attempt: one read of kicks and prunes, two of bans.
    expect(guild.fetchAuditLogs).toHaveBeenCalledTimes(3 * 4);
  });
});

describe('trackDeparture', () => {
  it('keeps what it found for an audit-log entry near the departure', async () => {
    const ban = entry(AuditLogEvent.MemberBanAdd, { targetId: 'tracked' });
    const found = await trackDeparture(guildWith([ban]), 'tracked', NO_WAIT);
    expect(found.kind).toBe('banned');
    expect(await departureNear('tracked', Date.now())).toEqual(found);
    expect(departureNear('tracked', Date.now() + 60_000)).toBeNull();
    expect(departureNear('someone-else', Date.now())).toBeNull();
  });

  it('forgets departures once no entry can belong to them', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    await trackDeparture(guildWith([]), 'early', NO_WAIT);
    const leftAt = Date.now();
    vi.setSystemTime(leftAt + 60_000);
    await trackDeparture(guildWith([]), 'later', NO_WAIT);
    expect(departureNear('early', leftAt)).toBeNull();
    expect(departureNear('later', Date.now())).not.toBeNull();
  });
});
