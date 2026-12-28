import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChannelType } from 'discord.js';

vi.mock('../src/utils/n8n-client.js', () => ({
  default: class {
    triggerWorkflow = vi.fn().mockResolvedValue({ success: false, error: 'connect ECONNREFUSED' });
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

const MINUTE = 60 * 1000;
const channels = Array.from({ length: 60 }, (_, n) => String(1100000000000000000n + BigInt(n)));

describe('an outage of the workflow that reaches sixty channels', () => {
  const send = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    vi.useFakeTimers();
    Object.assign(configManager.config.moderation, {
      aiMode: 'shadow',
      aiModerationUrl: 'http://n8n.test/webhook/moderation',
      includeChannels: channels,
      modLogChannelId: 'modlog-1',
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('tells the moderators, whatever the number of channels', async () => {
    const guild = {
      id: 'guild-1',
      channels: { cache: new Map([['modlog-1', { type: ChannelType.GuildText, send }]]) },
    };
    const done = Promise.all(
      channels.map((channelId) =>
        analyzeAndAct({
          id: `message-${channelId}`,
          author: { bot: false, id: 'user-1', username: 'alice', tag: 'alice' },
          system: false,
          content: 'hello world',
          channel: { type: ChannelType.GuildText, name: 'general' },
          channelId,
          guild,
          member: { roles: { cache: new Map() } },
          client: { user: { id: 'bot-1' } },
        } as never)
      )
    );
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    await done;
    await vi.advanceTimersByTimeAsync(10 * MINUTE);

    const counts = send.mock.calls.map(([message]) => {
      const { title, fields } = message.embeds[0].data;
      expect(title).toBe(t('aiModeration.uncheckedTitle'));
      return fields[0].value;
    });
    expect(counts).toEqual(['1', '59']);
  });
});
