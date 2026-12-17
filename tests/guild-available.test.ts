import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Events, GatewayRateLimitError } from 'discord.js';

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import event, { loadMembers } from '../src/events/guildAvailable.js';
import logger from '../src/utils/logger.js';
import configManager from '../src/config/config.js';

/** Discord's answer to a second request for the whole list within 30 seconds. */
const rateLimited = (seconds: number) =>
  new GatewayRateLimitError(
    { opcode: 8, retry_after: seconds, meta: { guild_id: 'g1', nonce: 'n1' } } as never,
    {}
  );

/** The members Discord sends back, as discord.js collects them. */
const list = (count: number) => new Map(Array.from({ length: count }, (_, i) => [String(i), {}]));

function server(fetch: ReturnType<typeof vi.fn>, id = 'g1') {
  return { id, members: { fetch } } as never;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  configManager.config.discord.serverId = 'g1';
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the server becomes available', () => {
  it('runs every time, not only at the start', () => {
    // discord.js replaces the member cache after each new gateway session.
    expect(event.name).toBe(Events.GuildAvailable);
    expect(event.once).toBeFalsy();
  });

  it('loads the whole member list into the cache and says how many', async () => {
    const fetch = vi.fn().mockResolvedValue(list(3));
    await event.execute(server(fetch));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith();
    expect(logger.info).toHaveBeenCalledWith('Member list loaded', { members: 3 });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('leaves another server alone', async () => {
    const fetch = vi.fn().mockResolvedValue(list(1));
    await event.execute(server(fetch, 'g2'));
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('a rate limit', () => {
  it('waits as long as Discord says, then loads the list', async () => {
    const fetch = vi.fn().mockRejectedValueOnce(rateLimited(12.3)).mockResolvedValueOnce(list(5));
    const done = loadMembers(server(fetch));
    await vi.advanceTimersByTimeAsync(12_300);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    await done;
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(logger.info).toHaveBeenCalledWith('Member list loaded', { members: 5 });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('a second one in a row is logged, not thrown', async () => {
    const fetch = vi.fn().mockRejectedValue(rateLimited(1));
    const done = loadMembers(server(fetch));
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(done).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Member list not loaded'),
      { error: expect.stringContaining('rate limited') }
    );
    expect(logger.info).not.toHaveBeenCalled();
  });
});

describe('any other failure', () => {
  it('is logged once, without a retry, and never thrown', async () => {
    const fetch = vi.fn().mockRejectedValue(new Error("Members didn't arrive in time."));
    await expect(event.execute(server(fetch))).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Member list not loaded'), {
      error: "Members didn't arrive in time.",
    });
    expect(logger.info).not.toHaveBeenCalled();
  });
});
