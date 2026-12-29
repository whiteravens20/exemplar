import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { ChannelType, Collection } from 'discord.js';

const mocks = vi.hoisted(() => {
  // The handler sets its timers when it is loaded, so they have to be ours by then.
  vi.useFakeTimers({ now: new Date('2026-12-29T12:00:00Z') });
  return { sendMessage: vi.fn(), checkLimit: vi.fn(), cleanup: vi.fn() };
});

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../src/utils/n8n-client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/utils/n8n-client.js')>()),
  default: class {
    sendMessage = mocks.sendMessage;
  },
}));
vi.mock('../src/utils/rate-limiter.js', () => ({
  assistantLimiter: { checkLimit: mocks.checkLimit, cleanup: mocks.cleanup },
}));
vi.mock('../src/utils/ai-moderation.js', () => ({ isEnabled: vi.fn(), analyzeAndAct: vi.fn() }));
vi.mock('../src/db/repositories/conversation-repository.js', () => ({
  default: { getRecentMessages: vi.fn(), saveMessage: vi.fn() },
}));
vi.mock('../src/db/repositories/analytics-repository.js', () => ({ default: { logMessage: vi.fn() } }));

import configManager from '../src/config/config.js';
import analyticsRepo from '../src/db/repositories/analytics-repository.js';
import conversationRepo from '../src/db/repositories/conversation-repository.js';
import messageCreate from '../src/events/messageCreate.js';
import * as aiModeration from '../src/utils/ai-moderation.js';
import { t } from '../src/utils/i18n.js';
import logger from '../src/utils/logger.js';
import { splitMessage } from '../src/utils/message-splitter.js';

const SECOND = 1000;
const { config } = configManager;

/** The roles of the author on the configured server; null when they are not on it. */
let roles: string[] | null;
let next = 0;

function message(content: string, more: Record<string, unknown> = {}) {
  const guild = {
    members: {
      me: { roles: { botRole: { id: 'role-bot' } } },
      fetch: async () => {
        if (!roles) throw new Error('Unknown Member');
        return { roles: { cache: new Collection(roles.map((id) => [id, { id }])) } };
      },
    },
  };
  return {
    id: `message-${(next += 1)}`,
    partial: false,
    content,
    author: { id: 'user-1', username: 'ann', bot: false },
    channel: { type: ChannelType.DM, sendTyping: vi.fn().mockResolvedValue(undefined) },
    guild: null as object | null,
    client: {
      user: { id: 'bot-1' } as object | null,
      guilds: { cache: new Map([['server-1', guild]]) },
      commands: new Map([['help', {}]]),
    },
    reply: vi.fn().mockResolvedValue(undefined),
    fetch: vi.fn().mockResolvedValue(undefined),
    ...more,
  };
}

/** The same in a channel of the server. */
const inChannel = (content: string) => {
  const one = message(content, { channel: { type: ChannelType.GuildText } });
  one.guild = one.client.guilds.cache.get('server-1') ?? null;
  return one;
};

/** What was answered to a message, one text after the other. */
async function answers(one: ReturnType<typeof message>): Promise<string[]> {
  await messageCreate.execute(one);
  return one.reply.mock.calls.map(([answer]) => answer.content);
}

beforeEach(() => {
  vi.resetAllMocks();
  roles = [];
  config.discord.serverId = 'server-1';
  config.moderation.allowedRoles = [];
  config.bot.mentionResponse = 'Send me a DM to chat!';
  config.bot.restrictedResponse = 'Members only.';
  mocks.checkLimit.mockResolvedValue({ allowed: true, remaining: 4 });
  mocks.sendMessage.mockResolvedValue({ success: true, data: { response: 'Hi Ann.' } });
  vi.mocked(conversationRepo.getRecentMessages).mockResolvedValue([]);
  vi.mocked(conversationRepo.saveMessage).mockResolvedValue(true);
  vi.mocked(analyticsRepo.logMessage).mockResolvedValue(true);
});

afterAll(() => {
  vi.useRealTimers();
});

describe('which messages are handled', () => {
  it('each once, however often Discord sends it', async () => {
    const one = message('hello');

    expect(await answers(one)).toEqual(['Hi Ann.']);
    expect(await answers(one)).toEqual(['Hi Ann.']);
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('which is remembered for a minute, and not for ever', async () => {
    const one = message('hello');
    await messageCreate.execute(one);

    await vi.advanceTimersByTimeAsync(60 * SECOND);
    await messageCreate.execute(one);
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60 * SECOND);
    await messageCreate.execute(one);
    expect(mocks.sendMessage).toHaveBeenCalledTimes(2);
  });

  it('and of ten thousand at the most, the oldest is forgotten first', async () => {
    await vi.advanceTimersByTimeAsync(120 * SECOND);
    const [first, second] = [message('first'), message('second')];
    await messageCreate.execute(first);
    await messageCreate.execute(second);
    const bot = { id: 'bot-2', username: 'other', bot: true };
    for (let more = 0; more < 9_999; more += 1) await messageCreate.execute(message('', { author: bot }));
    mocks.sendMessage.mockClear();

    await messageCreate.execute(second);
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    await messageCreate.execute(first);
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('none of a bot', async () => {
    const one = message('hello', { author: { id: 'bot-2', username: 'other', bot: true } });

    expect(await answers(one)).toEqual([]);
    expect(mocks.checkLimit).not.toHaveBeenCalled();
  });

  it('those Discord sends in part, once the rest of them is fetched', async () => {
    const whole = message('hello', { partial: true });
    expect(await answers(whole)).toEqual(['Hi Ann.']);
    expect(whole.fetch).toHaveBeenCalledTimes(1);

    const lost = message('hello', { partial: true });
    lost.fetch.mockRejectedValue(new Error('Unknown Message'));
    expect(await answers(lost)).toEqual([]);
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('none while the bot does not know who it is itself', async () => {
    const one = message('hello');
    one.client.user = null;

    expect(await answers(one)).toEqual([]);
  });
});

describe('a message in a channel', () => {
  it('goes to the AI moderation where that is on, one that calls the bot too', async () => {
    vi.mocked(aiModeration.isEnabled).mockReturnValue(true);
    const [plain, calling] = [inChannel('hello all'), inChannel('<@bot-1> hello')];

    expect(await answers(plain)).toEqual([]);
    expect(await answers(calling)).toEqual(['Send me a DM to chat!']);
    expect(vi.mocked(aiModeration.analyzeAndAct).mock.calls).toEqual([[plain], [calling]]);
  });

  it('does not go there where that is off, and neither does a DM', async () => {
    await messageCreate.execute(inChannel('hello all'));
    vi.mocked(aiModeration.isEnabled).mockReturnValue(true);
    await messageCreate.execute(message('hello'));

    expect(aiModeration.analyzeAndAct).not.toHaveBeenCalled();
  });

  it.each([
    ['the bot', 'hey <@bot-1>'],
    ['the bot by its nickname', '<@!bot-1> hey'],
    ['the role of the bot, picked by mistake', 'hey <@&role-bot>!'],
  ])('that calls %s is told where to chat, and never reaches the assistant', async (_whom, content) => {
    expect(await answers(inChannel(content))).toEqual(['Send me a DM to chat!']);
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it('that calls somebody else is left alone', async () => {
    expect(await answers(inChannel('hey <@user-2> and <@&role-mods>'))).toEqual([]);

    // Without a role of its own there is none that could be called by mistake.
    const one = inChannel('hey <@&null> <@&undefined>');
    (one.guild as { members: { me: { roles: object } } }).members.me.roles = { botRole: null };
    expect(await answers(one)).toEqual([]);
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it('that cannot be answered ends nothing', async () => {
    const one = inChannel('<@bot-1>');
    one.reply.mockRejectedValue(new Error('Missing Permissions'));

    await expect(messageCreate.execute(one)).resolves.toBeUndefined();
  });
});

describe('who may use the assistant, where that takes a role', () => {
  beforeEach(() => {
    config.moderation.allowedRoles = ['role-ai', 'role-staff'];
  });

  it('is a member who has one of them', async () => {
    roles = ['role-1', 'role-ai'];

    expect(await answers(message('hello'))).toEqual(['Hi Ann.']);
  });

  it.each<[string, () => void]>([
    ['a member who has none of them', () => (roles = ['role-1'])],
    ['who is not on the server', () => (roles = null)],
    ['who is of a server the bot does not see', () => (config.discord.serverId = 'server-2')],
    ['if no server is configured', () => (config.discord.serverId = '')],
  ])('is nobody %s', async (_who, happen) => {
    roles = ['role-ai'];
    happen();

    expect(await answers(message('hello'))).toEqual(['Members only.']);
    expect(mocks.checkLimit).not.toHaveBeenCalled();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });
});

describe('a DM that is not worth a request', () => {
  it.each<[string, string, string]>([
    ['is longer than 4000 characters', 'x'.repeat(4001), t('assistant.tooLong', { count: 4000 })],
    ['has no text, as a picture alone', ' \n ', t('assistant.empty')],
    ['is a command typed as a text', '/help', t('assistant.useCommandMenu', { command: 'help' })],
    ['is one with something behind it', ' /HELP me', t('assistant.useCommandMenu', { command: 'help' })],
  ])('because it %s is answered at once', async (_why, content, told) => {
    expect(await answers(message(content))).toEqual([told]);
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it.each(['x'.repeat(4000), '/usr/bin/env node', '// a comment', 'and /help?'])(
    'is not "%.20s"',
    async (content) => {
      expect(await answers(message(content))).toEqual(['Hi Ann.']);
    }
  );

  it('is one too many of a minute, with how long to wait', async () => {
    mocks.checkLimit.mockResolvedValue({ allowed: false, remaining: 0, retryAfter: 42 });
    expect(await answers(message('hello'))).toEqual([t('assistant.rateLimited', { count: 42 })]);
    expect(mocks.checkLimit).toHaveBeenCalledWith('user-1');

    mocks.checkLimit.mockResolvedValue({ allowed: false, remaining: 0 });
    expect(await answers(message('hello'))).toEqual([t('assistant.rateLimited', { count: 0 })]);
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });
});

describe('an answer of the assistant', () => {
  it('is asked for with what was said before, and kept', async () => {
    const before = [{ user_message: 'hi', ai_response: 'hello', timestamp: new Date() }];
    vi.mocked(conversationRepo.getRecentMessages).mockResolvedValue(before);
    mocks.sendMessage.mockImplementation(async () => {
      await vi.advanceTimersByTimeAsync(1200);
      return { success: true, data: { response: 'x'.repeat(400) } };
    });

    expect(await answers(message('  what now?\n'))).toEqual(['x'.repeat(400)]);

    expect(conversationRepo.getRecentMessages).toHaveBeenCalledWith('user-1', 20);
    expect(mocks.sendMessage).toHaveBeenCalledWith('user-1', 'ann', 'what now?', 'server-1', 'chat', before);
    expect(conversationRepo.saveMessage).toHaveBeenCalledWith('user-1', 'ann', 'what now?', 'x'.repeat(400));
    // About four characters to a token, of the question and the answer.
    expect(analyticsRepo.logMessage).toHaveBeenCalledWith('user-1', 'ann', 'dm', 'chat', 1200, 103);
  });

  it('comes in as many messages as Discord makes of it', async () => {
    const long = Array.from({ length: 60 }, (_, line) => `${line} ${'word '.repeat(12)}`).join('\n\n');
    mocks.sendMessage.mockResolvedValue({ success: true, data: { response: long } });

    const told = await answers(message('hello'));

    expect(told.length).toBeGreaterThan(1);
    expect(told).toEqual(splitMessage(long));
  });

  it('is given although it cannot be kept', async () => {
    vi.mocked(conversationRepo.saveMessage).mockRejectedValue(new Error('no'));
    vi.mocked(analyticsRepo.logMessage).mockRejectedValue(new Error('no'));

    expect(await answers(message('hello'))).toEqual(['Hi Ann.']);
  });

  it('shows that the bot is typing until it is there, and no longer', async () => {
    mocks.sendMessage.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve({ success: true, data: { response: 'Hi Ann.' } }), 12 * SECOND)
        )
    );
    const one = message('hello');
    const { sendTyping } = one.channel as { sendTyping: ReturnType<typeof vi.fn> };

    const done = messageCreate.execute(one);
    await vi.advanceTimersByTimeAsync(4 * SECOND);
    expect(sendTyping).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(8 * SECOND);
    await done;
    expect(sendTyping).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(30 * SECOND);
    expect(sendTyping).toHaveBeenCalledTimes(3);
    expect(one.reply).toHaveBeenCalledTimes(1);
  });

  it('comes although Discord does not take the typing any more', async () => {
    mocks.sendMessage.mockImplementation(async () => {
      await vi.advanceTimersByTimeAsync(20 * SECOND);
      return { success: true, data: { response: 'Hi Ann.' } };
    });
    const one = message('hello');
    const { sendTyping } = one.channel as { sendTyping: ReturnType<typeof vi.fn> };
    sendTyping.mockResolvedValueOnce(undefined).mockRejectedValue(new Error('rate limited'));

    expect(await answers(one)).toEqual(['Hi Ann.']);
    expect(sendTyping).toHaveBeenCalledTimes(2);
  });

  it('comes in a channel that knows no typing', async () => {
    expect(await answers(message('hello', { channel: { type: ChannelType.DM } }))).toEqual(['Hi Ann.']);
  });
});

describe('an answer that does not come', () => {
  it.each<[string, object, string]>([
    ['n8n took too long', { error: 'timeout of 120000ms exceeded' }, 'timeout'],
    ['the proxy in front of n8n did', { error: 'Gateway timeout: 504', status: 504 }, 'timeout'],
    ['n8n cannot be reached', { error: 'connect ECONNREFUSED' }, 'unavailable'],
    ['there is no such workflow', { error: 'x', status: 404 }, 'notFound'],
    ['the key is missing', { error: 'x', status: 401 }, 'auth'],
    ['the key is wrong', { error: 'x', status: 403 }, 'auth'],
    ['n8n is broken', { error: 'x', status: 500 }, 'unavailable'],
    ['the workflow turns it down', { status: 422 }, 'processing'],
    ['the workflow answers something else', { success: true, data: { text: 'Hi' } }, 'missingResponse'],
    // axios makes an empty text of an answer without a body.
    ['the workflow answers nothing', { success: true, data: '' }, 'missingResponse'],
  ])('is explained when %s, and nothing is kept', async (_why, result, told) => {
    mocks.sendMessage.mockResolvedValue({ success: false, ...result });

    expect(await answers(message('hello'))).toEqual([t(`assistant.errors.${told}` as never)]);
    expect(conversationRepo.saveMessage).not.toHaveBeenCalled();
    expect(analyticsRepo.logMessage).not.toHaveBeenCalled();
  });

  it.each<[Error, string]>([
    [Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }), 'unavailable'],
    [new Error('timeout exceeded when trying to connect'), 'timeout'],
    [new Error('Cannot read properties of undefined'), 'generic'],
  ])('is excused when something breaks: %s', async (error, told) => {
    vi.mocked(conversationRepo.getRecentMessages).mockRejectedValue(error);

    expect(await answers(message('hello'))).toEqual([t(`assistant.errors.${told}` as never)]);
  });

  it('ends nothing when not even that can be said', async () => {
    const one = message('hello');
    one.reply.mockRejectedValue(new Error('Cannot send messages to this user'));

    await expect(messageCreate.execute(one)).resolves.toBeUndefined();
    expect(one.reply).toHaveBeenCalledTimes(2);
  });
});

describe('the limit of messages', () => {
  it('is tidied up every five minutes', async () => {
    await vi.advanceTimersByTimeAsync(60 * 60 * SECOND);

    expect(mocks.cleanup).toHaveBeenCalledTimes(12);
  });
});

describe('the log', () => {
  it.each([
    ['a reply', (text: string) => ({ response: text })],
    ['an answer without one', (text: string) => ({ text })],
  ])('has no more than 100 characters of %s', async (_what, data) => {
    mocks.sendMessage.mockResolvedValue({ success: true, data: data('x'.repeat(1000)) });

    await messageCreate.execute(message('hello'));

    const logged = JSON.stringify(
      [logger.info, logger.warn, logger.error, logger.debug].map((one) => vi.mocked(one).mock.calls)
    );
    expect(logged).toContain('x'.repeat(80));
    expect(logged).not.toContain('x'.repeat(101));
  });
});
