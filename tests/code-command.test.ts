import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MessageFlags } from 'discord.js';

const mockSendMessage = vi.hoisted(() => vi.fn());

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../src/utils/n8n-client.js', () => ({
  default: class {
    sendMessage = mockSendMessage;
  },
}));

vi.mock('../src/utils/rate-limiter.js', () => ({
  assistantLimiter: {
    checkLimit: vi.fn(async () => ({ allowed: true, remaining: 4, resetTime: 0 })),
  },
}));

vi.mock('../src/utils/message-splitter.js', () => ({
  splitMessage: vi.fn((text: string) => [text]),
}));

vi.mock('../src/utils/i18n.js', () => ({
  t: vi.fn((key: string) => key),
}));

vi.mock('../src/db/repositories/conversation-repository.js', () => ({
  default: {
    getRecentMessages: vi.fn(),
    saveMessage: vi.fn(),
  },
}));

vi.mock('../src/db/repositories/analytics-repository.js', () => ({
  default: {
    logMessage: vi.fn(),
  },
}));

vi.mock('../src/slashcommands/shared.js', () => ({
  withAppAvailability: vi.fn((builder: unknown) => builder),
  getDmAccess: vi.fn(),
}));

import command from '../src/slashcommands/code.js';
import configManager from '../src/config/config.js';
import logger from '../src/utils/logger.js';
import conversationRepo from '../src/db/repositories/conversation-repository.js';
import analyticsRepo from '../src/db/repositories/analytics-repository.js';
import { getDmAccess } from '../src/slashcommands/shared.js';
import { splitMessage } from '../src/utils/message-splitter.js';

function createInteraction(message = 'help me') {
  return {
    user: { id: 'user-1', username: 'dev' },
    options: {
      getString: vi.fn().mockReturnValue(message),
    },
    reply: vi.fn().mockResolvedValue(undefined),
    deferReply: vi.fn().mockResolvedValue(undefined),
    editReply: vi.fn().mockResolvedValue(undefined),
    followUp: vi.fn().mockResolvedValue(undefined),
  } as never;
}

const allowedAccess = { guild: null, member: null, isAiAllowed: true, isAdmin: false };
const deniedAccess = { guild: null, member: null, isAiAllowed: false, isAdmin: false };

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(1_000);

  configManager.config.discord.serverId = 'server-1';
  configManager.config.bot.restrictedResponse = 'Access restricted';

  vi.mocked(getDmAccess).mockResolvedValue(allowedAccess);
  vi.mocked(conversationRepo.getRecentMessages).mockResolvedValue([]);
  vi.mocked(conversationRepo.saveMessage).mockResolvedValue(undefined as never);
  vi.mocked(analyticsRepo.logMessage).mockResolvedValue(undefined as never);
  vi.mocked(splitMessage).mockImplementation((text: string) => [text]);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('access and input checks', () => {
  it('replies ephemerally with the restricted response when AI access is denied', async () => {
    vi.mocked(getDmAccess).mockResolvedValue(deniedAccess);
    const interaction = createInteraction('write code');

    await command.execute(interaction);

    expect(interaction.reply).toHaveBeenCalledWith({
      content: 'Access restricted',
      flags: MessageFlags.Ephemeral,
    });
    expect(interaction.options.getString).not.toHaveBeenCalled();
    expect(interaction.deferReply).not.toHaveBeenCalled();
    expect(mockSendMessage).not.toHaveBeenCalled();
  });

  it('replies ephemerally with the empty-message key when the message is only whitespace', async () => {
    const interaction = createInteraction('   \t\n  ');

    await command.execute(interaction);

    expect(interaction.options.getString).toHaveBeenCalledWith('message', true);
    expect(interaction.reply).toHaveBeenCalledWith({
      content: 'commands.code.empty',
      flags: MessageFlags.Ephemeral,
    });
    expect(interaction.deferReply).not.toHaveBeenCalled();
    expect(conversationRepo.getRecentMessages).not.toHaveBeenCalled();
    expect(mockSendMessage).not.toHaveBeenCalled();
  });
});

describe('successful execution', () => {
  it('trims input, fetches context, calls n8n, saves conversation, logs analytics, and edits reply for a single chunk', async () => {
    const context = [{ role: 'user', content: 'previous' }];
    vi.mocked(conversationRepo.getRecentMessages).mockResolvedValue(context as never);
    mockSendMessage.mockImplementation(async () => {
      vi.advanceTimersByTime(250);
      return { success: true, data: { response: 'Use const.' } };
    });
    const interaction = createInteraction('  help me  ');

    await command.execute(interaction);

    expect(interaction.deferReply).toHaveBeenCalledTimes(1);
    expect(conversationRepo.getRecentMessages).toHaveBeenCalledWith('user-1', 20);
    expect(mockSendMessage).toHaveBeenCalledWith(
      'user-1',
      'dev',
      'help me',
      'server-1',
      'code',
      context
    );
    expect(conversationRepo.saveMessage).toHaveBeenCalledWith(
      'user-1',
      'dev',
      'help me',
      'Use const.'
    );
    // "help me" (7) + "Use const." (10) = 17 chars -> ceil(17 / 4) = 5 tokens
    expect(analyticsRepo.logMessage).toHaveBeenCalledWith('user-1', 'dev', 'dm', 'code', 250, 5);
    expect(interaction.editReply).toHaveBeenCalledWith({ content: 'Use const.' });
    expect(interaction.followUp).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith('Code command processed', {
      userId: 'user-1',
      responseLength: 10,
      chunks: 1,
    });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('sends subsequent chunks via followUp and logs total chunk count', async () => {
    mockSendMessage.mockResolvedValue({ success: true, data: { response: 'long reply' } });
    vi.mocked(splitMessage).mockReturnValue(['chunk 1', 'chunk 2', 'chunk 3']);
    const interaction = createInteraction('explain');

    await command.execute(interaction);

    expect(splitMessage).toHaveBeenCalledWith('long reply');
    expect(interaction.editReply).toHaveBeenCalledTimes(1);
    expect(interaction.editReply).toHaveBeenCalledWith({ content: 'chunk 1' });
    expect(interaction.followUp).toHaveBeenCalledTimes(2);
    expect(interaction.followUp).toHaveBeenNthCalledWith(1, { content: 'chunk 2' });
    expect(interaction.followUp).toHaveBeenNthCalledWith(2, { content: 'chunk 3' });
    expect(logger.info).toHaveBeenCalledWith('Code command processed', {
      userId: 'user-1',
      responseLength: 10,
      chunks: 3,
    });
  });

  it('logs and continues when saving the conversation fails', async () => {
    mockSendMessage.mockResolvedValue({ success: true, data: { response: 'ok' } });
    vi.mocked(conversationRepo.saveMessage).mockRejectedValue(new Error('db down'));
    const interaction = createInteraction('hi');

    await command.execute(interaction);

    expect(logger.error).toHaveBeenCalledWith('Failed to save conversation', { error: 'db down' });
    expect(analyticsRepo.logMessage).toHaveBeenCalledTimes(1);
    expect(interaction.editReply).toHaveBeenCalledWith({ content: 'ok' });
  });

  it('logs and continues when logging analytics fails', async () => {
    mockSendMessage.mockResolvedValue({ success: true, data: { response: 'ok' } });
    vi.mocked(analyticsRepo.logMessage).mockRejectedValue(new Error('metrics down'));
    const interaction = createInteraction('hi');

    await command.execute(interaction);

    expect(logger.error).toHaveBeenCalledWith('Failed to log analytics', { error: 'metrics down' });
    expect(interaction.editReply).toHaveBeenCalledWith({ content: 'ok' });
  });
});

describe('n8n error mapping', () => {
  it('reports timeout error when result.error includes "timeout" even without a status', async () => {
    mockSendMessage.mockResolvedValue({ success: false, error: 'request timeout' });
    const interaction = createInteraction('hi');

    await command.execute(interaction);

    expect(logger.error).toHaveBeenCalledWith('Code command n8n error', {
      userId: 'user-1',
      status: undefined,
      error: 'request timeout',
    });
    expect(interaction.editReply).toHaveBeenCalledWith({ content: 'assistant.errors.timeout' });
    expect(conversationRepo.saveMessage).not.toHaveBeenCalled();
    expect(analyticsRepo.logMessage).not.toHaveBeenCalled();
  });

  it('reports unavailable when the call fails without a status and is not a timeout', async () => {
    mockSendMessage.mockResolvedValue({ success: false, error: 'ECONNREFUSED' });
    const interaction = createInteraction('hi');

    await command.execute(interaction);

    expect(interaction.editReply).toHaveBeenCalledWith({ content: 'assistant.errors.unavailable' });
  });

  it('reports notFound on HTTP 404', async () => {
    mockSendMessage.mockResolvedValue({ success: false, status: 404, error: 'Not Found' });
    const interaction = createInteraction('hi');

    await command.execute(interaction);

    expect(interaction.editReply).toHaveBeenCalledWith({ content: 'assistant.errors.notFound' });
  });

  it('reports auth error on HTTP 401', async () => {
    mockSendMessage.mockResolvedValue({ success: false, status: 401, error: 'Unauthorized' });
    const interaction = createInteraction('hi');

    await command.execute(interaction);

    expect(interaction.editReply).toHaveBeenCalledWith({ content: 'assistant.errors.auth' });
  });

  it('reports auth error on HTTP 403', async () => {
    mockSendMessage.mockResolvedValue({ success: false, status: 403, error: 'Forbidden' });
    const interaction = createInteraction('hi');

    await command.execute(interaction);

    expect(interaction.editReply).toHaveBeenCalledWith({ content: 'assistant.errors.auth' });
  });

  it('reports unavailable on HTTP 500', async () => {
    mockSendMessage.mockResolvedValue({ success: false, status: 500, error: 'Server Error' });
    const interaction = createInteraction('hi');

    await command.execute(interaction);

    expect(interaction.editReply).toHaveBeenCalledWith({ content: 'assistant.errors.unavailable' });
  });

  it('reports processing error on HTTP 499', async () => {
    mockSendMessage.mockResolvedValue({ success: false, status: 499, error: 'Client Closed' });
    const interaction = createInteraction('hi');

    await command.execute(interaction);

    expect(interaction.editReply).toHaveBeenCalledWith({ content: 'assistant.errors.processing' });
  });

  it('reports processing error when result.success is true but response text is empty', async () => {
    mockSendMessage.mockResolvedValue({ success: true, data: { response: '' } });
    const interaction = createInteraction('hi');

    await command.execute(interaction);

    expect(interaction.editReply).toHaveBeenCalledWith({ content: 'assistant.errors.processing' });
    expect(conversationRepo.saveMessage).not.toHaveBeenCalled();
  });
});
