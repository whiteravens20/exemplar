import { Events } from 'discord.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { getRandomStatus, statuses } from '../src/config/bot-statuses.js';
import ready from '../src/events/ready.js';
import { t } from '../src/utils/i18n.js';
import logger from '../src/utils/logger.js';

const MINUTES = 60 * 1000;
const known = statuses.map(({ key, type }) => ({ name: t(key), type }));
/** Has the next status be the one at this place of the list. */
const pick = (index: number) =>
  vi.spyOn(Math, 'random').mockReturnValue((index + 0.5) / statuses.length);

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('a status for the bot', () => {
  it('is any one of the list, the first and the last included', () => {
    const random = vi.spyOn(Math, 'random');
    expect(statuses.map((_, index) => (pick(index), getRandomStatus()))).toEqual(known);

    // Of a text the locale file does not have, only its key would be shown.
    for (const [index, { name }] of known.entries()) {
      expect(name).toMatch(/\S/);
      expect(name).not.toBe(statuses[index].key);
    }

    random.mockReturnValue(0);
    expect(getRandomStatus()).toEqual(known[0]);
    random.mockReturnValue(1 - Number.EPSILON);
    expect(getRandomStatus()).toEqual(known.at(-1));
  });
});

describe('the bot that has signed in to Discord', () => {
  const user = { tag: 'exemplar#0001', setPresence: vi.fn(), setActivity: vi.fn() };
  const client = { user, guilds: { cache: new Map([['guild-1', {}]]) } };

  it('is told so once', () => {
    expect(ready).toMatchObject({ name: Events.ClientReady, once: true });
  });

  it('shows as online, with one of its statuses', () => {
    pick(1);

    ready.execute(client);

    expect(user.setPresence).toHaveBeenCalledExactlyOnceWith({
      activities: [known[1]],
      status: 'online',
    });
    expect(logger.info).toHaveBeenCalledWith('✅ Bot logged in as exemplar#0001');
    expect(logger.info).toHaveBeenCalledWith('✅ Bot is ready! Serving 1 guild(s)');
  });

  it('shows another one every five minutes', () => {
    ready.execute(client);
    pick(3);

    vi.advanceTimersByTime(5 * MINUTES - 1);
    expect(user.setActivity).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(user.setActivity).toHaveBeenCalledExactlyOnceWith(known[3].name, {
      type: known[3].type,
    });
    vi.advanceTimersByTime(10 * MINUTES);
    expect(user.setActivity).toHaveBeenCalledTimes(3);
  });

  it('does not stumble over a connection that is gone by then', () => {
    const lost: { user: unknown; guilds: unknown } = { ...client };
    ready.execute(lost);
    lost.user = null;

    expect(() => vi.advanceTimersByTime(5 * MINUTES)).not.toThrow();
  });

  it('says so when Discord has not told it who it is', () => {
    ready.execute({ ...client, user: null });

    expect(logger.error).toHaveBeenCalledWith('Client user not available on ready event');
    expect(vi.getTimerCount()).toBe(0);
  });
});
