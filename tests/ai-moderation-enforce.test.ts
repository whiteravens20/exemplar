import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChannelType, DiscordAPIError, RESTJSONErrorCodes } from 'discord.js';

const {
  mockTriggerWorkflow,
  mockApplyWarn,
  mockApplyTimeout,
  mockApplyDeleteMessage,
  mockLoggerWarn,
  mockLoggerError,
  mockLoggerInfo,
} = vi.hoisted(() => ({
  mockTriggerWorkflow: vi.fn(),
  mockApplyWarn: vi.fn(),
  mockApplyTimeout: vi.fn(),
  mockApplyDeleteMessage: vi.fn(),
  mockLoggerWarn: vi.fn(),
  mockLoggerError: vi.fn(),
  mockLoggerInfo: vi.fn(),
}));

vi.mock('../src/utils/n8n-client.js', () => ({
  default: class MockN8NClient {
    triggerWorkflow = mockTriggerWorkflow;
  },
}));

vi.mock('../src/db/repositories/warning-repository.js', () => ({
  default: {
    getRecentWarningSummaries: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('../src/db/repositories/moderation-log-repository.js', () => ({
  default: new Proxy(
    {},
    {
      get: (_target, prop) => {
        if (prop === '__esModule') return true;
        if (prop === 'then') return undefined;
        return vi.fn().mockResolvedValue(null);
      },
    }
  ),
}));

vi.mock('../src/utils/moderation-actions.js', async () => {
  const actual = await vi.importActual<
    typeof import('../src/utils/moderation-actions.js')
  >('../src/utils/moderation-actions.js');
  return {
    ...actual,
    applyWarn: (...args: unknown[]) => mockApplyWarn(...args),
    applyTimeout: (...args: unknown[]) => mockApplyTimeout(...args),
    applyDeleteMessage: (...args: unknown[]) => mockApplyDeleteMessage(...args),
  };
});

vi.mock('../src/utils/logger.js', () => ({
  default: {
    info: (...args: unknown[]) => mockLoggerInfo(...args),
    warn: (...args: unknown[]) => mockLoggerWarn(...args),
    error: (...args: unknown[]) => mockLoggerError(...args),
    debug: vi.fn(),
  },
}));

import configManager from '../src/config/config.js';
import { t } from '../src/utils/i18n.js';
import { analyzeAndAct } from '../src/utils/ai-moderation.js';

const BOT_USER = { id: 'bot-1' };
const MOD_LOG_CHANNEL_ID = 'mod-log-1';

function expectedActor() {
  return {
    id: BOT_USER.id,
    label: t('moderation.aiModerator'),
    type: 'ai',
  };
}

function makeMessage(overrides: Record<string, unknown> = {}) {
  const modLogSend = vi.fn().mockResolvedValue(undefined);
  const modLogChannel = {
    type: ChannelType.GuildText,
    send: modLogSend,
  };
  const member = {
    id: 'user-1',
    roles: { cache: new Map() },
  };
  const fetchMember = vi.fn().mockResolvedValue(member);
  const author = {
    bot: false,
    id: 'user-1',
    username: 'alice',
    tag: 'alice#0001',
  };
  const guild = {
    id: 'guild-1',
    members: { fetch: fetchMember },
    channels: {
      cache: new Map<string, unknown>([[MOD_LOG_CHANNEL_ID, modLogChannel]]),
    },
  };
  const message = {
    id: 'msg-1',
    author,
    system: false,
    content: 'hello world',
    channel: { type: ChannelType.GuildText, name: 'general' },
    channelId: 'chan-1',
    guild,
    member,
    client: { user: BOT_USER },
    ...overrides,
  };

  return { message, guild, author, member, fetchMember, modLogSend };
}

beforeEach(() => {
  vi.clearAllMocks();
  configManager.config.moderation.aiMode = 'enforce';
  configManager.config.moderation.aiModerationUrl = 'https://example.com/hook';
  configManager.config.moderation.includeChannels = ['chan-1'];
  configManager.config.moderation.exemptRoles = [];
  configManager.config.moderation.modLogChannelId = MOD_LOG_CHANNEL_ID;
});

describe('enforce (via analyzeAndAct)', () => {
  it('does nothing when message client has no bot user', async () => {
    mockTriggerWorkflow.mockResolvedValue({
      success: true,
      data: { verdict: { action: 'warn', reason: 'spam' } },
    });
    const { message } = makeMessage({ client: { user: null } });

    await analyzeAndAct(message as never);

    expect(mockApplyWarn).not.toHaveBeenCalled();
    expect(mockApplyTimeout).not.toHaveBeenCalled();
    expect(mockApplyDeleteMessage).not.toHaveBeenCalled();
    expect(mockLoggerWarn).not.toHaveBeenCalled();
  });

  it('applies warn with the verdict reason and AI actor', async () => {
    mockTriggerWorkflow.mockResolvedValue({
      success: true,
      data: { verdict: { action: 'warn', reason: 'spam' } },
    });
    mockApplyWarn.mockResolvedValue({ success: true });
    const { message, guild, author, modLogSend } = makeMessage();

    await analyzeAndAct(message as never);

    expect(mockApplyWarn).toHaveBeenCalledTimes(1);
    expect(mockApplyWarn).toHaveBeenCalledWith(
      guild,
      author,
      'spam',
      expectedActor()
    );
    expect(mockLoggerWarn).not.toHaveBeenCalled();
    expect(modLogSend).not.toHaveBeenCalled();
  });

  it('uses the default reason when verdict reason is omitted', async () => {
    mockTriggerWorkflow.mockResolvedValue({
      success: true,
      data: { verdict: { action: 'warn' } },
    });
    mockApplyWarn.mockResolvedValue({ success: true });
    const { message, guild, author } = makeMessage();

    await analyzeAndAct(message as never);

    expect(mockApplyWarn).toHaveBeenCalledWith(
      guild,
      author,
      t('aiModeration.defaultReason'),
      expectedActor()
    );
  });

  it('logs a warning and posts a failure log when warn fails', async () => {
    mockTriggerWorkflow.mockResolvedValue({
      success: true,
      data: { verdict: { action: 'warn', reason: 'spam' } },
    });
    mockApplyWarn.mockResolvedValue({
      success: false,
      content: 'database unavailable',
    });
    const { message, modLogSend } = makeMessage();

    await analyzeAndAct(message as never);

    expect(mockLoggerWarn).toHaveBeenCalledWith('AI moderation warn failed', {
      userId: 'user-1',
      detail: 'database unavailable',
    });
    expect(modLogSend).toHaveBeenCalledTimes(1);
  });

  it('applies timeout with parsed duration when target member exists', async () => {
    mockTriggerWorkflow.mockResolvedValue({
      success: true,
      data: { verdict: { action: 'timeout', duration: '10m', reason: 'flood' } },
    });
    mockApplyTimeout.mockResolvedValue({ success: true });
    const { message, member, fetchMember, modLogSend } = makeMessage();

    await analyzeAndAct(message as never);

    expect(fetchMember).toHaveBeenCalledWith('user-1');
    expect(mockApplyTimeout).toHaveBeenCalledTimes(1);
    expect(mockApplyTimeout).toHaveBeenCalledWith(
      member,
      10 * 60 * 1000,
      'flood',
      expectedActor()
    );
    expect(mockLoggerWarn).not.toHaveBeenCalled();
    expect(modLogSend).not.toHaveBeenCalled();
  });

  it('skips timeout and logs a warning when the member has left the server', async () => {
    mockTriggerWorkflow.mockResolvedValue({
      success: true,
      data: { verdict: { action: 'timeout', duration: '5m', reason: 'flood' } },
    });
    const { message, fetchMember, modLogSend } = makeMessage();
    fetchMember.mockRejectedValue(
      new DiscordAPIError(
        { code: RESTJSONErrorCodes.UnknownMember, message: 'Unknown Member' },
        RESTJSONErrorCodes.UnknownMember,
        404,
        'GET',
        '/guilds/guild-1/members/user-1',
        {}
      )
    );

    await analyzeAndAct(message as never);

    expect(mockApplyTimeout).not.toHaveBeenCalled();
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      'AI moderation timeout skipped — target not in guild',
      { userId: 'user-1' }
    );
    expect(modLogSend).not.toHaveBeenCalled();
  });

  it('posts a failure log when Discord does not say whether the member is there', async () => {
    mockTriggerWorkflow.mockResolvedValue({
      success: true,
      data: { verdict: { action: 'timeout', duration: '5m', reason: 'flood' } },
    });
    const { message, fetchMember, modLogSend } = makeMessage();
    fetchMember.mockRejectedValue(new Error('Service Unavailable'));

    await analyzeAndAct(message as never);

    expect(mockApplyTimeout).not.toHaveBeenCalled();
    expect(mockLoggerWarn).toHaveBeenCalledWith('AI moderation timeout failed', {
      userId: 'user-1',
      detail: 'Service Unavailable',
    });
    expect(modLogSend).toHaveBeenCalledTimes(1);
  });

  it('logs a warning and posts a failure log when timeout fails', async () => {
    mockTriggerWorkflow.mockResolvedValue({
      success: true,
      data: { verdict: { action: 'timeout', duration: '5m', reason: 'flood' } },
    });
    mockApplyTimeout.mockResolvedValue({
      success: false,
      content: 'cannot timeout',
    });
    const { message, modLogSend } = makeMessage();

    await analyzeAndAct(message as never);

    expect(mockLoggerWarn).toHaveBeenCalledWith('AI moderation timeout failed', {
      userId: 'user-1',
      detail: 'cannot timeout',
    });
    expect(modLogSend).toHaveBeenCalledTimes(1);
  });

  it('applies delete with the verdict reason and AI actor', async () => {
    mockTriggerWorkflow.mockResolvedValue({
      success: true,
      data: { verdict: { action: 'delete', reason: 'scam link' } },
    });
    mockApplyDeleteMessage.mockResolvedValue({ success: true });
    const { message, modLogSend } = makeMessage();

    await analyzeAndAct(message as never);

    expect(mockApplyDeleteMessage).toHaveBeenCalledTimes(1);
    expect(mockApplyDeleteMessage).toHaveBeenCalledWith(
      message,
      'scam link',
      expectedActor()
    );
    expect(mockLoggerWarn).not.toHaveBeenCalled();
    expect(modLogSend).not.toHaveBeenCalled();
  });

  it('logs a warning and posts a failure log when delete fails', async () => {
    mockTriggerWorkflow.mockResolvedValue({
      success: true,
      data: { verdict: { action: 'delete', reason: 'scam link' } },
    });
    mockApplyDeleteMessage.mockResolvedValue({
      success: false,
      content: 'missing permissions',
    });
    const { message, modLogSend } = makeMessage();

    await analyzeAndAct(message as never);

    expect(mockLoggerWarn).toHaveBeenCalledWith('AI moderation delete failed', {
      messageId: 'msg-1',
      detail: 'missing permissions',
    });
    expect(modLogSend).toHaveBeenCalledTimes(1);
  });

  it('tells the moderators when the mute that follows from a warning fails', async () => {
    mockTriggerWorkflow.mockResolvedValue({
      success: true,
      data: { verdict: { action: 'warn', reason: 'spam' } },
    });
    mockApplyWarn.mockResolvedValue({
      success: true,
      failedStep: { name: 'Automatic mute', problem: 'I may not' },
    });
    const { message, modLogSend } = makeMessage();

    await analyzeAndAct(message as never);

    expect(modLogSend).toHaveBeenCalledTimes(1);
    const embed = modLogSend.mock.calls[0][0].embeds[0].data;
    expect(embed.title).toBe(t('aiModeration.failedTitle', { action: 'Automatic mute' }));
    expect(embed.fields).toContainEqual({
      name: t('moderation.fields.problem'),
      value: 'I may not',
    });
    // The warning itself went through.
    expect(embed.footer.text).toBe(t('aiModeration.stepFailedFooter'));
  });

  it('leaves a longer timeout alone when a verdict comes after the moderator', async () => {
    mockTriggerWorkflow.mockResolvedValue({
      success: true,
      data: { verdict: { action: 'timeout', duration: '10m', reason: 'flood' } },
    });
    const { message, member, modLogSend } = makeMessage();
    Object.assign(member, {
      communicationDisabledUntilTimestamp: Date.now() + 7 * 24 * 60 * 60 * 1000,
    });

    await analyzeAndAct(message as never);

    expect(mockApplyTimeout).not.toHaveBeenCalled();
    expect(modLogSend).not.toHaveBeenCalled();
  });

  it('applies a timeout longer than the one that is running', async () => {
    mockTriggerWorkflow.mockResolvedValue({
      success: true,
      data: { verdict: { action: 'timeout', duration: '10m', reason: 'flood' } },
    });
    mockApplyTimeout.mockResolvedValue({ success: true });
    const { message, member } = makeMessage();
    Object.assign(member, { communicationDisabledUntilTimestamp: Date.now() + 60 * 1000 });

    await analyzeAndAct(message as never);

    expect(mockApplyTimeout).toHaveBeenCalledTimes(1);
  });
});
