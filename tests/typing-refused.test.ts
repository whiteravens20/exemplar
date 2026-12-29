import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChannelType } from 'discord.js';

const { sendMessage } = vi.hoisted(() => ({ sendMessage: vi.fn() }));
vi.mock('../src/utils/n8n-client.js', () => ({
  redactWebhookUrl: (url: string) => url,
  default: class {
    sendMessage = sendMessage;
  },
}));
vi.mock('../src/db/connection.js', () => ({
  default: { isAvailable: () => false, query: vi.fn() },
}));
vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import configManager from '../src/config/config.js';
import messageCreate from '../src/events/messageCreate.js';

beforeEach(() => {
  vi.clearAllMocks();
  configManager.config.moderation.allowedRoles = [];
  sendMessage.mockResolvedValue({ success: true, data: { response: 'Hello Alice' } });
});
afterEach(() => vi.restoreAllMocks());

describe('a question while Discord does not show that the bot is typing', () => {
  it('is answered all the same', async () => {
    const reply = vi.fn();

    await messageCreate.execute({
      id: 'message-1',
      partial: false,
      author: { id: 'user-1', username: 'alice', bot: false },
      client: { user: { id: 'bot-1' }, commands: new Map(), guilds: { cache: new Map() } },
      content: 'hello',
      guild: null,
      channel: {
        type: ChannelType.DM,
        sendTyping: vi.fn().mockRejectedValue(new Error('Service Unavailable')),
      },
      reply,
    });

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(reply).toHaveBeenCalledExactlyOnceWith({ content: 'Hello Alice' });
  });
});
