import { ChannelType, type EmbedBuilder } from 'discord.js';
import { describe, it, expect, vi, beforeEach } from 'vitest';

// A workflow that is busy with its first message for good.
const { ask } = vi.hoisted(() => ({ ask: vi.fn() }));
vi.mock('../src/utils/n8n-client.js', () => ({
  default: class {
    triggerWorkflow = ask;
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
import logger from '../src/utils/logger.js';

const modLog = { type: ChannelType.GuildText, send: vi.fn() };
const send = (id: number) =>
  analyzeAndAct({
    id: `message-${id}`,
    author: { bot: false, id: 'user-1', username: 'alice', tag: 'alice' },
    system: false,
    content: 'buy now',
    channel: { type: ChannelType.GuildText, name: 'general' },
    channelId: 'channel-1',
    guild: { id: 'guild-1', channels: { cache: new Map([['mod-log', modLog]]) } },
    member: { roles: { cache: new Map() } },
    client: { user: { id: 'bot-1' } },
  } as never);

beforeEach(() => {
  ask.mockReturnValue(new Promise(() => {}));
  Object.assign(configManager.config.moderation, {
    aiMode: 'enforce',
    aiModerationUrl: 'http://n8n.test/webhook/moderation',
    includeChannels: ['channel-1'],
    exemptRoles: [],
    modLogChannelId: 'mod-log',
    maxConcurrent: 1,
  });
});

describe('a flood of messages', () => {
  it('waits, a thousand of them, and of the next one the moderators are told', async () => {
    modLog.send.mockRejectedValue(new Error('Missing Access'));
    for (let id = 0; id <= 1000; id++) void send(id);
    await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    expect(logger.error).not.toHaveBeenCalled();

    await send(1001);

    expect(logger.error).toHaveBeenCalledWith('AI moderation: message not analysed', {
      userId: 'user-1',
      channelId: 'channel-1',
      messageId: 'message-1001',
      error: 'the moderation queue is full',
    });
    const [{ embeds }] = modLog.send.mock.lastCall as [{ embeds: EmbedBuilder[] }];
    expect(embeds[0].data).toMatchObject({
      color: 0xe67e22,
      title: t('aiModeration.uncheckedTitle'),
      fields: [
        { name: t('aiModeration.uncheckedCount'), value: '1' },
        { name: t('moderation.fields.channel'), value: '<#channel-1>' },
        { name: t('moderation.fields.problem'), value: 'the moderation queue is full' },
      ],
      footer: { text: t('aiModeration.uncheckedFooter') },
    });
    // Nor does it matter to the bot that the channel did not take it.
    await vi.waitFor(() =>
      expect(logger.error).toHaveBeenLastCalledWith(
        'Failed to post the unchecked-messages notice to the mod-log',
        { error: 'Missing Access' }
      )
    );
  });
});
