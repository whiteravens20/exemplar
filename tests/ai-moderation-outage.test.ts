import { ChannelType, type EmbedBuilder } from 'discord.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// A workflow that cannot be reached for hours.
vi.mock('../src/utils/n8n-client.js', () => ({
  default: class {
    triggerWorkflow = async () => ({ success: false, error: 'connect ECONNREFUSED' });
  },
}));
vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../src/db/repositories/warning-repository.js', () => ({
  default: { getRecentWarningSummaries: vi.fn().mockResolvedValue([]) },
}));

import configManager from '../src/config/config.js';
import { analyzeAndAct } from '../src/utils/ai-moderation.js';
import { t } from '../src/utils/i18n.js';

const MINUTE = 60_000;
const send = vi.fn();
const channels = new Map([['mod-log', { type: ChannelType.GuildText, send }]]);

/** A message, until the bot has given up on it: after a minute and a half. */
async function unanswered(id: number) {
  const done = analyzeAndAct({
    id: `message-${id}`,
    author: { bot: false, id: 'user-1', username: 'alice', tag: 'alice' },
    system: false,
    content: 'buy now',
    channel: { type: ChannelType.GuildText, name: 'general' },
    channelId: `channel-${id}`,
    guild: { id: 'guild-1', channels: { cache: channels } },
    member: { roles: { cache: new Map() } },
    client: { user: { id: 'bot-1' } },
  } as never);
  await vi.advanceTimersByTimeAsync(1.5 * MINUTE);
  await done;
}
/** What the moderators have been told: how many messages, and of which channels. */
const told = () =>
  send.mock.calls.map(([{ embeds }]: [{ embeds: EmbedBuilder[] }]) => {
    const [count, channel, problem] = embeds[0].data.fields ?? [];
    expect(problem).toEqual({ name: t('moderation.fields.problem'), value: 'connect ECONNREFUSED' });
    return `${count.value}: ${channel.value}`;
  });

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(configManager.config.moderation, {
    aiMode: 'enforce',
    aiModerationUrl: 'http://n8n.test/webhook/moderation',
    includeChannels: [1, 2, 3, 4, 5, 6].map((id) => `channel-${id}`),
    exemptRoles: [],
    modLogChannelId: 'mod-log',
  });
});
afterEach(() => vi.useRealTimers());

describe('an outage of the workflow', () => {
  it('is told every ten minutes for as long as it lasts', async () => {
    await unanswered(1);
    expect(told()).toEqual(['1: <#channel-1>']);

    await unanswered(2);
    await unanswered(3);
    await vi.advanceTimersByTimeAsync(7 * MINUTE - 1);
    expect(told()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(told().slice(1)).toEqual(['2: <#channel-2> <#channel-3>']);

    await unanswered(4);
    await vi.advanceTimersByTimeAsync(8.5 * MINUTE);
    expect(told().slice(2)).toEqual(['1: <#channel-4>']);

    // Nothing new, nothing to tell.
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(told()).toHaveLength(3);
    await unanswered(5);
    expect(told().slice(3)).toEqual(['1: <#channel-5>']);

    // And no channel to tell it in is no reason to fall over.
    channels.clear();
    await unanswered(6);
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(told()).toHaveLength(4);
  });
});
