import {
  SlashCommandBuilder,
  MessageFlags,
  type ChatInputCommandInteraction,
} from 'discord.js';
import type { SlashCommand } from '../types/discord.js';
import logger from '../utils/logger.js';
import db from '../db/connection.js';
import analyticsRepo from '../db/repositories/analytics-repository.js';
import { formatStatsEmbed, type StatsData } from '../utils/stats-embed.js';
import { t } from '../utils/i18n.js';
import { withAppAvailability, getDmAccess } from './shared.js';

const command: SlashCommand = {
  data: withAppAvailability(
    new SlashCommandBuilder()
      .setName('stats')
      .setDescription(t('commands.stats.description'))
      .addIntegerOption((option) =>
        option
          .setName('days')
          .setDescription(t('commands.stats.options.days'))
          .setMinValue(1)
          .setMaxValue(90)
      )
  ),

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    const access = await getDmAccess(interaction);
    if (!access.isAdmin) {
      await interaction.reply({
        content: t('errors.adminOnly'),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (!db.isAvailable()) {
      await interaction.reply({
        content: t('commands.stats.databaseUnavailable'),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const days = interaction.options.getInteger('days') ?? 7;
    // Discord takes a first answer for three seconds, and the database can need longer.
    await interaction.deferReply();
    const stats = await analyticsRepo.getGlobalStats(days);
    if (!stats) {
      await interaction.editReply({ content: t('commands.stats.fetchFailed') });
      return;
    }

    await interaction.editReply({
      embeds: [formatStatsEmbed(stats as StatsData, days)],
    });
    logger.info('Admin viewed stats', { adminId: interaction.user.id, days });
  },
};

export default command;
