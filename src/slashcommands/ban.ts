import {
  SlashCommandBuilder,
  PermissionFlagsBits,
  MessageFlags,
  type ChatInputCommandInteraction,
} from 'discord.js';
import type { SlashCommand } from '../types/discord.js';
import { applyBan } from '../utils/moderation-actions.js';
import { t } from '../utils/i18n.js';
import {
  withAppAvailability,
  resolveModerationContext,
  actorFromInteraction,
  answerWithAction,
} from './shared.js';

const command: SlashCommand = {
  data: withAppAvailability(
    new SlashCommandBuilder()
      .setName('ban')
      .setDescription(t('commands.ban.description'))
      .addUserOption((option) =>
        option
          .setName('user')
          .setDescription(t('commands.ban.options.user'))
          .setRequired(true)
      )
      .addStringOption((option) =>
        option
          .setName('reason')
          .setDescription(t('commands.ban.options.reason'))
          .setMaxLength(512)
      )
  ),

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    const ctx = await resolveModerationContext(
      interaction,
      PermissionFlagsBits.BanMembers
    );
    if (!ctx.ok) {
      await interaction.reply({ content: ctx.error, flags: MessageFlags.Ephemeral });
      return;
    }

    const reason = interaction.options.getString('reason') ?? t('moderation.noReason');
    await answerWithAction(interaction, () =>
      applyBan(ctx.targetMember, reason, actorFromInteraction(interaction))
    );
  },
};

export default command;
