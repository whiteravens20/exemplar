import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AuditLogEvent } from 'discord.js';

vi.mock('../src/utils/admin-log.js', () => ({
  logStaffAction: vi.fn(async () => undefined),
}));

import event from '../src/events/guildAuditLogEntryCreate.js';
import { logStaffAction } from '../src/utils/admin-log.js';
import { trackDeparture } from '../src/utils/member-departure.js';
import configManager from '../src/config/config.js';
import { auditEntry, entryGuild, offlineClient, type RawEntry } from './audit-entries.js';

const logged = vi.mocked(logStaffAction);
const NO_WAIT = [0, 0, 0];
const entryContext = entryGuild(offlineClient());
const entry = (raw: RawEntry) => auditEntry(entryContext, { user_id: 'mod', target_id: 'u1', ...raw });

const USERS: Record<string, { tag: string; bot: boolean }> = {
  mod: { tag: 'moderator', bot: false },
  u1: { tag: 'member', bot: false },
  helper: { tag: 'Helper#0001', bot: true },
};

/** The server the bot is on, as the handler sees it. */
function server(id = 'g1') {
  const fetch = vi.fn(async (userId: string) => {
    const user = USERS[userId];
    if (!user) throw new Error('Unknown User');
    return { id: userId, ...user };
  });
  return { id, client: { user: { id: 'bot' }, users: { fetch } } } as any;
}

/** A guild whose audit log shows `entries` to the departure lookup. */
function departureGuild(entries: object[]) {
  return {
    client: { user: { id: 'bot' } },
    fetchAuditLogs: vi.fn(async ({ type }: { type: AuditLogEvent }) => ({
      entries: new Map(
        entries.filter((e: any) => e.action === type).map((e, i) => [String(i), e])
      ),
    })),
  } as any;
}

beforeEach(() => {
  vi.clearAllMocks();
  configManager.config.discord.serverId = 'g1';
});

describe('guildAuditLogEntryCreate', () => {
  const roleChange = () =>
    entry({
      action_type: AuditLogEvent.MemberRoleUpdate,
      changes: [{ key: '$add', new_value: [{ id: 'r1', name: 'Gamer' }] }],
    });

  it('logs a role change with both people looked up by ID', async () => {
    const guild = server();
    const roles = roleChange();
    await event.execute(roles, guild, 0);
    expect(logged).toHaveBeenCalledWith(
      guild,
      { kind: 'roles', added: [{ id: 'r1', name: 'Gamer' }], removed: [] },
      {
        executor: { id: 'mod', tag: 'moderator', bot: false },
        target: { id: 'u1', tag: 'member', bot: false },
        reason: null,
        auditLogEntryId: roles.id,
      }
    );
  });

  it('names another bot as the one who did it', async () => {
    await event.execute(
      entry({
        action_type: AuditLogEvent.MemberRoleUpdate,
        user_id: 'helper',
        changes: [{ key: '$remove', new_value: [{ id: 'r1', name: 'Gamer' }] }],
      }),
      server(),
      0
    );
    expect(logged.mock.calls[0][2].executor).toEqual({ id: 'helper', tag: 'Helper#0001', bot: true });
  });

  it('falls back to the ID of a user Discord cannot find', async () => {
    await event.execute(entry({ action_type: AuditLogEvent.MemberBanRemove, target_id: 'gone' }), server(), 0);
    expect(logged.mock.calls[0][2].target).toEqual({ id: 'gone', tag: null, bot: false });
  });

  it('skips what the bot did itself', async () => {
    await event.execute(entry({ action_type: AuditLogEvent.MemberBanRemove, user_id: 'bot' }), server(), 0);
    expect(logged).not.toHaveBeenCalled();
  });

  it('ignores another server', async () => {
    await event.execute(roleChange(), server('other'), 0);
    expect(logged).not.toHaveBeenCalled();
  });

  it('logs nothing for a kick, which the departure log covers', async () => {
    await event.execute(entry({ action_type: AuditLogEvent.MemberKick }), server(), 0);
    expect(logged).not.toHaveBeenCalled();
  });

  it('logs each change of an entry that carries two', async () => {
    await event.execute(
      entry({
        action_type: AuditLogEvent.MemberUpdate,
        changes: [
          { key: 'nick', old_value: 'old', new_value: 'new' },
          { key: 'communication_disabled_until', new_value: '2026-12-14T10:00:00+00:00' },
        ],
      }),
      server(),
      0
    );
    expect(logged.mock.calls.map((call) => call[1].kind)).toEqual(['timeout', 'nickname']);
  });

  it('passes the moderator\'s reason on', async () => {
    await event.execute(
      entry({ action_type: AuditLogEvent.MemberBanRemove, target_id: 'u1', reason: 'appeal accepted' }),
      server(),
      0
    );
    expect(logged.mock.calls[0][2].reason).toBe('appeal accepted');
  });

  describe('a ban', () => {
    it('of a member is left to their departure, which names it', async () => {
      const ban = entry({ action_type: AuditLogEvent.MemberBanAdd, target_id: 'banned-member' });
      const departure = trackDeparture(departureGuild([ban]), 'banned-member', NO_WAIT);
      await event.execute(ban, server(), 0);
      expect((await departure).kind).toBe('banned');
      expect(logged).not.toHaveBeenCalled();
    });

    it('of someone who was not a member is logged', async () => {
      await event.execute(entry({ action_type: AuditLogEvent.MemberBanAdd, target_id: 'u1' }), server(), 0);
      expect(logged).toHaveBeenCalledWith(
        expect.anything(),
        { kind: 'ban' },
        expect.objectContaining({ target: { id: 'u1', tag: 'member', bot: false } })
      );
    });

    it('after a member left on their own is logged', async () => {
      const ban = entry({ action_type: AuditLogEvent.MemberBanAdd, target_id: 'left-member' });
      // The departure lookup ran before the ban was in the audit log.
      await trackDeparture(departureGuild([]), 'left-member', NO_WAIT);
      await event.execute(ban, server(), 0);
      expect(logged).toHaveBeenCalledTimes(1);
    });

    it('waits for a departure whose event comes second', async () => {
      vi.useFakeTimers();
      try {
        const ban = entry({ action_type: AuditLogEvent.MemberBanAdd, target_id: 'late-member' });
        const handled = event.execute(ban, server());
        await vi.advanceTimersByTimeAsync(1_000);
        const departure = trackDeparture(departureGuild([ban]), 'late-member', NO_WAIT);
        await vi.advanceTimersByTimeAsync(5_000);
        await handled;
        expect((await departure).kind).toBe('banned');
        expect(logged).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('names the member of an AutoMod entry', async () => {
    await event.execute(
      entry({
        action_type: AuditLogEvent.AutoModerationBlockMessage,
        user_id: 'u1',
        options: { auto_moderation_rule_name: 'No slurs', auto_moderation_rule_trigger_type: '1', channel_id: 'c1' },
      }),
      server(),
      0
    );
    expect(logged.mock.calls[0][1]).toEqual({ kind: 'automod', action: 'block', rule: 'No slurs', channelId: 'c1' });
    expect(logged.mock.calls[0][2].target).toEqual({ id: 'u1', tag: 'member', bot: false });
  });
});
