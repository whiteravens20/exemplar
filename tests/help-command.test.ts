import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  type ChatInputCommandInteraction,
  type GuildMember,
} from 'discord.js';
import type { CommandContext } from '../src/types/discord.js';

const RESTRICTED_RESPONSE = 'You are not allowed to use this bot.';
const USER_ID = '123456789012345678';

vi.mock('../src/config/config.js', () => ({
  default: {
    config: {
      bot: {
        restrictedResponse: 'You are not allowed to use this bot.',
      },
      discord: {
        serverId: '111111111111111111',
      },
    },
    getAllowedRoles: vi.fn(() => []),
  },
}));

vi.mock('../src/utils/i18n.js', () => ({
  t: vi.fn((key: string) => key),
}));

vi.mock('../src/utils/logger.js', () => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('../src/slashcommands/shared.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/slashcommands/shared.js')>();
  return {
    ...actual,
    getDmAccess: vi.fn(),
  };
});

import helpCommand from '../src/slashcommands/help.js';
import { getDmAccess } from '../src/slashcommands/shared.js';
import logger from '../src/utils/logger.js';

const mockGetDmAccess = vi.mocked(getDmAccess);
const mockLoggerInfo = vi.mocked(logger.info);

const MODERATION_PERMISSIONS = [
  PermissionFlagsBits.ModerateMembers,
  PermissionFlagsBits.KickMembers,
  PermissionFlagsBits.BanMembers,
  PermissionFlagsBits.Administrator,
];

function createInteraction() {
  const reply = vi.fn().mockResolvedValue(undefined);
  const interaction = {
    client: {},
    user: { id: USER_ID },
    reply,
  } as unknown as ChatInputCommandInteraction;
  return { interaction, reply };
}

function createContext(): CommandContext {
  return {
    client: {},
    user: { id: USER_ID },
  } as unknown as CommandContext;
}

function createMember(canModerate: boolean) {
  const any = vi.fn(() => canModerate);
  const member = {
    permissions: { any },
  } as unknown as GuildMember;
  return { member, any };
}

function getReplyEmbed(reply: ReturnType<typeof vi.fn>): EmbedBuilder {
  const payload = reply.mock.calls[0]?.[0];
  expect(payload.flags).toBeUndefined();
  expect(payload.embeds).toHaveLength(1);
  return payload.embeds[0] as EmbedBuilder;
}

describe('helpMessage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('replies ephemerally with the restricted response when the user has neither AI access nor admin access', async () => {
    mockGetDmAccess.mockResolvedValue({
      guild: null,
      member: null,
      isAiAllowed: false,
      isAdmin: false,
    });
    const { interaction, reply } = createInteraction();

    await helpCommand.execute(interaction);

    expect(mockGetDmAccess).toHaveBeenCalledWith(interaction);
    expect(reply).toHaveBeenCalledTimes(1);
    expect(reply).toHaveBeenCalledWith({
      content: RESTRICTED_RESPONSE,
      flags: MessageFlags.Ephemeral,
    });
    expect(mockLoggerInfo).not.toHaveBeenCalled();
  });

  it('shows usage, standard user commands, intro, and note for an AI-allowed member without moderation or admin access', async () => {
    mockGetDmAccess.mockResolvedValue({
      guild: null,
      member: null,
      isAiAllowed: true,
      isAdmin: false,
    });
    const { interaction, reply } = createInteraction();

    await helpCommand.execute(interaction);

    const embed = getReplyEmbed(reply);
    expect(embed.data.color).toBe(0x0099ff);
    expect(embed.data.title).toBe('commands.help.title');
    expect(embed.data.description).toBe('commands.help.intro');
    expect(embed.data.timestamp).toBeDefined();
    expect(embed.data.fields).toEqual([
      { name: 'commands.help.usage.name', value: 'commands.help.usage.value' },
      { name: 'commands.help.userCommands.name', value: 'commands.help.userCommands.value' },
      { name: 'commands.help.note.name', value: 'commands.help.note.value' },
    ]);
    expect(mockLoggerInfo).toHaveBeenCalledWith('Help command executed', {
      userId: USER_ID,
      canModerate: false,
      isAdmin: false,
    });
  });

  it('shows moderation commands when the member has a moderation permission', async () => {
    const { member, any } = createMember(true);
    mockGetDmAccess.mockResolvedValue({
      guild: null,
      member,
      isAiAllowed: true,
      isAdmin: false,
    });
    const { interaction, reply } = createInteraction();

    await helpCommand.execute(interaction);

    expect(any).toHaveBeenCalledWith(MODERATION_PERMISSIONS);
    const embed = getReplyEmbed(reply);
    expect(embed.data.fields).toEqual([
      { name: 'commands.help.usage.name', value: 'commands.help.usage.value' },
      { name: 'commands.help.userCommands.name', value: 'commands.help.userCommands.value' },
      {
        name: 'commands.help.moderationCommands.name',
        value: 'commands.help.moderationCommands.value',
      },
      { name: 'commands.help.note.name', value: 'commands.help.note.value' },
    ]);
    expect(mockLoggerInfo).toHaveBeenCalledWith('Help command executed', {
      userId: USER_ID,
      canModerate: true,
      isAdmin: false,
    });
  });

  it('shows staff intro, staff user commands, and admin commands without usage for an admin without AI access', async () => {
    const { member, any } = createMember(false);
    mockGetDmAccess.mockResolvedValue({
      guild: null,
      member,
      isAiAllowed: false,
      isAdmin: true,
    });
    const { interaction, reply } = createInteraction();

    await helpCommand.execute(interaction);

    expect(any).toHaveBeenCalledWith(MODERATION_PERMISSIONS);
    const embed = getReplyEmbed(reply);
    expect(embed.data.description).toBe('commands.help.staffIntro');
    expect(embed.data.fields).toEqual([
      { name: 'commands.help.userCommands.name', value: 'commands.help.userCommands.staffValue' },
      { name: 'commands.help.adminCommands.name', value: 'commands.help.adminCommands.value' },
      { name: 'commands.help.note.name', value: 'commands.help.note.value' },
    ]);
    expect(mockLoggerInfo).toHaveBeenCalledWith('Help command executed', {
      userId: USER_ID,
      canModerate: false,
      isAdmin: true,
    });
  });

  it('shows all command groups for an AI-allowed admin with moderation permissions', async () => {
    const { member } = createMember(true);
    mockGetDmAccess.mockResolvedValue({
      guild: null,
      member,
      isAiAllowed: true,
      isAdmin: true,
    });
    const { interaction, reply } = createInteraction();

    await helpCommand.execute(interaction);

    const embed = getReplyEmbed(reply);
    expect(embed.data.description).toBe('commands.help.intro');
    expect(embed.data.fields).toEqual([
      { name: 'commands.help.usage.name', value: 'commands.help.usage.value' },
      { name: 'commands.help.userCommands.name', value: 'commands.help.userCommands.value' },
      {
        name: 'commands.help.moderationCommands.name',
        value: 'commands.help.moderationCommands.value',
      },
      { name: 'commands.help.adminCommands.name', value: 'commands.help.adminCommands.value' },
      { name: 'commands.help.note.name', value: 'commands.help.note.value' },
    ]);
    expect(mockLoggerInfo).toHaveBeenCalledWith('Help command executed', {
      userId: USER_ID,
      canModerate: true,
      isAdmin: true,
    });
  });

  it('returns the restricted message content from reactionReply when access is denied', async () => {
    mockGetDmAccess.mockResolvedValue({
      guild: null,
      member: null,
      isAiAllowed: false,
      isAdmin: false,
    });
    const context = createContext();

    const message = await helpCommand.reactionReply!(context);

    expect(mockGetDmAccess).toHaveBeenCalledWith(context);
    expect(message).toEqual({ content: RESTRICTED_RESPONSE });
  });

  it('returns the help embed message from reactionReply when access is allowed', async () => {
    mockGetDmAccess.mockResolvedValue({
      guild: null,
      member: null,
      isAiAllowed: true,
      isAdmin: false,
    });
    const context = createContext();

    const message = await helpCommand.reactionReply!(context);

    expect(message.embeds).toHaveLength(1);
    expect((message.embeds![0] as EmbedBuilder).data.title).toBe('commands.help.title');
  });
});
