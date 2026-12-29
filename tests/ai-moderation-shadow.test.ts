import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { ChannelType, type EmbedBuilder } from 'discord.js';
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';

vi.mock('../src/db/connection.js', () => ({
  default: { isAvailable: () => true, query: vi.fn() },
}));
vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import configManager from '../src/config/config.js';
import staffLog from '../src/db/repositories/moderation-log-repository.js';
import warnings from '../src/db/repositories/warning-repository.js';
import { analyzeAndAct, isEnabled } from '../src/utils/ai-moderation.js';
import { t } from '../src/utils/i18n.js';
import logger from '../src/utils/logger.js';

const NOW = new Date('2026-06-01T12:00:00Z');
const { moderation } = configManager.config;

/** The workflow: what it was asked, and what it answers. */
let asked: { headers: http.IncomingHttpHeaders; body: Record<string, unknown> }[];
let answer: unknown;
const n8n = http.createServer(async (req, res) => {
  let text = '';
  for await (const chunk of req) text += chunk;
  asked.push({ headers: req.headers, body: JSON.parse(text) });
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
});

beforeAll(async () => {
  await new Promise<void>((resolve) => n8n.listen(0, '127.0.0.1', resolve));
  // The client is made once, with the settings of the first message.
  configManager.config.n8n.apiKey = 'the key';
  const { port } = n8n.address() as AddressInfo;
  moderation.aiModerationUrl = `http://127.0.0.1:${port}/webhook/moderation`;
});
afterAll(() => {
  n8n.closeAllConnections();
  n8n.close();
});

function setUp() {
  const modLog = { type: ChannelType.GuildText, send: vi.fn() };
  const channels = new Map<string, unknown>([['mod-log', modLog]]);
  const guild = { id: 'guild-1', name: 'Server', channels: { cache: channels }, members: {} };
  const message = {
    id: 'message-1',
    author: { bot: false, id: 'user-1', username: 'alice', tag: 'alice#1', createDM: vi.fn() },
    system: false,
    content: 'buy now',
    channel: { type: ChannelType.GuildText, name: 'general' },
    channelId: 'channel-1',
    guild,
    member: { roles: { cache: new Map() } },
    client: { user: { id: 'bot-1' } },
    delete: vi.fn(),
  };
  return { modLog, channels, message };
}

let server: ReturnType<typeof setUp>;
const look = (verdict: unknown) => {
  answer = { verdict };
  return analyzeAndAct(server.message as never);
};
const posted = () =>
  (server.modLog.send.mock.lastCall as [{ embeds: EmbedBuilder[] }])[0].embeds[0].data;
const field = (name: string, value: string) => ({
  name: t(`moderation.fields.${name}` as never),
  value,
});
const inline = (name: string, value: string) => ({ ...field(name, value), inline: true });

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  asked = [];
  server = setUp();
  configManager.config.discord.serverId = 'guild-1';
  Object.assign(moderation, {
    aiMode: 'shadow',
    includeChannels: ['channel-1'],
    exemptRoles: [],
    modLogChannelId: 'mod-log',
    maxConcurrent: 2,
    rulesText: 'No spam.',
  });
  vi.spyOn(staffLog, 'record').mockResolvedValue(true);
  vi.spyOn(warnings, 'getRecentWarningSummaries').mockResolvedValue([]);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('what the workflow is asked', () => {
  it('is whether the message is fine, with all it needs to tell', async () => {
    vi.mocked(warnings.getRecentWarningSummaries).mockResolvedValue([
      { reason: 'insult', issued_at: new Date('2026-05-22T09:33:00Z') },
    ]);

    await look({ action: 'allow' });

    expect(asked).toHaveLength(1);
    expect(asked[0].headers['x-api-key']).toBe('the key');
    // As docs/AI_MODERATION.md describes the request.
    expect(asked[0].body).toEqual({
      platform: 'discord',
      mode: 'moderate',
      userId: 'user-1',
      userName: 'alice',
      message: 'buy now',
      channelId: 'channel-1',
      channelName: 'general',
      serverId: 'guild-1',
      timestamp: NOW.toISOString(),
      recentWarnings: [{ reason: 'insult', issuedAt: '2026-05-22T09:33:00.000Z' }],
      serverRules: 'No spam.',
      language: 'en',
    });
    expect(warnings.getRecentWarningSummaries).toHaveBeenCalledExactlyOnceWith('user-1', 5);
  });

  it.each([
    ['no', 0],
    [' no ', 0],
    ['no!', 1],
  ])('is something about a message of three characters or more: "%s"', async (content, times) => {
    server.message.content = content;

    await look({ action: 'allow' });

    expect(asked).toHaveLength(times);
  });

  it('is nothing about a message that is not to be looked at', async () => {
    server.message.channelId = 'channel-2';

    await look({ action: 'warn' });

    expect(asked).toEqual([]);
    expect(staffLog.record).not.toHaveBeenCalled();
  });
});

describe('a verdict in shadow mode', () => {
  it('is shown to the moderators, with the message it is about', async () => {
    await look({ action: 'warn', reason: 'spam' });

    expect(server.modLog.send).toHaveBeenCalledTimes(1);
    expect(posted()).toEqual({
      color: 0xf1c40f,
      title: t('aiModeration.shadowTitle', { action: 'warn' }),
      fields: [
        inline('user', 'alice#1 (user-1)'),
        inline('channel', '<#channel-1>'),
        field('reason', 'spam'),
        field('content', '```\nbuy now\n```'),
      ],
      footer: { text: t('aiModeration.shadowFooter') },
      timestamp: NOW.toISOString(),
    });
  });

  it.each(['warn', 'timeout', 'delete'])('to %s does nothing to the member', async (action) => {
    await look({ action, reason: 'spam', duration: '10m' });

    // Neither a DM nor a deletion; the member is not even looked up.
    expect(server.modLog.send).toHaveBeenCalledTimes(1);
    expect(server.message.author.createDM).not.toHaveBeenCalled();
    expect(server.message.delete).not.toHaveBeenCalled();
    expect(staffLog.record).toHaveBeenCalledTimes(1);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('says how long a timeout would be, and of another action does not', async () => {
    await look({ action: 'timeout', reason: 'spam', duration: '10m' });
    expect(posted().fields).toContainEqual(inline('duration', '10m'));

    await look({ action: 'warn', reason: 'spam', duration: '10m' });
    expect(posted().fields?.map(({ name }) => name)).not.toContain(t('moderation.fields.duration'));
  });

  it('without a reason says so', async () => {
    await look({ action: 'warn' });

    expect(posted().fields).toContainEqual(field('reason', t('aiModeration.noReason')));
  });

  it.each([
    ['x'.repeat(200), 'x'.repeat(200)],
    ['x'.repeat(201), `${'x'.repeat(200)}…`],
    // A fence in the message would end the one around it.
    ['```\n@everyone\n```', '` ` `\n@everyone\n` ` `'],
  ])('shows the message %j so that nothing of it takes effect', async (content, shown) => {
    server.message.content = content;

    await look({ action: 'warn', reason: 'spam' });

    expect(posted().fields?.at(-1)).toEqual(field('content', `\`\`\`\n${shown}\n\`\`\``));
  });

  it.each([
    ['is not set', () => (moderation.modLogChannelId = undefined), 'MOD_LOG_CHANNEL_ID is unset'],
    ['is not there', () => server.channels.clear(), 'mod-log channel not found'],
    [
      'is of another kind',
      () => Object.assign(server.modLog, { type: ChannelType.GuildForum }),
      'mod-log channel not found or not a text channel',
    ],
  ])('says in the bot’s log that the mod-log channel %s', async (_title, change, text) => {
    change();

    await look({ action: 'warn', reason: 'spam' });

    expect(server.modLog.send).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining(text),
      expect.any(Object)
    );
  });

  it('that the channel does not take is no reason to try again', async () => {
    server.modLog.send.mockRejectedValue(new Error('Missing Access'));

    await look({ action: 'warn', reason: 'spam' });

    expect(asked).toHaveLength(1);
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      'Failed to post shadow-mode mod-log entry',
      { error: 'Missing Access', userId: 'user-1' }
    );
  });
});

describe('what the dashboard gets to see of the AI', () => {
  it('is its verdict with the reason and the rule behind it', async () => {
    await look({ action: 'timeout', reason: 'spam', duration: '10m', rule: 'Rule 1' });

    expect(staffLog.record).toHaveBeenCalledExactlyOnceWith({
      guildId: 'guild-1',
      eventType: 'ai_flag',
      severity: 'high',
      actorType: 'ai',
      actorId: 'bot-1',
      actorLabel: t('moderation.aiModerator'),
      targetUserId: 'user-1',
      targetUsername: 'alice#1',
      channelId: 'channel-1',
      action: 'timeout',
      reason: 'spam',
      aiReasoning: 'spam',
      aiRule: 'Rule 1',
      metadata: { mode: 'shadow', duration: '10m' },
    });
  });

  it.each([
    ['timeout', 'high'],
    ['warn', 'medium'],
    ['delete', 'low'],
  ])('has a %s as %s, and says what the verdict did not', async (action, severity) => {
    await look({ action, ...(action === 'timeout' ? { duration: '10m' } : {}) });

    expect(staffLog.record).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ severity, reason: null, aiReasoning: null, aiRule: null })
    );
  });

  it('is nothing of a message that is fine, which only the log of the bot has', async () => {
    await look({ action: 'allow', reason: 'a greeting' });

    expect(staffLog.record).not.toHaveBeenCalled();
    expect(server.modLog.send).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenLastCalledWith('AI moderation verdict', {
      action: 'allow',
      reason: 'a greeting',
      mode: 'shadow',
      userId: 'user-1',
      channelId: 'channel-1',
      waitedMs: 0,
    });
  });

  it.each([{ action: 'ban' }, { action: 'timeout' }, null, 'x'.repeat(1000)])(
    'is nothing of a verdict that is none: %j',
    async (verdict) => {
      await look(verdict);

      expect(staffLog.record).not.toHaveBeenCalled();
      expect(server.modLog.send).not.toHaveBeenCalled();
      expect(asked).toHaveLength(1);
      expect(logger.error).toHaveBeenCalledExactlyOnceWith(
        'AI moderation: malformed verdict from n8n',
        { userId: 'user-1', data: JSON.stringify({ verdict }).slice(0, 300) }
      );
    }
  );
});

describe('an action that failed', () => {
  // The bot may not delete messages here.
  const refuse = () => server.message.delete.mockRejectedValue(new Error('Missing Permissions'));
  const problem = t('moderation.delete.failed', { error: 'Missing Permissions' });

  beforeEach(() => {
    moderation.aiMode = 'enforce';
    refuse();
  });

  it('is told to the moderators, who would think that the message is gone', async () => {
    await look({ action: 'delete', reason: 'spam' });

    expect(posted()).toEqual({
      color: 0xe67e22,
      title: t('aiModeration.failedTitle', { action: 'delete' }),
      fields: [
        inline('user', 'alice#1 (user-1)'),
        inline('channel', '<#channel-1>'),
        field('reason', 'spam'),
        field('problem', problem),
        field('content', '```\nbuy now\n```'),
      ],
      footer: { text: t('aiModeration.failedFooter') },
      timestamp: NOW.toISOString(),
    });
  });

  it('without a reason says so', async () => {
    await look({ action: 'delete' });

    expect(posted().fields).toContainEqual(field('reason', t('aiModeration.noReason')));
  });

  it.each([
    ['is not set', () => (moderation.modLogChannelId = undefined)],
    ['is not there', () => server.channels.clear()],
    ['is of another kind', () => Object.assign(server.modLog, { type: ChannelType.GuildForum })],
  ])('is only in the bot’s log when the mod-log channel %s', async (_title, change) => {
    change();

    await look({ action: 'delete', reason: 'spam' });

    expect(server.modLog.send).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith('AI moderation delete failed', {
      messageId: 'message-1',
      detail: problem,
    });
  });

  it('is only in the bot’s log when the mod-log channel takes no message', async () => {
    server.modLog.send.mockRejectedValue(new Error('Missing Access'));

    await look({ action: 'delete', reason: 'spam' });

    expect(logger.error).toHaveBeenLastCalledWith(
      'Failed to post the AI moderation failure to the mod-log',
      { error: 'Missing Access', userId: 'user-1' }
    );
  });
});

it('is switched on without a workflow only in the settings, which it says once', () => {
  const url = moderation.aiModerationUrl;
  moderation.aiModerationUrl = '';
  try {
    expect([isEnabled(), isEnabled()]).toEqual([false, false]);
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      'AI_MODERATION_MODE is "shadow" but N8N_MODERATION_WORKFLOW_URL is unset — AI moderation stays disabled.'
    );
  } finally {
    moderation.aiModerationUrl = url;
  }
});
