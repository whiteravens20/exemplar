import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DiscordAPIError, RESTJSONErrorCodes } from 'discord.js';

vi.mock('../src/db/connection.js', () => ({ default: { isAvailable: () => true, query: vi.fn() } }));
vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import configManager from '../src/config/config.js';
import db from '../src/db/connection.js';
import aiModMuteRepo from '../src/db/repositories/ai-mod-mute-repository.js';
import moderationLogRepo from '../src/db/repositories/moderation-log-repository.js';
import warningRepo from '../src/db/repositories/warning-repository.js';
import muteReconciliation from '../src/jobs/mute-reconciliation.js';

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  configManager.config.discord.serverId = 'guild-1';
  configManager.config.moderation.warnMuteThreshold = 3;
});

afterEach(() => {
  muteReconciliation.stop();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function makeMember(timeoutEnd: Date) {
  return {
    id: 'user-1',
    user: { id: 'user-1', tag: 'alice' },
    moderatable: true,
    communicationDisabledUntil: timeoutEnd,
    communicationDisabledUntilTimestamp: timeoutEnd.getTime(),
    timeout: vi.fn().mockResolvedValue(undefined),
    guild: { id: 'guild-1', name: 'Server', channels: { cache: new Map() } },
  };
}

/** One run of the job, as at the start of the bot. */
async function runJob(fetch: () => Promise<unknown>): Promise<void> {
  muteReconciliation.start({
    user: { id: 'bot-1' },
    guilds: { cache: new Map([['guild-1', { members: { fetch } }]]) },
  } as never);
  await new Promise((resolve) => setImmediate(resolve));
}

describe('a recorded mute whose warnings have faded', () => {
  beforeEach(() => {
    vi.spyOn(moderationLogRepo, 'record').mockResolvedValue(true);
    // Two of the three warnings are left, one fewer than it takes for a mute.
    vi.spyOn(warningRepo, 'getActiveWarnings').mockResolvedValue(2);
  });

  function record(end: Date) {
    vi.spyOn(aiModMuteRepo, 'findAll').mockResolvedValue([
      { user_discord_id: 'user-1', applied_at: new Date(), expires_at: end },
    ]);
    return vi.spyOn(aiModMuteRepo, 'delete').mockResolvedValue(undefined);
  }

  it('is lifted', async () => {
    const end = new Date(Date.now() + 10 * DAY);
    const forgotten = record(end);
    // Discord's end is a little later: it counts from when the request was made.
    const member = makeMember(new Date(end.getTime() + 900));

    await runJob(async () => member);

    expect(member.timeout).toHaveBeenCalledWith(null, expect.any(String));
    expect(forgotten).toHaveBeenCalledWith('user-1');
  });

  it("leaves a moderator's mute on top of it alone when it is over", async () => {
    const forgotten = record(new Date(Date.now() - MINUTE));
    // /mute user:alice duration:14d, given while the automatic one was running.
    const member = makeMember(new Date(Date.now() + 14 * DAY));

    await runJob(async () => member);

    expect(member.timeout).not.toHaveBeenCalled();
    expect(forgotten).toHaveBeenCalledWith('user-1');
  });

  it("leaves a moderator's longer mute alone while it would still be running", async () => {
    const forgotten = record(new Date(Date.now() + 2 * DAY));
    const member = makeMember(new Date(Date.now() + 14 * DAY));

    await runJob(async () => member);

    expect(member.timeout).not.toHaveBeenCalled();
    expect(forgotten).toHaveBeenCalledWith('user-1');
  });

  it('is kept on record when Discord does not say whether the member is there', async () => {
    const forgotten = record(new Date(Date.now() + 10 * DAY));

    await runJob(async () => {
      throw new Error('Service Unavailable');
    });

    expect(forgotten).not.toHaveBeenCalled();
  });

  it('is forgotten when the member has left', async () => {
    const forgotten = record(new Date(Date.now() + 10 * DAY));

    await runJob(async () => {
      throw new DiscordAPIError(
        { code: RESTJSONErrorCodes.UnknownMember, message: 'Unknown Member' },
        RESTJSONErrorCodes.UnknownMember,
        404,
        'GET',
        '/guilds/guild-1/members/user-1',
        {}
      );
    });

    expect(forgotten).toHaveBeenCalledWith('user-1');
  });

  it('is kept on record when it could not be lifted', async () => {
    const end = new Date(Date.now() + 10 * DAY);
    const forgotten = record(end);
    const member = makeMember(end);
    member.timeout.mockRejectedValue(new Error('Service Unavailable'));

    await runJob(async () => member);

    expect(member.timeout).toHaveBeenCalledTimes(1);
    expect(forgotten).not.toHaveBeenCalled();
  });
});

describe('warnings that cannot be counted', () => {
  it('leave the mute in place', async () => {
    const expires = new Date(Date.now() + 20 * DAY);
    vi.mocked(db.query).mockImplementation((async (sql: string) => {
      if (sql.includes('FROM warnings')) throw new Error('Connection terminated unexpectedly');
      if (!sql.startsWith('SELECT user_discord_id')) return { rows: [], rowCount: 1 };
      return {
        rows: [{ user_discord_id: 'user-1', applied_at: new Date(), expires_at: expires }],
      };
    }) as never);
    const member = makeMember(expires);

    await runJob(async () => member);

    expect(db.query).toHaveBeenCalledWith(expect.stringContaining('FROM warnings'), ['user-1']);
    expect(member.timeout).not.toHaveBeenCalled();
  });
});
