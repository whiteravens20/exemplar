import { AuditLogEvent, ChannelType, type EmbedBuilder } from 'discord.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../src/db/connection.js', () => ({
  default: { isAvailable: () => true, query: vi.fn() },
}));
vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import configManager from '../src/config/config.js';
import dashboardLog from '../src/db/repositories/moderation-log-repository.js';
import {
  checkStaffLogSetup,
  logMemberLeave,
  logReactionRole,
  logStaffAction,
} from '../src/utils/admin-log.js';
import { t } from '../src/utils/i18n.js';
import logger from '../src/utils/logger.js';
import { staffActions, type StaffAction } from '../src/utils/staff-actions.js';

// What Discord leaves out: names, details, itself. An entry is written all the same.
const modLog = { type: ChannelType.GuildText, send: vi.fn() };
const guild = {
  id: 'guild-1',
  roles: { cache: new Map([['role-1', { id: 'role-1', name: 'Gamer' }]]) },
  channels: { cache: new Map<string, unknown>() },
};
const field = (name: string) => {
  const [{ embeds }] = modLog.send.mock.lastCall as [{ embeds: EmbedBuilder[] }];
  return embeds[0].data.fields?.find((one) => one.name === t(name as never))?.value;
};
const written = () => vi.mocked(dashboardLog.record).mock.calls.map(([entry]) => entry);

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(dashboardLog, 'record').mockResolvedValue(true);
  configManager.config.moderation.modLogChannelId = 'mod-log';
  guild.channels.cache = new Map([['mod-log', modLog]]);
});
afterEach(() => vi.restoreAllMocks());

describe('an audit-log entry without its details', () => {
  const entry = (action: AuditLogEvent, more: object = {}) =>
    staffActions({
      action,
      executorId: 'mod-1',
      targetId: 'channel-1',
      changes: [],
      extra: null,
      ...more,
    });

  it.each<[string, AuditLogEvent, StaffAction]>([
    ['a prune', AuditLogEvent.MemberPrune, { kind: 'prune', removed: 0, days: 0 }],
    [
      'a deleted message',
      AuditLogEvent.MessageDelete,
      { kind: 'messageDelete', channelId: null, count: 1 },
    ],
    [
      'a bulk delete',
      AuditLogEvent.MessageBulkDelete,
      { kind: 'bulkDelete', channelId: 'channel-1', count: 0 },
    ],
  ])('is still %s', (_title, action, expected) => {
    expect(entry(action)).toEqual([expected]);
  });

  it('names a role by its ID when it has no name', () => {
    const change = { key: '$remove', new: [{ id: 'role-9' }, { name: 'no id' }] };

    expect(entry(AuditLogEvent.MemberRoleUpdate, { changes: [change] })).toEqual([
      { kind: 'roles', added: [], removed: [{ id: 'role-9', name: 'role-9' }] },
    ]);
  });

  it('is nothing when no role was named at all', () => {
    expect(entry(AuditLogEvent.MemberRoleUpdate)).toEqual([]);
  });
});

describe('an entry of the staff log', () => {
  const nobody = { executor: null, target: null, reason: null, auditLogEntryId: 'entry-1' };

  it('has the ID stand for a name Discord does not give', async () => {
    await logStaffAction(guild as never, { kind: 'ban' }, {
      ...nobody,
      executor: { id: 'mod-1', tag: null, bot: false },
      target: { id: 'user-1', tag: null, bot: false },
    });

    expect(field('moderation.fields.user')).toBe('user-1 (user-1)');
    expect(written()[0]).toMatchObject({
      actorId: 'mod-1',
      actorLabel: 'mod-1',
      targetUserId: 'user-1',
      targetUsername: null,
    });
  });

  it('has the ID stand for a role that was deleted meanwhile', async () => {
    const row = { id: 5, role_id: 'role-9', message_id: 'message-1', emoji_display: '👍' };

    await logReactionRole(
      guild as never,
      { user: { id: 'user-1', tag: 'alice' } } as never,
      row as never,
      'role-9',
      'add'
    );

    expect(written()[0].metadata).toMatchObject({ roleId: 'role-9', roleName: 'role-9' });
  });

  it('says that nobody is named for a kick, a ban or a prune', async () => {
    const member = { id: 'user-1', user: { id: 'user-1', tag: 'alice' }, partial: true };
    const moderator = t('memberLeave.unknownModerator');

    await logMemberLeave(guild as never, member as never, {
      kind: 'kicked',
      executor: null,
      reason: null,
    });
    expect(written()[0].reason).toBe(t('memberLeave.kicked', { moderator }));

    await logMemberLeave(guild as never, member as never, {
      kind: 'pruned',
      executor: null,
      days: 7,
    });
    expect(written()[1].reason).toBe(t('memberLeave.pruned', { moderator, count: 7 }));
  });

  it('is one of a role alone when only one was taken away', async () => {
    await logStaffAction(
      guild as never,
      { kind: 'roles', added: [], removed: [{ id: 'role-1', name: 'Gamer' }] },
      nobody
    );

    expect(written().map(({ eventType }) => eventType)).toEqual(['role_revoke']);
    expect(field('staffLog.fields.removed')).toContain('role-1');
    expect(field('staffLog.fields.added')).toBeUndefined();
  });

  it('has no end for a timeout whose end cannot be read', async () => {
    await logStaffAction(guild as never, { kind: 'timeout', until: 'soon' }, nobody);

    expect(field('moderation.fields.expires')).toBeUndefined();
    expect(field('moderation.fields.reason')).toBe(t('moderation.noReason'));
    expect(written()[0]).toMatchObject({ eventType: 'mute', metadata: { until: 'soon' } });
  });

  it.each([
    ['is not there', () => guild.channels.cache.clear()],
    [
      'is of another kind',
      () => guild.channels.cache.set('mod-log', { ...modLog, type: ChannelType.GuildForum }),
    ],
  ])('reaches the dashboard also when the mod-log channel %s', async (_title, change) => {
    change();

    await logStaffAction(guild as never, { kind: 'ban' }, nobody);

    expect(written()).toHaveLength(1);
    expect(modLog.send).not.toHaveBeenCalled();
  });
});

describe('the check at the start', () => {
  const server = (fetchMe: () => Promise<unknown>) => ({
    ...guild,
    members: { me: null, fetchMe },
    channels: {
      cache: new Map([
        ['mod-log', { ...modLog, permissionsFor: () => ({ missing: () => ['EmbedLinks'] }) }],
      ]),
    },
  });

  it('asks Discord who the bot is when it does not know yet', async () => {
    await checkStaffLogSetup(
      server(async () => ({ permissions: { has: () => false } })) as never
    );

    expect(vi.mocked(logger.warn).mock.calls).toEqual([
      [expect.stringContaining('lacks View Audit Log')],
      [expect.stringContaining('cannot post'), { channelId: 'mod-log', missing: ['EmbedLinks'] }],
    ]);
  });

  it('claims nothing about rights it could not read', async () => {
    await checkStaffLogSetup(server(() => Promise.reject(new Error('no'))) as never);

    expect(logger.warn).not.toHaveBeenCalled();
  });
});
