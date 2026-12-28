import {
  Events,
  type GuildTextBasedChannel,
  type Message,
  type PartialMessage,
  type ReadonlyCollection,
} from 'discord.js';
import reactionRoles from '../utils/reaction-role-manager.js';
import type { BotEvent } from '../types/discord.js';

/** A purge by a bot, or a ban that takes the member's messages along. */
const event: BotEvent = {
  name: Events.MessageBulkDelete,
  async execute(
    messages: ReadonlyCollection<string, Message | PartialMessage>,
    channel: GuildTextBasedChannel
  ) {
    await reactionRoles.forgetMessages(channel.guild, [...messages.keys()], 'messageDeleted');
  },
};

export default event;
