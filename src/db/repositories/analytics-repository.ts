import db from '../connection.js';
import logger from '../../utils/logger.js';
import type { GlobalStats } from '../../types/database.js';

class AnalyticsRepository {
  /**
   * Log a message interaction
   */
  async logMessage(
    discordId: string,
    username: string,
    messageType: string,
    mode: string,
    responseTimeMs: number,
    tokensEstimated: number
  ): Promise<boolean> {
    if (!db.isAvailable()) {
      logger.debug('Database unavailable, skipping message analytics');
      return false;
    }

    try {
      await db.query(
        `INSERT INTO message_stats (user_id, message_type, mode, response_time_ms, tokens_estimated)
         VALUES (get_or_create_user($1, $2), $3, $4, $5, $6)`,
        [discordId, username, messageType, mode, responseTimeMs, tokensEstimated]
      );

      return true;
    } catch (error) {
      logger.error('Failed to log message analytics', {
        error: (error as Error).message,
        discordId,
        messageType,
      });
      return false;
    }
  }

  /**
   * Log a command execution. Anyone can run a command, also somebody the bot
   * refuses, so this adds nobody to the users: the row names who ran it only
   * when the bot knows them already.
   */
  async logCommand(
    discordId: string,
    commandName: string,
    isAdminCommand: boolean,
    success: boolean
  ): Promise<boolean> {
    if (!db.isAvailable()) {
      logger.debug('Database unavailable, skipping command analytics');
      return false;
    }

    try {
      await db.query(
        `INSERT INTO command_usage (user_id, command_name, is_admin_command, success)
         VALUES ((SELECT id FROM users WHERE discord_id = $1), $2, $3, $4)`,
        [discordId, commandName, isAdminCommand, success]
      );

      return true;
    } catch (error) {
      logger.error('Failed to log command analytics', {
        error: (error as Error).message,
        discordId,
        commandName,
      });
      return false;
    }
  }

  /**
   * Get global statistics
   */
  async getGlobalStats(days: number = 7): Promise<GlobalStats | null> {
    if (!db.isAvailable()) {
      logger.debug('Database unavailable, cannot get global stats');
      return null;
    }

    try {
      const result = await db.query<GlobalStats>(
        'SELECT * FROM get_global_stats($1)',
        [days]
      );

      if (result.rows.length > 0) {
        return result.rows[0];
      }

      return null;
    } catch (error) {
      logger.error('Failed to get global stats', {
        error: (error as Error).message,
        days,
      });
      return null;
    }
  }
}

export default new AnalyticsRepository();
