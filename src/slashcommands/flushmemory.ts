import {
  SlashCommandBuilder,
  MessageFlags,
  type ChatInputCommandInteraction,
} from 'discord.js';
import type { SlashCommand } from '../types/discord.js';
import configManager from '../config/config.js';
import logger from '../utils/logger.js';
import conversationRepo from '../db/repositories/conversation-repository.js';
import { t } from '../utils/i18n.js';
import { withAppAvailability, getDmAccess } from './shared.js';

const command: SlashCommand = {
  data: withAppAvailability(
    new SlashCommandBuilder()
      .setName('flushmemory')
      .setDescription(t('commands.flushmemory.description'))
  ),

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    const access = await getDmAccess(interaction);
    if (!access.isAiAllowed) {
      await interaction.reply({
        content: configManager.config.bot.restrictedResponse,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    // Discord takes a first answer for three seconds, and the database can need longer.
    await interaction.deferReply();
    const deletedCount = await conversationRepo.flushUserConversations(
      interaction.user.id
    );
    if (deletedCount === null) {
      await interaction.editReply({ content: t('commands.flushmemory.failed') });
      return;
    }

    await interaction.editReply({
      content: t('commands.flushmemory.done', { count: deletedCount }),
    });

    logger.info('User flushed their conversation memory', {
      userId: interaction.user.id,
      deletedCount,
    });
  },
};

export default command;
