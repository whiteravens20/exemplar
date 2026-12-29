import { PermissionsBitField } from 'discord.js';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { resolveAccess } from '../src/api/dashboard/rbac.js';
import configManager from '../src/config/config.js';
import logger from '../src/utils/logger.js';

const { Administrator, ManageGuild, ModerateMembers } = PermissionsBitField.Flags;
const USER = '123456789012345678';
const NOBODY = { authorized: false, isAdmin: false };

const fetchMember = vi.fn();
const guild = { ownerId: 'the-owner', members: { fetch: fetchMember } };
const client = { guilds: { cache: new Map([['guild-1', guild]]) } } as never;

const member = (permissions: bigint, roles: string[] = []) => ({
  permissions: new PermissionsBitField(permissions),
  roles: { cache: new Map(roles.map((id) => [id, {}])) },
});

beforeEach(() => {
  vi.resetAllMocks();
  guild.ownerId = 'the-owner';
  configManager.config.discord.serverId = 'guild-1';
  configManager.config.dashboard.allowedRoles = ['staff'];
  // The assistant's roles say nothing about the dashboard.
  configManager.config.moderation.allowedRoles = ['every-member'];
});

describe('who may see the dashboard', () => {
  it.each([
    ['an administrator', member(Administrator), { authorized: true, isAdmin: true }],
    ['one who manages the server', member(ManageGuild), { authorized: true, isAdmin: true }],
    ['one with an allowed role', member(0n, ['x', 'staff']), { authorized: true, isAdmin: false }],
    ['a moderator without either', member(ModerateMembers, ['x']), NOBODY],
    ['one who may only use the assistant', member(0n, ['every-member']), NOBODY],
  ])('%s', async (_title, who, access) => {
    fetchMember.mockResolvedValue(who);

    expect(await resolveAccess(client, USER)).toEqual(access);
    expect(fetchMember).toHaveBeenCalledExactlyOnceWith(USER);
  });

  it('the owner, whatever their roles', async () => {
    guild.ownerId = USER;
    fetchMember.mockResolvedValue(member(0n));

    expect(await resolveAccess(client, USER)).toEqual({ authorized: true, isAdmin: true });
  });

  it('nobody who has left the server', async () => {
    fetchMember.mockRejectedValue(new Error('Unknown Member'));

    expect(await resolveAccess(client, USER)).toEqual(NOBODY);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('nobody while the bot is not in the server it is set up for', async () => {
    configManager.config.discord.serverId = 'guild-2';
    fetchMember.mockResolvedValue(member(Administrator));

    expect(await resolveAccess(client, USER)).toEqual(NOBODY);
  });

  it('nobody about whom it cannot be told', async () => {
    // A member Discord sent without roles.
    fetchMember.mockResolvedValue({ permissions: new PermissionsBitField(Administrator) });

    expect(await resolveAccess(client, USER)).toEqual(NOBODY);
    expect(logger.error).toHaveBeenCalledWith('Dashboard access resolution failed', {
      error: expect.stringContaining('cache'),
      userId: USER,
    });
  });
});
