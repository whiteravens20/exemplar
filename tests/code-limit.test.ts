import { ChannelType } from 'discord.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { sendMessage } = vi.hoisted(() => ({ sendMessage: vi.fn() }));

vi.mock('../src/utils/n8n-client.js', () => ({
  default: class {
    sendMessage = sendMessage;
  },
  redactWebhookUrl: (url: string) => url,
}));
vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import messageCreate from '../src/events/messageCreate.js';
import codeCommand from '../src/slashcommands/code.js';
import { t } from '../src/utils/i18n.js';

describe('the limit of five messages a minute', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-27T12:00:00Z') });
    sendMessage.mockResolvedValue({ success: true, data: { response: 'Here you go.' } });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** /code by a member; gives what the bot answered without asking n8n. */
  async function code(userId: string): Promise<string | undefined> {
    const asked = sendMessage.mock.calls.length;
    const editReply = vi.fn().mockResolvedValue(undefined);
    await codeCommand.execute({
      user: { id: userId, username: 'alice' },
      client: { guilds: { cache: new Map() } },
      options: { getString: () => 'sort a list in Python' },
      deferReply: vi.fn().mockResolvedValue(undefined),
      editReply,
    } as never);
    expect(editReply).toHaveBeenCalledTimes(1);
    return sendMessage.mock.calls.length === asked ? editReply.mock.calls[0][0].content : undefined;
  }

  let messages = 0;
  async function dm(userId: string): Promise<string> {
    const reply = vi.fn().mockResolvedValue(undefined);
    await messageCreate.execute({
      id: `message-${messages++}`,
      content: 'hello',
      author: { id: userId, username: 'alice', bot: false },
      channel: { type: ChannelType.DM, sendTyping: vi.fn().mockResolvedValue(undefined) },
      guild: null,
      client: { user: { id: 'bot-1' }, guilds: { cache: new Map() }, commands: new Map() },
      reply,
    } as never);
    return reply.mock.calls[0][0].content;
  }

  it('has the sixth /code within a minute wait', async () => {
    for (let n = 1; n <= 5; n++) expect(await code('user-1')).toBeUndefined();
    expect(sendMessage).toHaveBeenCalledTimes(5);

    expect(await code('user-1')).toBe(t('assistant.rateLimited', { count: 60 }));

    expect(sendMessage).toHaveBeenCalledTimes(5);
  });

  it('counts messages and /code together', async () => {
    for (let n = 1; n <= 3; n++) expect(await dm('user-2')).toBe('Here you go.');
    for (let n = 1; n <= 2; n++) expect(await code('user-2')).toBeUndefined();

    expect(await dm('user-2')).toBe(t('assistant.rateLimited', { count: 60 }));
    expect(await code('user-2')).toBe(t('assistant.rateLimited', { count: 60 }));
    expect(sendMessage).toHaveBeenCalledTimes(5);
  });
});
