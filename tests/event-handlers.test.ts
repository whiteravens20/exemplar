import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Events } from 'discord.js';

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
// Both read the server's audit log and are tested on their own.
vi.mock('../src/utils/member-departure.js', () => ({ trackDeparture: vi.fn() }));
vi.mock('../src/utils/admin-log.js', () => ({ logMemberLeave: vi.fn() }));

import configManager from '../src/config/config.js';
import error from '../src/events/error.js';
import guildMemberRemove from '../src/events/guildMemberRemove.js';
import guildRoleDelete from '../src/events/guildRoleDelete.js';
import interactionCreate from '../src/events/interactionCreate.js';
import messageDelete from '../src/events/messageDelete.js';
import messageReactionAdd from '../src/events/messageReactionAdd.js';
import messageReactionRemove from '../src/events/messageReactionRemove.js';
import { logMemberLeave } from '../src/utils/admin-log.js';
import logger from '../src/utils/logger.js';
import { trackDeparture } from '../src/utils/member-departure.js';
import reactionRoles from '../src/utils/reaction-role-manager.js';

const guild = { id: 'guild-1' };

beforeEach(() => {
  vi.resetAllMocks();
  configManager.config.discord.serverId = guild.id;
  vi.spyOn(reactionRoles, 'forgetMessages').mockResolvedValue(undefined);
  vi.spyOn(reactionRoles, 'forgetRoles').mockResolvedValue(undefined);
  vi.spyOn(reactionRoles, 'handleReaction').mockResolvedValue(undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('an error of the connection to Discord', () => {
  it.each([
    [new Error('lost'), 'lost'],
    ['lost', 'lost'],
    [undefined, 'undefined'],
  ])('is written down, whatever it is: %s', (value, text) => {
    expect(error.name).toBe(Events.Error);
    error.execute(value);

    expect(logger.error).toHaveBeenCalledExactlyOnceWith('Discord client error', {
      error: text,
      stack: expect.stringContaining('Error: '),
    });
  });
});

describe('a member who leaves', () => {
  const member = { id: 'user-1', guild };

  it('is written down with how that came about', async () => {
    const departure = { kind: 'left' } as const;
    vi.mocked(trackDeparture).mockResolvedValue(departure);

    expect(guildMemberRemove.name).toBe(Events.GuildMemberRemove);
    await guildMemberRemove.execute(member);

    expect(trackDeparture).toHaveBeenCalledExactlyOnceWith(guild, 'user-1');
    expect(logMemberLeave).toHaveBeenCalledExactlyOnceWith(guild, member, departure);
  });

  it('is not written down twice when it was the bot that removed them', async () => {
    vi.mocked(trackDeparture).mockResolvedValue({ kind: 'byBot' });

    await guildMemberRemove.execute(member);

    expect(logMemberLeave).not.toHaveBeenCalled();
  });

  it('of another server is none of the bot’s business', async () => {
    await guildMemberRemove.execute({ id: 'user-1', guild: { id: 'guild-2' } });

    expect(trackDeparture).not.toHaveBeenCalled();
    expect(logMemberLeave).not.toHaveBeenCalled();
  });
});

describe('what reaction roles are told', () => {
  it('that a role is gone', async () => {
    expect(guildRoleDelete.name).toBe(Events.GuildRoleDelete);
    await guildRoleDelete.execute({ id: 'role-1', guild });

    expect(reactionRoles.forgetRoles).toHaveBeenCalledExactlyOnceWith(
      guild,
      ['role-1'],
      'roleDeleted'
    );
  });

  it('that a message is gone, if it was one of the server', async () => {
    expect(messageDelete.name).toBe(Events.MessageDelete);
    await messageDelete.execute({ id: 'message-1', guild: null });
    expect(reactionRoles.forgetMessages).not.toHaveBeenCalled();

    await messageDelete.execute({ id: 'message-1', guild });
    expect(reactionRoles.forgetMessages).toHaveBeenCalledExactlyOnceWith(
      guild,
      ['message-1'],
      'messageDeleted'
    );
  });

  it.each([
    ['given', messageReactionAdd, Events.MessageReactionAdd, 'add'],
    ['taken back', messageReactionRemove, Events.MessageReactionRemove, 'remove'],
  ])('that a reaction was %s', async (_title, event, name, change) => {
    const reaction = { emoji: { name: '👍' } };
    const user = { id: 'user-1' };

    expect(event.name).toBe(name);
    await event.execute(reaction, user);

    expect(reactionRoles.handleReaction).toHaveBeenCalledExactlyOnceWith(reaction, user, change);
  });
});

describe('suggestions while a command is typed', () => {
  const autocomplete = vi.fn();
  const typing = (command: object | undefined, inGuild = false) => ({
    commandName: 'reactionrole',
    client: { commands: new Map([['reactionrole', command]]) },
    isAutocomplete: () => true,
    inGuild: () => inGuild,
    respond: vi.fn(),
  });

  it.each([
    ['in a channel, where commands do not run', typing({ autocomplete }, true)],
    ['for a command that has none', typing({})],
    ['for a command there is not', typing(undefined)],
  ])('are none %s', async (_title, interaction) => {
    await interactionCreate.execute(interaction);

    // Without any answer Discord shows that loading them failed.
    expect(interaction.respond).toHaveBeenCalledExactlyOnceWith([]);
    expect(autocomplete).not.toHaveBeenCalled();
  });

  it('that fail are not worth an error to the one who is typing', async () => {
    autocomplete.mockRejectedValue(new Error('Unknown interaction'));

    await interactionCreate.execute(typing({ autocomplete }));

    expect(logger.warn).toHaveBeenCalledExactlyOnceWith('Autocomplete failed', {
      command: 'reactionrole',
      error: 'Unknown interaction',
    });
  });
});
