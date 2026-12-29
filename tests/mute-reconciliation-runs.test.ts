import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { db } = vi.hoisted(() => ({ db: { isAvailable: vi.fn(), query: vi.fn() } }));

vi.mock('../src/db/connection.js', () => ({ default: db }));
vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import configManager from '../src/config/config.js';
import mutes from '../src/db/repositories/ai-mod-mute-repository.js';
import staffLog from '../src/db/repositories/moderation-log-repository.js';
import warnings from '../src/db/repositories/warning-repository.js';
import job from '../src/jobs/mute-reconciliation.js';
import { t } from '../src/utils/i18n.js';
import logger from '../src/utils/logger.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const fetchMember = vi.fn();
const guild = { id: 'guild-1', members: { fetch: fetchMember } };
const client = { user: { id: 'bot-1' }, guilds: { cache: new Map([['guild-1', guild]]) } } as never;

/** A member as Discord has them, muted until `end`. */
const muted = (id: string, end: number) => ({
  id,
  user: { id, tag: id },
  moderatable: true,
  communicationDisabledUntilTimestamp: end,
  timeout: vi.fn(),
  guild: { ...guild, channels: { cache: new Map() } },
});
/** A mute as it was recorded. */
const mute = (user: string, end: number) => ({
  user_discord_id: user,
  applied_at: new Date(),
  expires_at: new Date(end),
});
const summary = () =>
  (vi.mocked(logger.info).mock.calls as unknown as [string, object?][]).findLast(
    ([text]) => text === 'Mute reconciliation completed'
  )?.[1];

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  db.isAvailable.mockReturnValue(true);
  configManager.config.discord.serverId = 'guild-1';
  configManager.config.moderation.warnMuteThreshold = 3;
  vi.spyOn(mutes, 'findAll').mockResolvedValue([]);
  vi.spyOn(mutes, 'delete').mockResolvedValue(undefined);
  vi.spyOn(mutes, 'upsert').mockResolvedValue(undefined);
  vi.spyOn(staffLog, 'record').mockResolvedValue(true);
  vi.spyOn(warnings, 'getActiveWarnings').mockResolvedValue(3);
});

afterEach(() => {
  job.stop();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the job', () => {
  it('looks at the start and then every hour, until it is stopped', async () => {
    job.start(client);
    await vi.advanceTimersByTimeAsync(0);
    expect(mutes.findAll).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(HOUR - 1);
    expect(mutes.findAll).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(mutes.findAll).toHaveBeenCalledTimes(2);

    job.stop();
    await vi.advanceTimersByTimeAsync(5 * HOUR);
    expect(mutes.findAll).toHaveBeenCalledTimes(2);
    expect(logger.info).toHaveBeenCalledWith('Mute reconciliation job stopped');
  });

  it('is there once, however often it is started', async () => {
    job.start(client);
    job.start(client);
    await vi.advanceTimersByTimeAsync(HOUR);

    expect(mutes.findAll).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith('Mute reconciliation job already running');
    expect(logger.info).toHaveBeenCalledExactlyOnceWith('Starting mute reconciliation job', {
      intervalMinutes: 60,
    });
  });

  it('has nothing to say when it is stopped without having run', () => {
    job.stop();

    expect(logger.info).not.toHaveBeenCalled();
  });
});

describe('one run', () => {
  /** One look at the mutes, as at the start of the bot. */
  const run = async () => {
    job.start(client);
    await vi.advanceTimersByTimeAsync(0);
    job.stop();
  };

  it('leaves Discord alone when there is no mute to look at', async () => {
    await run();

    expect(fetchMember).not.toHaveBeenCalled();
    expect(summary()).toBeUndefined();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('leaves Discord alone about a mute that has long to go and is still due', async () => {
    vi.mocked(mutes.findAll).mockResolvedValue([mute('user-1', Date.now() + HOUR + 1)]);

    await run();

    expect(fetchMember).not.toHaveBeenCalled();
    expect(mutes.delete).not.toHaveBeenCalled();
    expect(summary()).toMatchObject({ rows: 1, skipped: 1 });
  });

  it('looks at a mute in its last hour', async () => {
    vi.mocked(mutes.findAll).mockResolvedValue([mute('user-1', Date.now() + HOUR)]);

    await run();

    expect(fetchMember).toHaveBeenCalledExactlyOnceWith('user-1');
  });

  it('goes through the others when one of them fails, and says what became of them', async () => {
    const end = Date.now() + 10 * DAY;
    const lifted = muted('user-3', end);
    vi.mocked(mutes.findAll).mockResolvedValue([
      mute('user-1', end),
      mute('user-2', end),
      mute('user-3', end),
      mute('user-4', end),
    ]);
    // Only the last one still has the warnings the mute is for.
    vi.mocked(warnings.getActiveWarnings).mockImplementation(async (id) =>
      id === 'user-4' ? 3 : 2
    );
    fetchMember.mockImplementation(async (id) => {
      if (id === 'user-1') throw new Error('Service Unavailable');
      // The second one's mute was lifted in Discord itself.
      return id === 'user-2' ? { communicationDisabledUntilTimestamp: null } : lifted;
    });

    await run();

    expect(logger.error).toHaveBeenCalledExactlyOnceWith('Mute reconciliation row failed', {
      userId: 'user-1',
      error: 'Service Unavailable',
    });
    expect(lifted.timeout).toHaveBeenCalledExactlyOnceWith(null, expect.any(String));
    expect(vi.mocked(mutes.delete).mock.calls).toEqual([['user-2'], ['user-3']]);
    expect(summary()).toEqual({
      durationMs: 0,
      rows: 4,
      unmuted: 1,
      extended: 0,
      dropped: 1,
      skipped: 1,
    });
  });

  it('extends a mute that runs out before the warnings do, as the AI moderation', async () => {
    const end = Date.now() + HOUR;
    const [extended, enough] = [muted('user-1', end), muted('user-2', end)];
    vi.mocked(mutes.findAll).mockResolvedValue([
      mute('user-1', end),
      mute('user-2', end),
      mute('user-2', end),
    ]);
    vi.spyOn(warnings, 'getOldestActiveExpiry').mockImplementation(
      async (id) => new Date(id === 'user-1' ? end + 2 * DAY : end)
    );
    fetchMember.mockImplementation(async (id) => (id === 'user-1' ? extended : enough));

    await run();

    expect(extended.timeout).toHaveBeenCalledExactlyOnceWith(2 * DAY + HOUR, expect.any(String));
    expect(staffLog.record).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        eventType: 'mute',
        actorId: 'bot-1',
        actorType: 'ai',
        actorLabel: t('moderation.autoMute.actor', { actor: t('moderation.aiModerator') }),
      })
    );
    // The others end together with their warnings.
    expect(enough.timeout).not.toHaveBeenCalled();
    expect(summary()).toMatchObject({ rows: 3, extended: 1, skipped: 2 });
  });

  it.each([
    [5 * MINUTE, 'the recorded one', 1],
    [-5 * MINUTE, 'the recorded one', 1],
    [5 * MINUTE + 1, 'another one, which a moderator gave', 0],
    [-5 * MINUTE - 1, 'another one, which a moderator gave', 0],
  ])('takes a mute that ends %d ms off for %s', async (off, _title, lifts) => {
    const end = Date.now() + 10 * DAY;
    const member = muted('user-1', end + off);
    vi.mocked(mutes.findAll).mockResolvedValue([mute('user-1', end)]);
    vi.mocked(warnings.getActiveWarnings).mockResolvedValue(0);
    fetchMember.mockResolvedValue(member);

    await run();

    expect(member.timeout).toHaveBeenCalledTimes(lifts);
    expect(mutes.delete).toHaveBeenCalledExactlyOnceWith('user-1');
    expect(summary()).toMatchObject({ unmuted: lifts, dropped: 1 - lifts });
  });

  it('says so and keeps the record when a mute could not be lifted', async () => {
    const end = Date.now() + 10 * DAY;
    vi.mocked(mutes.findAll).mockResolvedValue([mute('user-1', end)]);
    vi.mocked(warnings.getActiveWarnings).mockResolvedValue(0);
    // The member has got a role above the bot's since.
    fetchMember.mockResolvedValue({
      id: 'user-1',
      moderatable: false,
      communicationDisabledUntilTimestamp: end,
    });

    await run();

    expect(logger.warn).toHaveBeenCalledWith(
      'Mute reconciliation: a mute could not be lifted',
      { userId: 'user-1', detail: expect.any(String) }
    );
    expect(mutes.delete).not.toHaveBeenCalled();
    expect(summary()).toMatchObject({ unmuted: 0, skipped: 1 });
  });

  it('asks nothing of a database that is not there', async () => {
    db.isAvailable.mockReturnValue(false);

    await run();

    expect(mutes.findAll).not.toHaveBeenCalled();
  });

  it('keeps every record while the bot is not in the server it is set up for', async () => {
    configManager.config.discord.serverId = 'guild-2';
    vi.mocked(mutes.findAll).mockResolvedValue([mute('user-1', Date.now())]);

    await run();

    expect(logger.warn).toHaveBeenCalledWith(
      'Mute reconciliation: configured guild not found in cache'
    );
    expect(mutes.delete).not.toHaveBeenCalled();
    expect(summary()).toBeUndefined();
  });

  it('looks again after one that failed as a whole', async () => {
    vi.mocked(mutes.findAll).mockRejectedValueOnce(new Error('Connection terminated'));

    job.start(client);
    await vi.advanceTimersByTimeAsync(0);
    expect(logger.error).toHaveBeenCalledExactlyOnceWith('Mute reconciliation failed', {
      error: 'Connection terminated',
      stack: expect.any(String),
    });

    await vi.advanceTimersByTimeAsync(HOUR);
    expect(mutes.findAll).toHaveBeenCalledTimes(2);
  });

  it('does not begin while the one before it is still going on', async () => {
    let finish = (_rows: never[]) => {};
    vi.mocked(mutes.findAll).mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve))
    );
    job.start(client);
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(mutes.findAll).toHaveBeenCalledTimes(1);

    finish([]);
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(mutes.findAll).toHaveBeenCalledTimes(2);
  });
});

it('does nothing before it has been given the bot', async () => {
  vi.resetModules();
  const { default: fresh } = await import('../src/jobs/mute-reconciliation.js');

  await fresh.run();

  expect(db.isAvailable).not.toHaveBeenCalled();
});
