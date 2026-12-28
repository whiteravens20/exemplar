import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ChannelType } from 'discord.js';

const sendMessage = vi.hoisted(() => vi.fn());

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../src/utils/n8n-client.js', () => ({
  default: class {
    sendMessage = sendMessage;
  },
  redactWebhookUrl: (url: string) => url,
}));

vi.mock('../src/utils/ai-moderation.js', () => ({
  isEnabled: vi.fn(() => false),
  analyzeAndAct: vi.fn(),
}));

vi.mock('../src/db/repositories/conversation-repository.js', () => ({
  default: {
    getRecentMessages: vi.fn().mockResolvedValue([]),
    saveMessage: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('../src/db/repositories/analytics-repository.js', () => ({
  default: {
    logMessage: vi.fn().mockResolvedValue(undefined),
  },
}));

import event from '../src/events/messageCreate.js';
import configManager from '../src/config/config.js';

function createMessage(overrides: {
  id: string;
  content: string;
  channelType: ChannelType;
}) {
  const reply = vi.fn().mockResolvedValue(undefined);
  const sendTyping = vi.fn().mockResolvedValue(undefined);

  return {
    id: overrides.id,
    partial: false,
    content: overrides.content,
    author: { id: 'user-1', username: 'alice', bot: false },
    channel:
      overrides.channelType === ChannelType.DM
        ? { type: ChannelType.DM, sendTyping }
        : { type: overrides.channelType },
    guild:
      overrides.channelType === ChannelType.DM
        ? null
        : { members: { me: { roles: { botRole: null } } } },
    client: {
      user: { id: 'bot-123' },
      guilds: { cache: new Map() },
      commands: new Map(),
    },
    reply,
  } as never;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(configManager, 'getAllowedRoles').mockReturnValue([]);
  configManager.config.discord.serverId = 'server-1';
  configManager.config.bot.mentionResponse = 'Send me a DM to chat!';
  sendMessage.mockResolvedValue({ success: true, data: { response: 'AI answer' } });
});

describe('bot mentions in DMs and public channels', () => {
  it('forwards a DM mentioning the bot to the AI assistant', async () => {
    const message = createMessage({
      id: 'dm-mention-1',
      content: '<@bot-123> help me with X',
      channelType: ChannelType.DM,
    });

    await event.execute(message);

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith(
      'user-1',
      'alice',
      '<@bot-123> help me with X',
      'server-1',
      'chat',
      []
    );
    expect((message as { reply: ReturnType<typeof vi.fn> }).reply).toHaveBeenCalledWith({
      content: 'AI answer',
    });
  });

  it('replies with the mention response for a public channel mention', async () => {
    const message = createMessage({
      id: 'guild-mention-1',
      content: '<@bot-123> hello',
      channelType: ChannelType.GuildText,
    });

    await event.execute(message);

    expect(sendMessage).not.toHaveBeenCalled();
    expect((message as { reply: ReturnType<typeof vi.fn> }).reply).toHaveBeenCalledWith({
      content: 'Send me a DM to chat!',
    });
  });
});
