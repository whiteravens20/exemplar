import { EmbedBuilder, GuildMemberFlags, type Guild, type GuildMember } from 'discord.js';
import configManager from '../config/config.js';
import logger from './logger.js';
import { t } from './i18n.js';

/** Discord's limit for the description of an embed. */
export const WELCOME_TEXT_MAX = 4096;

/**
 * At most this many welcomes a minute; the rest are dropped, not queued.
 * Discord warns that a bot opening many DMs quickly may be rate limited or
 * blocked from opening new ones, and moderation notices need DMs too.
 */
export const WELCOMES_PER_MINUTE = 5;
const MINUTE_MS = 60_000;

/** Counts the welcomes of the last minute. */
export class WelcomeBudget {
  private sent: number[] = [];

  constructor(private readonly perMinute = WELCOMES_PER_MINUTE) {}

  /** True, and counts a welcome, while the last minute has room for one. */
  take(now: number = Date.now()): boolean {
    this.sent = this.sent.filter((at) => now - at < MINUTE_MS);
    if (this.sent.length >= this.perMinute) return false;
    this.sent.push(now);
    return true;
  }
}

const budget = new WelcomeBudget();

/** The welcome text with `\n` as new lines and the member and server filled in. */
export function welcomeText(raw: string, userId: string, serverName: string): string {
  return raw
    .replace(/\\n/g, '\n')
    .replace(/\{(user|server)\}/g, (_match, key: string) =>
      key === 'user' ? `<@${userId}>` : serverName
    );
}

/**
 * DM a new member the server's welcome. A member Discord marks as having been
 * on the server before gets none, and neither does a bot. Never throws: the
 * join is logged whatever happens here.
 */
export async function welcomeMember(
  member: GuildMember,
  limit: WelcomeBudget = budget
): Promise<void> {
  const raw = configManager.config.bot.welcomeDmText.trim();
  if (!raw || member.user.bot) return;
  const context = { userId: member.id };
  if (member.flags.has(GuildMemberFlags.DidRejoin)) {
    logger.info('Welcome DM skipped: the member has been on the server before', context);
    return;
  }
  if (!limit.take()) {
    logger.warn(
      `Welcome DM skipped: more than ${WELCOMES_PER_MINUTE} members joined within a minute`,
      context
    );
    return;
  }
  try {
    const embed = new EmbedBuilder()
      .setColor(0x2ecc71)
      .setTitle(t('welcomeDm.title', { server: member.guild.name }))
      .setDescription(welcomeText(raw, member.id, member.guild.name).slice(0, WELCOME_TEXT_MAX))
      .setFooter({ text: t('welcomeDm.footer') });
    await member.send({ embeds: [embed] });
    logger.info('Welcome DM sent', context);
  } catch (error) {
    // Most often the member does not take DMs from server members.
    logger.warn('Welcome DM not delivered', { ...context, error: (error as Error).message });
  }
}

/** Say at startup whether new members get a welcome, and when it is too long for Discord. */
export function checkWelcomeDmSetup(guild: Guild): void {
  const raw = configManager.config.bot.welcomeDmText.trim();
  if (!raw) return;
  // A member ID has at most 20 digits.
  const length = welcomeText(raw, '0'.repeat(20), guild.name).length;
  if (length > WELCOME_TEXT_MAX) {
    logger.warn(
      `Welcome DM: the text has ${length} characters filled in and Discord takes ${WELCOME_TEXT_MAX}; the rest is cut off`
    );
    return;
  }
  logger.info('Welcome DM: new members get one when they join', { characters: length });
}
