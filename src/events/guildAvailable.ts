import { Events, GatewayRateLimitError, type Guild } from 'discord.js';
import configManager from '../config/config.js';
import logger from '../utils/logger.js';
import reactionRoles from '../utils/reaction-role-manager.js';
import type { BotEvent } from '../types/discord.js';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Load every member of the server into the cache. When the server becomes
 * available, at the start and after each new gateway session, discord.js
 * replaces its members with those Discord sent, and to a bot without the
 * presence intent Discord sends only the bot and members in voice channels.
 * A member who then leaves would be logged without their roles or join date.
 */
export async function loadMembers(guild: Guild): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      const members = await guild.members.fetch();
      logger.info('Member list loaded', { members: members.size });
      return;
    } catch (error) {
      // Discord takes one request for the whole list per bot and server every
      // 30 seconds, and says when the next one may go.
      if (attempt === 1 && error instanceof GatewayRateLimitError) {
        await sleep(Math.ceil(error.data.retry_after * 1000) + 500);
        continue;
      }
      logger.warn(
        'Member list not loaded: a member the bot has not seen since is logged without roles or join date when they leave',
        { error: (error as Error).message }
      );
      return;
    }
  }
}

const event: BotEvent = {
  name: Events.GuildAvailable,
  async execute(guild: Guild) {
    if (guild.id !== configManager.config.discord.serverId) return;
    await Promise.all([loadMembers(guild), reactionRoles.serverAvailable(guild)]);
  },
};

export default event;
