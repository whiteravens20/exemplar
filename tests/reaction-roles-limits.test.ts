import { describe, it, expect } from 'vitest';
import { Cooldown, parseMessageRef } from '../src/utils/reaction-roles.js';

const CHANNEL = '222222222222222222';
const MESSAGE = '333333333333333333';

it('a link to a message in a DM names no server', () => {
  expect(parseMessageRef(`https://discord.com/channels/@me/${CHANNEL}/${MESSAGE}`)).toEqual({
    guildId: null,
    channelId: CHANNEL,
    messageId: MESSAGE,
  });
});

describe('a cooldown', () => {
  const remembered = (cooldown: Cooldown) =>
    (cooldown as unknown as { until: Map<string, number> }).until;

  it('forgets those that are over, once there are more than a thousand', () => {
    const cooldown = new Cooldown(1000);
    for (let i = 0; i < 1000; i++) cooldown.take(`early-${i}`, 0);
    cooldown.take('late', 500);
    // None of them is over yet.
    expect(remembered(cooldown).size).toBe(1001);

    expect(cooldown.take('now', 1000)).toBe(true);

    expect([...remembered(cooldown).keys()]).toEqual(['late', 'now']);
    expect(cooldown.take('late', 1499)).toBe(false);
    expect(cooldown.take('late', 1500)).toBe(true);
  });
});
