import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GuildMemberFlags, GuildMemberFlagsBitField, type EmbedBuilder } from 'discord.js';

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  WELCOME_TEXT_MAX,
  WELCOMES_PER_MINUTE,
  WelcomeBudget,
  checkWelcomeDmSetup,
  welcomeMember,
  welcomeText,
} from '../src/utils/welcome-dm.js';
import logger from '../src/utils/logger.js';
import configManager from '../src/config/config.js';
import { t } from '../src/utils/i18n.js';

/** A member who has just joined, as Discord hands them to the bot. */
function joined({
  id = '42',
  bot = false,
  flags = 0,
  server = 'Raven Den',
  send = vi.fn(async () => undefined),
}: { id?: string; bot?: boolean; flags?: number; server?: string; send?: any } = {}) {
  return {
    id,
    user: { id, bot },
    guild: { id: 'g1', name: server },
    flags: new GuildMemberFlagsBitField(flags),
    send,
  } as any;
}

/** The embed of the first DM a member got. */
const sentEmbed = (member: any) =>
  (member.send.mock.calls[0][0].embeds[0] as EmbedBuilder).toJSON();

const REFUSED = Object.assign(new Error('Cannot send messages to this user'), { code: 50007 });

beforeEach(() => {
  vi.clearAllMocks();
  // As written in .env: a backslash and an n for a new line.
  configManager.config.bot.welcomeDmText = 'Hi {user}, welcome to {server}!\\nStart in <#100>.';
});

afterEach(() => {
  vi.useRealTimers();
});

describe('welcomeText', () => {
  it('turns \\n into a new line and fills in the member and the server', () => {
    expect(welcomeText('Hi {user}\\non {server}', '42', 'Raven Den')).toBe(
      'Hi <@42>\non Raven Den'
    );
  });

  it('fills in every placeholder and leaves other braces alone', () => {
    expect(welcomeText('{user} {user} {server} {other}', '1', 'S')).toBe('<@1> <@1> S {other}');
  });

  it('does not fill in a placeholder that is part of the server name', () => {
    expect(welcomeText('{server}', '1', 'The {user} club')).toBe('The {user} club');
  });
});

describe('welcomeMember', () => {
  it('sends the text as an embed, filled in, with the title and footer in the bot language', async () => {
    const member = joined();
    await welcomeMember(member, new WelcomeBudget());
    const embed = sentEmbed(member);
    expect(embed.title).toBe(t('welcomeDm.title', { server: 'Raven Den' }));
    expect(embed.description).toBe('Hi <@42>, welcome to Raven Den!\nStart in <#100>.');
    expect(embed.footer?.text).toBe(t('welcomeDm.footer'));
    expect(logger.info).toHaveBeenCalledWith('Welcome DM sent', { userId: '42' });
  });

  it('sends nothing while WELCOME_DM_TEXT is empty or blank', async () => {
    for (const text of ['', '   ']) {
      configManager.config.bot.welcomeDmText = text;
      const member = joined();
      await welcomeMember(member, new WelcomeBudget());
      expect(member.send).not.toHaveBeenCalled();
    }
  });

  it('sends nothing to a bot', async () => {
    const member = joined({ bot: true });
    await welcomeMember(member, new WelcomeBudget());
    expect(member.send).not.toHaveBeenCalled();
  });

  it('sends nothing to a member who has been on the server before', async () => {
    const member = joined({ flags: GuildMemberFlags.DidRejoin });
    await welcomeMember(member, new WelcomeBudget());
    expect(member.send).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      'Welcome DM skipped: the member has been on the server before',
      { userId: '42' }
    );
  });

  it('welcomes a member whose other flags are set but who never left', async () => {
    const member = joined({ flags: GuildMemberFlags.CompletedOnboarding });
    await welcomeMember(member, new WelcomeBudget());
    expect(member.send).toHaveBeenCalledTimes(1);
  });

  it('sends at most five a minute, drops the rest, and sends again a minute later', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-16T12:00:00Z'));
    const budget = new WelcomeBudget();
    const burst = Array.from({ length: WELCOMES_PER_MINUTE + 2 }, (_, i) => joined({ id: `m${i}` }));
    for (const member of burst) await welcomeMember(member, budget);
    expect(burst.map((m) => m.send.mock.calls.length)).toEqual([1, 1, 1, 1, 1, 0, 0]);
    expect(logger.warn).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledWith(
      'Welcome DM skipped: more than 5 members joined within a minute',
      { userId: 'm5' }
    );

    vi.setSystemTime(new Date('2026-12-16T12:00:59.999Z'));
    const tooSoon = joined({ id: 'soon' });
    await welcomeMember(tooSoon, budget);
    expect(tooSoon.send).not.toHaveBeenCalled();

    vi.setSystemTime(new Date('2026-12-16T12:01:00Z'));
    const later = joined({ id: 'later' });
    await welcomeMember(later, budget);
    expect(later.send).toHaveBeenCalledTimes(1);
  });

  it('logs a refused DM without throwing, and counts it against the limit', async () => {
    const budget = new WelcomeBudget(1);
    const refused = joined({ send: vi.fn(async () => Promise.reject(REFUSED)) });
    await expect(welcomeMember(refused, budget)).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith('Welcome DM not delivered', {
      userId: '42',
      error: 'Cannot send messages to this user',
    });
    const next = joined({ id: '43' });
    await welcomeMember(next, budget);
    expect(next.send).not.toHaveBeenCalled();
  });

  it('never throws, even when the embed cannot be built', async () => {
    // Discord caps a title at 256 characters; a server name cannot be that long.
    const member = joined({ server: 'x'.repeat(300) });
    await expect(welcomeMember(member, new WelcomeBudget())).resolves.toBeUndefined();
    expect(member.send).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith('Welcome DM not delivered', expect.anything());
  });

  it('cuts a text longer than Discord takes in an embed', async () => {
    configManager.config.bot.welcomeDmText = 'x'.repeat(WELCOME_TEXT_MAX + 100);
    const member = joined();
    await welcomeMember(member, new WelcomeBudget());
    expect(sentEmbed(member).description).toHaveLength(WELCOME_TEXT_MAX);
  });
});

describe('checkWelcomeDmSetup', () => {
  const guild = { name: 'Raven Den' } as any;

  it('says nothing while the welcome is off', () => {
    configManager.config.bot.welcomeDmText = '';
    checkWelcomeDmSetup(guild);
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('says that new members get a welcome', () => {
    configManager.config.bot.welcomeDmText = 'Hi {user}';
    checkWelcomeDmSetup(guild);
    expect(logger.info).toHaveBeenCalledWith('Welcome DM: new members get one when they join', {
      characters: 'Hi <@00000000000000000000>'.length,
    });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('warns when the filled-in text is longer than Discord takes', () => {
    // Exactly the limit as written, one over once "Raven Den" replaces {server}.
    configManager.config.bot.welcomeDmText =
      'x'.repeat(WELCOME_TEXT_MAX - '{server}'.length) + '{server}';
    checkWelcomeDmSetup(guild);
    expect(logger.warn).toHaveBeenCalledWith(
      `Welcome DM: the text has ${WELCOME_TEXT_MAX + 1} characters filled in and Discord takes ${WELCOME_TEXT_MAX}; the rest is cut off`
    );
    expect(logger.info).not.toHaveBeenCalled();
  });
});
