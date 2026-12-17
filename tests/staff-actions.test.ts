import { describe, it, expect } from 'vitest';
import { AuditLogEvent } from 'discord.js';
import { memberOf, staffActions } from '../src/utils/staff-actions.js';
import { auditEntry, entryGuild, offlineClient, type RawEntry } from './audit-entries.js';

const guild = entryGuild(offlineClient());
const entry = (raw: RawEntry) => auditEntry(guild, { user_id: 'mod', target_id: 'u1', ...raw });

describe('staffActions', () => {
  it('reads roles added and removed together, by name', () => {
    const roles = entry({
      action_type: AuditLogEvent.MemberRoleUpdate,
      changes: [
        { key: '$add', new_value: [{ id: 'r1', name: 'Gamer' }] },
        { key: '$remove', new_value: [{ id: 'r2', name: 'Artist' }, { id: 'r3', name: 'Muted' }] },
      ],
    });
    expect(staffActions(roles)).toEqual([
      {
        kind: 'roles',
        added: [{ id: 'r1', name: 'Gamer' }],
        removed: [
          { id: 'r2', name: 'Artist' },
          { id: 'r3', name: 'Muted' },
        ],
      },
    ]);
  });

  it('reads a timeout set and one lifted', () => {
    const until = '2026-12-14T10:00:00.000000+00:00';
    const set = entry({
      action_type: AuditLogEvent.MemberUpdate,
      changes: [{ key: 'communication_disabled_until', new_value: until }],
    });
    expect(staffActions(set)).toEqual([{ kind: 'timeout', until }]);

    const lifted = entry({
      action_type: AuditLogEvent.MemberUpdate,
      changes: [{ key: 'communication_disabled_until', old_value: until }],
    });
    expect(staffActions(lifted)).toEqual([{ kind: 'timeoutLifted' }]);
  });

  it("reads a nickname someone else changed, and leaves a member's own out", () => {
    const changes = [{ key: 'nick', old_value: 'old', new_value: 'new' }];
    expect(staffActions(entry({ action_type: AuditLogEvent.MemberUpdate, changes }))).toEqual([
      { kind: 'nickname', before: 'old', after: 'new' },
    ]);
    const own = entry({ action_type: AuditLogEvent.MemberUpdate, user_id: 'u1', changes });
    expect(staffActions(own)).toEqual([]);
  });

  it('reads a nickname set and one cleared', () => {
    const set = entry({
      action_type: AuditLogEvent.MemberUpdate,
      changes: [{ key: 'nick', new_value: 'new' }],
    });
    expect(staffActions(set)).toEqual([{ kind: 'nickname', before: null, after: 'new' }]);
    const cleared = entry({
      action_type: AuditLogEvent.MemberUpdate,
      changes: [{ key: 'nick', old_value: 'old' }],
    });
    expect(staffActions(cleared)).toEqual([{ kind: 'nickname', before: 'old', after: null }]);
  });

  it('reads a timeout and a nickname changed in one request', () => {
    const both = entry({
      action_type: AuditLogEvent.MemberUpdate,
      changes: [
        { key: 'nick', old_value: 'old', new_value: 'new' },
        { key: 'communication_disabled_until', new_value: '2026-12-14T10:00:00+00:00' },
      ],
    });
    expect(staffActions(both).map((action) => action.kind)).toEqual(['timeout', 'nickname']);
  });

  it('leaves voice moderation out', () => {
    const voice = entry({
      action_type: AuditLogEvent.MemberUpdate,
      changes: [
        { key: 'mute', old_value: false, new_value: true },
        { key: 'deaf', old_value: false, new_value: true },
      ],
    });
    expect(staffActions(voice)).toEqual([]);
    expect(staffActions(entry({ action_type: AuditLogEvent.MemberMove, options: { channel_id: 'c1', count: '1' } }))).toEqual([]);
    expect(staffActions(entry({ action_type: AuditLogEvent.MemberDisconnect, target_id: null, options: { count: '1' } }))).toEqual([]);
  });

  it('leaves kicks to the departure log', () => {
    expect(staffActions(entry({ action_type: AuditLogEvent.MemberKick }))).toEqual([]);
  });

  it('reads bans and unbans', () => {
    expect(staffActions(entry({ action_type: AuditLogEvent.MemberBanAdd }))).toEqual([{ kind: 'ban' }]);
    expect(staffActions(entry({ action_type: AuditLogEvent.MemberBanRemove }))).toEqual([{ kind: 'unban' }]);
  });

  it('reads how many members a prune removed and after how many days', () => {
    const prune = entry({
      action_type: AuditLogEvent.MemberPrune,
      target_id: null,
      options: { delete_member_days: '7', members_removed: '3' },
    });
    expect(staffActions(prune)).toEqual([{ kind: 'prune', removed: 3, days: 7 }]);
    expect(memberOf(prune, staffActions(prune)[0])).toBeNull();
  });

  it('reads a deleted message with its channel, and a bulk delete', () => {
    const deleted = entry({
      action_type: AuditLogEvent.MessageDelete,
      options: { channel_id: 'c1', count: '1' },
    });
    expect(staffActions(deleted)).toEqual([{ kind: 'messageDelete', channelId: 'c1', count: 1 }]);
    expect(memberOf(deleted, staffActions(deleted)[0])).toBe('u1');

    // A bulk delete names its channel as the target.
    const bulk = entry({
      action_type: AuditLogEvent.MessageBulkDelete,
      target_id: 'c1',
      options: { count: '12' },
    });
    expect(staffActions(bulk)).toEqual([{ kind: 'bulkDelete', channelId: 'c1', count: 12 }]);
    expect(memberOf(bulk, staffActions(bulk)[0])).toBeNull();
  });

  it('reads the four AutoMod actions, a rule name where discord.js gives one', () => {
    const options = {
      auto_moderation_rule_name: 'No slurs',
      auto_moderation_rule_trigger_type: '1',
      channel_id: 'c1',
    };
    const kinds = [
      [AuditLogEvent.AutoModerationBlockMessage, 'block'],
      [AuditLogEvent.AutoModerationFlagToChannel, 'flag'],
      [AuditLogEvent.AutoModerationUserCommunicationDisabled, 'timeout'],
    ] as const;
    for (const [action_type, action] of kinds) {
      expect(staffActions(entry({ action_type, user_id: 'u1', options }))).toEqual([
        { kind: 'automod', action, rule: 'No slurs', channelId: 'c1' },
      ]);
    }
    const quarantine = entry({
      action_type: AuditLogEvent.AutoModerationQuarantineUser,
      user_id: 'u1',
      options: { auto_moderation_rule_name: 'Bad name', auto_moderation_rule_trigger_type: '6' },
    });
    expect(staffActions(quarantine)).toEqual([
      { kind: 'automod', action: 'quarantine', rule: null, channelId: null },
    ]);
    expect(memberOf(quarantine, staffActions(quarantine)[0])).toBe('u1');
  });

  it('takes the member of an AutoMod entry from whichever ID Discord gives', () => {
    const noTarget = entry({
      action_type: AuditLogEvent.AutoModerationBlockMessage,
      user_id: 'u2',
      target_id: null,
      options: { auto_moderation_rule_name: 'r', auto_moderation_rule_trigger_type: '1', channel_id: 'c1' },
    });
    expect(memberOf(noTarget, staffActions(noTarget)[0])).toBe('u2');
  });

  it('ignores what the staff log does not cover', () => {
    for (const action_type of [
      AuditLogEvent.ChannelCreate,
      AuditLogEvent.RoleUpdate,
      AuditLogEvent.BotAdd,
      AuditLogEvent.MessagePin,
    ]) {
      expect(staffActions(entry({ action_type, options: { channel_id: 'c1', message_id: 'm1' } }))).toEqual([]);
    }
  });
});
