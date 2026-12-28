import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DiscordAPIError, RESTJSONErrorCodes } from 'discord.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const GUILD = 'guild';

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../src/db/connection.js', () => ({ default: { isAvailable: () => true } }));

vi.mock('../src/db/repositories/moderation-log-repository.js', () => ({
  default: { record: vi.fn(async () => true) },
}));

/** The active warnings, by the moment each of them runs out. */
let warnings: number[] = [];
const active = () => warnings.filter((expiry) => expiry > Date.now());

vi.mock('../src/db/repositories/warning-repository.js', () => ({
  default: {
    addWarning: async () => {
      warnings.push(Date.now() + 30 * DAY);
      return active().length;
    },
    getActiveWarnings: async () => active().length,
    getTotalWarnings: async () => warnings.length,
    // Of the most recent ones that make up the limit, the one that runs out first.
    getOldestActiveExpiry: async (_id: string, limit: number) => {
      const recent = active().slice(-limit);
      return recent.length === limit ? new Date(Math.min(...recent)) : null;
    },
  },
}));

/** The table of automatic mutes: whom, and until when. */
const mutes = new Map<string, Date>();

vi.mock('../src/db/repositories/ai-mod-mute-repository.js', () => ({
  default: {
    upsert: async (id: string, expiresAt: Date) => void mutes.set(id, expiresAt),
    delete: async (id: string) => void mutes.delete(id),
    findAll: async () =>
      [...mutes].map(([id, expiresAt]) => ({
        user_discord_id: id,
        applied_at: new Date(),
        expires_at: expiresAt,
      })),
  },
}));

import {
  applyTimeout,
  applyUntimeout,
  applyWarn,
  type Actor,
} from '../src/utils/moderation-actions.js';
import muteReconciliationJob from '../src/jobs/mute-reconciliation.js';
import moderationLogRepo from '../src/db/repositories/moderation-log-repository.js';
import configManager from '../src/config/config.js';
import { t } from '../src/utils/i18n.js';

const moderator: Actor = { id: 'mod', label: 'mod' };
// As `enforce` in ai-moderation.ts names itself.
const ai: Actor = { id: 'bot', label: 'AI moderation', type: 'ai' };

/** A server with one member, whose timeout is kept as Discord keeps it: a moment. */
function setup() {
  const guild: any = { id: GUILD, name: 'Test', channels: { cache: new Map() } };
  const dm = vi.fn(async () => undefined);
  const user = {
    id: 'user',
    tag: 'alice',
    username: 'alice',
    bot: false,
    createDM: async () => ({ send: dm }),
  };
  const member: any = {
    id: user.id,
    user,
    guild,
    moderatable: true,
    bannable: true,
    communicationDisabledUntilTimestamp: null,
    timeout: vi.fn(async (ms: number | null) => {
      member.communicationDisabledUntilTimestamp = ms && Date.now() + ms;
      return member;
    }),
    ban: vi.fn(async () => member),
  };
  guild.members = { fetch: vi.fn(async () => member) };
  const client: any = { user: { id: 'bot' }, guilds: { cache: new Map([[GUILD, guild]]) } };

  /** One run of the hourly job. */
  const runJob = async () => {
    muteReconciliationJob.start(client);
    await vi.advanceTimersByTimeAsync(1000);
    muteReconciliationJob.stop();
  };
  return { guild, member, dm, runJob };
}

const notAMember = () =>
  new DiscordAPIError(
    { code: RESTJSONErrorCodes.UnknownMember, message: 'Unknown Member' },
    RESTJSONErrorCodes.UnknownMember,
    404,
    'GET',
    '/guilds/guild/members/user',
    {}
  );

/** Who the event log says did what, in the order it was written. */
const recorded = () =>
  vi
    .mocked(moderationLogRepo.record)
    .mock.calls.map(([entry]) => `${entry.eventType} by ${entry.actorType}`);

let start: number;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: new Date('2026-12-01T12:00:00Z') });
  start = Date.now();
  configManager.config.discord.serverId = GUILD;
  configManager.config.moderation.warnMuteThreshold = 3;
  configManager.config.moderation.warnBanThreshold = 100;
  warnings = [];
  mutes.clear();
});

afterEach(() => {
  muteReconciliationJob.stop();
  vi.useRealTimers();
});

describe('an automatic mute', () => {
  /** Three warnings on one day: they last 30 days, and Discord mutes for 28. */
  async function threeWarnings(guild: any, member: any): Promise<void> {
    for (let i = 0; i < 3; i++) await applyWarn(guild, member.user, 'spam', moderator);
    expect(member.communicationDisabledUntilTimestamp).toBe(start + 28 * DAY);
  }

  it('is not put on again by the job once a moderator has lifted it', async () => {
    const { guild, member, runJob } = setup();
    await threeWarnings(guild, member);

    vi.setSystemTime(start + DAY);
    expect((await applyUntimeout(member, moderator)).success).toBe(true);
    expect(member.communicationDisabledUntilTimestamp).toBeNull();
    expect(mutes.size).toBe(0);

    // Four weeks on, with the warnings still two days from running out.
    vi.setSystemTime(start + 28 * DAY - HOUR / 2);
    await runJob();

    expect(member.communicationDisabledUntilTimestamp).toBeNull();
  });

  it('is not put on again when it was lifted in Discord itself', async () => {
    const { guild, member, runJob } = setup();
    await threeWarnings(guild, member);

    vi.setSystemTime(start + DAY);
    member.communicationDisabledUntilTimestamp = null;
    vi.setSystemTime(start + 28 * DAY - HOUR / 2);
    await runJob();

    expect(member.communicationDisabledUntilTimestamp).toBeNull();
    expect(mutes.size).toBe(0);
  });

  it('is not put on again when it was lifted there and the bot was away at its end', async () => {
    const { guild, member, runJob } = setup();
    await threeWarnings(guild, member);

    vi.setSystemTime(start + DAY);
    member.communicationDisabledUntilTimestamp = null;
    // Discord keeps the end of a mute that ran out by itself, so this one did not.
    vi.setSystemTime(start + 28 * DAY + HOUR);
    await runJob();

    expect(member.communicationDisabledUntilTimestamp).toBeNull();
    expect(mutes.size).toBe(0);
  });

  it('is put on again when it ran out while the bot was away and the warnings have not', async () => {
    const { guild, member, runJob } = setup();
    await threeWarnings(guild, member);

    vi.setSystemTime(start + 28 * DAY + HOUR);
    await runJob();

    expect(member.communicationDisabledUntilTimestamp).toBe(start + 30 * DAY);
  });

  it('gives way to a shorter mute of a moderator for good', async () => {
    const { guild, member, runJob } = setup();
    await threeWarnings(guild, member);

    vi.setSystemTime(start + DAY);
    await applyTimeout(member, 2 * HOUR, 'cool down', moderator);
    expect(mutes.size).toBe(0);
    vi.setSystemTime(start + 28 * DAY - HOUR / 2);
    await runJob();

    expect(member.communicationDisabledUntilTimestamp).toBe(start + DAY + 2 * HOUR);
  });

  it('goes on past 28 days until the warnings run out, and then ends', async () => {
    const { guild, member, runJob } = setup();
    await threeWarnings(guild, member);

    vi.setSystemTime(start + 28 * DAY - HOUR / 2);
    await runJob();
    expect(member.communicationDisabledUntilTimestamp).toBe(start + 30 * DAY);
    expect(mutes.get('user')).toEqual(new Date(start + 30 * DAY));
    // The job is no person, and the dashboard tells them apart.
    expect(recorded().at(-1)).toBe('mute by ai');

    vi.setSystemTime(start + 30 * DAY + MINUTE);
    await runJob();
    expect(mutes.size).toBe(0);
    // It was over by itself, so there was nothing to lift and nothing to log.
    expect(recorded().at(-1)).toBe('mute by ai');
  });

  it('is not given a second time in its last hour', async () => {
    const { guild, member, dm, runJob } = setup();
    // Two warnings of 25 days ago, which last for five more.
    warnings = [start + 5 * DAY, start + 5 * DAY];
    await applyWarn(guild, member.user, 'spam', moderator);
    expect(member.communicationDisabledUntilTimestamp).toBe(start + 5 * DAY);
    const before = { dms: dm.mock.calls.length, entries: recorded() };

    vi.setSystemTime(start + 5 * DAY - HOUR / 2);
    await runJob();

    expect(dm).toHaveBeenCalledTimes(before.dms);
    expect(recorded()).toEqual(before.entries);
    expect(mutes.size).toBe(1);
  });

  it('is lifted when a warning is gone before its end', async () => {
    const { guild, member, runJob } = setup();
    await threeWarnings(guild, member);

    warnings.pop();
    vi.setSystemTime(start + DAY);
    await runJob();

    expect(member.communicationDisabledUntilTimestamp).toBeNull();
    expect(recorded().at(-1)).toBe('unmute by ai');
    expect(mutes.size).toBe(0);
  });

  it('is recorded with the end Discord was given, however long the DM took', async () => {
    const { guild, member, dm, runJob } = setup();
    warnings = [start + 5 * DAY, start + 5 * DAY];
    // In a raid the DMs wait for one another.
    dm.mockImplementation(async () => {
      vi.setSystemTime(Date.now() + 10 * MINUTE);
      return undefined;
    });
    await applyWarn(guild, member.user, 'spam', moderator);
    expect(mutes.get('user')?.getTime()).toBe(member.communicationDisabledUntilTimestamp);

    // So the job knows it for its own and lifts it with the warning.
    warnings.pop();
    await runJob();
    expect(member.communicationDisabledUntilTimestamp).toBeNull();
  });
});

describe('the third active warning of a member who is muted already', () => {
  beforeEach(() => {
    // Two warnings of 25 days ago, which last for five more.
    warnings = [start + 5 * DAY, start + 5 * DAY];
  });

  it('leaves a longer mute of a moderator as it is', async () => {
    const { guild, member } = setup();
    await applyTimeout(member, 28 * DAY, 'threats', moderator);

    await applyWarn(guild, member.user, 'threats', moderator);

    expect(member.communicationDisabledUntilTimestamp).toBe(start + 28 * DAY);
    expect(mutes.size).toBe(0);
  });

  it('extends a shorter one', async () => {
    const { guild, member } = setup();
    await applyTimeout(member, 10 * MINUTE, 'spam', moderator);

    await applyWarn(guild, member.user, 'spam', moderator);

    expect(member.communicationDisabledUntilTimestamp).toBe(start + 5 * DAY);
  });
});

describe('a warning of the AI that reaches a threshold', () => {
  beforeEach(() => {
    warnings = [start + 5 * DAY, start + 5 * DAY];
  });

  it("records the mute that follows from it as the AI's", async () => {
    const { guild, member } = setup();

    await applyWarn(guild, member.user, 'spam', ai);

    expect(recorded()).toEqual(['warn by ai', 'mute by ai']);
  });

  it("records the ban that follows from it as the AI's", async () => {
    configManager.config.moderation.warnBanThreshold = 3;
    const { guild, member } = setup();

    await applyWarn(guild, member.user, 'spam', ai);

    expect(recorded()).toEqual(['warn by ai', 'ban by ai']);
  });
});

describe('a mute or ban that cannot follow from a warning', () => {
  beforeEach(() => {
    warnings = [start + 5 * DAY, start + 5 * DAY];
  });

  /** What the moderator reads under the warning. */
  const fields = (result: Awaited<ReturnType<typeof applyWarn>>) =>
    Object.fromEntries(
      (result.embed?.data.fields ?? []).map(({ name, value }) => [name, value])
    );

  it('is told to the moderator when the bot may not mute the member', async () => {
    const { guild, member } = setup();
    member.moderatable = false;

    const result = await applyWarn(guild, member.user, 'spam', moderator);

    expect(result.success).toBe(true);
    expect(result.failedStep).toEqual({
      name: t('moderation.fields.autoMute'),
      problem: t('moderation.mute.cannot'),
    });
    expect(fields(result)[t('moderation.fields.autoMute')]).toBe(t('moderation.mute.cannot'));
  });

  it('is told to the moderator when the bot may not ban the member', async () => {
    configManager.config.moderation.warnBanThreshold = 3;
    const { guild, member } = setup();
    member.bannable = false;

    const result = await applyWarn(guild, member.user, 'spam', moderator);

    expect(fields(result)[t('moderation.fields.autoBan')]).toBe(t('moderation.ban.cannot'));
  });

  it('is told to the moderator when Discord does not say who the member is', async () => {
    const { guild, member } = setup();
    guild.members.fetch.mockRejectedValue(new Error('Service Unavailable'));

    const result = await applyWarn(guild, member.user, 'spam', moderator);

    // The warning is saved, so it is no failure of the command.
    expect(result.success).toBe(true);
    expect(fields(result)[t('moderation.fields.autoMute')]).toBe(
      t('moderation.autoMute.failed', { error: 'Service Unavailable' })
    );
  });

  it('is nothing to tell for somebody who has left the server', async () => {
    const { guild, member } = setup();
    guild.members.fetch.mockRejectedValue(notAMember());

    const result = await applyWarn(guild, member.user, 'spam', moderator);

    expect(result.success).toBe(true);
    expect(result.failedStep).toBeUndefined();
    expect(result.autoMute).toBeUndefined();
  });

  it('is not made up when the mute goes through', async () => {
    const { guild, member } = setup();

    const result = await applyWarn(guild, member.user, 'spam', moderator);

    expect(result.failedStep).toBeUndefined();
    expect(result.autoMute?.success).toBe(true);
    expect(fields(result)).not.toHaveProperty(t('moderation.fields.autoMute'));
  });
});

describe('/unmute on a member whose mute is over', () => {
  it('says that there is none', async () => {
    const { member } = setup();
    await applyTimeout(member, HOUR, 'spam', moderator);
    // Discord keeps the end of a timeout that is over.
    vi.setSystemTime(start + DAY);

    expect(await applyUntimeout(member, moderator)).toEqual({
      success: false,
      content: t('moderation.unmute.notMuted'),
    });
    expect(member.timeout).toHaveBeenCalledTimes(1);
  });
});
