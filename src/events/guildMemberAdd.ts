import { Events, type GuildMember } from 'discord.js';
import configManager from '../config/config.js';
import { logMemberJoin } from '../utils/admin-log.js';
import { welcomeMember } from '../utils/welcome-dm.js';
import type { BotEvent } from '../types/discord.js';

const event: BotEvent = {
  name: Events.GuildMemberAdd,
  async execute(member: GuildMember) {
    if (member.guild.id !== configManager.config.discord.serverId) return;
    await logMemberJoin(member);
    await welcomeMember(member);
  },
};

export default event;
