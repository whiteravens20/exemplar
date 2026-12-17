import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GuildMemberFlagsBitField } from 'discord.js';

vi.mock('../src/utils/admin-log.js', () => ({
  logMemberJoin: vi.fn(async () => undefined),
}));

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import event from '../src/events/guildMemberAdd.js';
import { logMemberJoin } from '../src/utils/admin-log.js';
import configManager from '../src/config/config.js';

const logged = vi.mocked(logMemberJoin);

/** A member who has just joined the server `guildId`. */
function joined(send: any = vi.fn(async () => undefined), guildId = 'g1') {
  return {
    id: '42',
    user: { id: '42', bot: false },
    guild: { id: guildId, name: 'Raven Den' },
    flags: new GuildMemberFlagsBitField(0),
    send,
  } as any;
}

beforeEach(() => {
  vi.clearAllMocks();
  configManager.config.discord.serverId = 'g1';
  configManager.config.bot.welcomeDmText = 'Hi {user}';
});

describe('a member who joins', () => {
  it('is logged, then welcomed', async () => {
    const order: string[] = [];
    logged.mockImplementationOnce(async () => {
      order.push('logged');
    });
    await event.execute(joined(vi.fn(async () => void order.push('welcomed'))));
    expect(order).toEqual(['logged', 'welcomed']);
  });

  it('stays logged when the welcome is refused, and nothing throws', async () => {
    const member = joined(vi.fn(async () => Promise.reject(new Error('Cannot send messages to this user'))));
    await expect(event.execute(member)).resolves.toBeUndefined();
    expect(logged).toHaveBeenCalledWith(member);
    expect(member.send).toHaveBeenCalledTimes(1);
  });

  it('of another server is neither logged nor welcomed', async () => {
    const member = joined(undefined, 'elsewhere');
    await event.execute(member);
    expect(logged).not.toHaveBeenCalled();
    expect(member.send).not.toHaveBeenCalled();
  });
});
