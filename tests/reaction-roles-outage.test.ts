import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Client } from 'discord.js';

vi.mock('../src/db/repositories/reaction-role-repository.js', () => ({
  default: {
    create: vi.fn(),
    delete: vi.fn(),
    findAll: vi.fn(),
    deleteByMessages: vi.fn(),
    deleteByRoles: vi.fn(),
  },
}));

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../src/utils/admin-log.js', () => ({
  logReactionRole: vi.fn(async () => undefined),
  logReactionRoleFailure: vi.fn(async () => undefined),
  logBindingsForgotten: vi.fn(async () => undefined),
}));

import guildAvailable from '../src/events/guildAvailable.js';
import reactionRoles from '../src/utils/reaction-role-manager.js';
import reactionRoleRepo from '../src/db/repositories/reaction-role-repository.js';
import configManager from '../src/config/config.js';
import type { ReactionRoleRow } from '../src/types/database.js';

const repo = vi.mocked(reactionRoleRepo);
const GUILD = '100000000000000001';

function row(id: number, messageId: string, emoji: string, roleId: string): ReactionRoleRow {
  return {
    id,
    guild_id: GUILD,
    channel_id: '200000000000000001',
    message_id: messageId,
    emoji_key: emoji,
    emoji_display: emoji,
    role_id: roleId,
    command: null,
    created_by: 'admin',
    created_at: new Date(),
  };
}

let client: Client;

beforeEach(() => {
  vi.clearAllMocks();
  configManager.config.discord.serverId = GUILD;
  client = new Client({ intents: [] });
});

afterEach(async () => {
  await client.destroy();
});

describe('a start of the bot during an outage at Discord', () => {
  it('keeps every binding while Discord cannot send the server', async () => {
    repo.findAll.mockResolvedValue([
      row(1, '300000000000000001', '👍', '400000000000000001'),
      row(2, '300000000000000001', '🎮', '400000000000000002'),
    ]);
    // What discord.js does with the READY packet, which names the servers and
    // nothing else of them. One that does not come after it stays like this.
    const guilds = client.guilds as unknown as { _add(data: object): { available: boolean } };
    expect(guilds._add({ id: GUILD, unavailable: true }).available).toBe(false);

    await reactionRoles.load(client);

    expect(repo.deleteByRoles).not.toHaveBeenCalled();
    expect(repo.deleteByMessages).not.toHaveBeenCalled();
    expect(reactionRoles.bindings().map((binding) => binding.id)).toEqual([1, 2]);
  });

  it('checks them once the server comes, and not every time after', async () => {
    repo.findAll.mockResolvedValue([
      row(1, '300000000000000001', '👍', '400000000000000001'),
      row(2, '300000000000000001', '🎮', '400000000000000002'),
    ]);
    const guilds = client.guilds as unknown as { _add(data: object): object };
    guilds._add({ id: GUILD, unavailable: true });
    await reactionRoles.load(client);

    // The server as it comes: one of the two roles is gone, the message is there.
    const guild = {
      id: GUILD,
      available: true,
      members: { fetch: async () => new Map() },
      roles: { cache: new Map([['400000000000000001', {}]]) },
      channels: {
        fetch: async () => ({ isTextBased: () => true, messages: { fetch: async () => ({}) } }),
      },
    };
    await guildAvailable.execute(guild as never);

    expect(repo.deleteByRoles).toHaveBeenCalledWith(['400000000000000002']);
    expect(repo.deleteByMessages).not.toHaveBeenCalled();
    expect(reactionRoles.bindings().map((binding) => binding.id)).toEqual([1]);

    // discord.js reports the server again after each new gateway session.
    guild.roles.cache.clear();
    await guildAvailable.execute(guild as never);
    expect(repo.deleteByRoles).toHaveBeenCalledTimes(1);
  });
});

describe('bindings that cannot be read', () => {
  it('leave those in use as they are', async () => {
    const guilds = client.guilds as unknown as { _add(data: object): object };
    guilds._add({ id: GUILD, unavailable: true });
    repo.findAll.mockResolvedValue([row(1, '300000000000000001', '👍', '400000000000000001')]);
    await reactionRoles.load(client);

    repo.findAll.mockRejectedValue(new Error('Connection terminated unexpectedly'));

    await expect(reactionRoles.load(client)).rejects.toThrow('Connection terminated');
    expect(reactionRoles.bindings().map((binding) => binding.id)).toEqual([1]);
  });
});
