import {
  SlashCommandBuilder,
  EmbedBuilder,
  type BaseMessageOptions,
  type ChatInputCommandInteraction,
} from 'discord.js';
import type { SlashCommand } from '../types/discord.js';
import configManager from '../config/config.js';
import logger from '../utils/logger.js';
import { t } from '../utils/i18n.js';
import { withAppAvailability } from './shared.js';

/** Discord's limit for the description of an embed. */
const RULES_TEXT_MAX = 4096;

/** Say at startup when the rules are longer than Discord takes. */
export function checkRulesText(): void {
  const { length } = configManager.config.bot.rulesText.trim();
  if (length > RULES_TEXT_MAX) {
    logger.warn(
      `RULES_TEXT has ${length} characters and Discord takes ${RULES_TEXT_MAX}; /rules cuts off the rest`
    );
  }
}

function rulesMessage(): BaseMessageOptions {
  // Human-facing rules from the RULES_TEXT env var. This is intentionally
  // separate from MOD_RULES_TEXT (the AI's rulebook): a pointer + Discord link
  // is fine here because people can follow it.
  const rulesText = configManager.config.bot.rulesText.trim();
  const embed = new EmbedBuilder()
    .setColor(0x0099ff)
    .setTitle(t('commands.rules.title'))
    .setDescription(
      rulesText.length > RULES_TEXT_MAX
        ? `${rulesText.slice(0, RULES_TEXT_MAX - 1)}…`
        : rulesText || t('commands.rules.notConfigured')
    )
    .setTimestamp();
  return { embeds: [embed] };
}

const command: SlashCommand = {
  data: withAppAvailability(
    new SlashCommandBuilder()
      .setName('rules')
      .setDescription(t('commands.rules.description'))
  ),

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    await interaction.reply(rulesMessage());
    logger.info('Rules command executed', { userId: interaction.user.id });
  },

  async reactionReply() {
    return rulesMessage();
  },
};

export default command;
