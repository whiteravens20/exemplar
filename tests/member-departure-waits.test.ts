import { AuditLogEvent } from 'discord.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { findDeparture } from '../src/utils/member-departure.js';

const START = new Date('2026-06-01T12:00:00Z').getTime();
const kick = () => ({
  id: '1',
  action: AuditLogEvent.MemberKick,
  targetId: 'user-1',
  executorId: 'mod-1',
  executor: { id: 'mod-1', tag: 'bob' },
  reason: 'spam',
  createdTimestamp: START,
});

/** An audit log that has the kick only from this moment on. */
const auditLog = (from: number) =>
  vi.fn(async ({ type }: { type: AuditLogEvent }) => ({
    entries: new Map(
      type === AuditLogEvent.MemberKick && Date.now() >= from ? [['1', kick()]] : []
    ),
  }));
const guildWith = (fetchAuditLogs: ReturnType<typeof auditLog>) =>
  ({ client: { user: { id: 'bot-1' } }, fetchAuditLogs }) as never;

beforeEach(() => vi.useFakeTimers({ now: START }));
afterEach(() => vi.useRealTimers());

describe('an entry of the audit log that comes after the member has gone', () => {
  it.each([0, 1_000, 3_000])('is found when it comes %d ms later', async (later) => {
    const departure = findDeparture(guildWith(auditLog(START + later)), 'user-1');
    await vi.advanceTimersByTimeAsync(3_000);

    expect(await departure).toEqual({
      kind: 'kicked',
      executor: { id: 'mod-1', tag: 'bob' },
      reason: 'spam',
    });
    expect(Date.now()).toBe(START + 3_000);
  });

  it('is not waited for any longer than that', async () => {
    const log = auditLog(START + 3_001);
    const departure = findDeparture(guildWith(log), 'user-1');
    await vi.advanceTimersByTimeAsync(10_000);

    expect(await departure).toEqual({ kind: 'left' });
    // Three looks, each at the kicks, the bans and the prunes.
    expect(log).toHaveBeenCalledTimes(9);
  });
});
