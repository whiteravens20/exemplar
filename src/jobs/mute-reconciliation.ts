import type { Client, Guild, GuildMember } from 'discord.js';
import logger from '../utils/logger.js';
import { t } from '../utils/i18n.js';
import db from '../db/connection.js';
import configManager from '../config/config.js';
import warningRepo from '../db/repositories/warning-repository.js';
import aiModMuteRepo, {
  type AiModMuteRow,
} from '../db/repositories/ai-mod-mute-repository.js';
import {
  applyUntimeout,
  fetchMember,
  getConfiguredGuild,
  reconcileMuteForUser,
  timeoutEnd,
  type Actor,
} from '../utils/moderation-actions.js';

/**
 * Mute reconciliation job (issue #16).
 *
 * Walks rows in `ai_mod_active_mutes` periodically and:
 *   - lifts the timeout when the user's active warning count has dropped
 *     below the threshold (the "warning faded → user unmuted" rule);
 *   - re-applies the timeout if Discord's 28-day cap caused it to expire
 *     while the user still has >= threshold active warnings.
 *
 * Human-set timeouts have no row here and are never touched. A row whose mute
 * somebody has lifted or replaced in Discord itself is dropped.
 */

const RECONCILE_INTERVAL_MS = 60 * 60 * 1000; // 1 hour
// When the recorded mute expiry is within this window, re-apply preemptively
// so the user is never temporarily unmuted between Discord's natural expiry
// and the next reconcile tick.
const EXPIRY_REFRESH_WINDOW_MS = 60 * 60 * 1000;
// How far the end of a member's timeout may be from the recorded one and still
// be the same mute.
const SAME_MUTE_MS = 5 * 60 * 1000;

/** What became of a recorded mute. */
type Outcome = 'unmuted' | 'extended' | 'dropped' | 'skipped';

/** Whether the member's timeout is no longer the one that was recorded. */
function isReplaced(member: GuildMember, recordedEnd: number): boolean {
  const end = timeoutEnd(member);
  // Discord keeps the end of a timeout that ran out, so none at all is a lifted
  // one, also when the bot was away and looks only after the recorded end.
  if (end === 0) return true;
  if (end > recordedEnd + SAME_MUTE_MS) return end > Date.now();
  // One that should still be running was lifted or cut short.
  return recordedEnd > Date.now() && end < recordedEnd - SAME_MUTE_MS;
}

class MuteReconciliationJob {
  private intervalId: ReturnType<typeof setInterval> | null = null;
  private isRunning = false;
  private client: Client | null = null;

  start(client: Client): void {
    if (this.intervalId) {
      logger.warn('Mute reconciliation job already running');
      return;
    }
    this.client = client;

    logger.info('Starting mute reconciliation job', {
      intervalMinutes: RECONCILE_INTERVAL_MS / (60 * 1000),
    });

    // Run once on start so mutes set before a restart are immediately
    // verified, then on the recurring tick.
    void this.run();
    this.intervalId = setInterval(() => {
      void this.run();
    }, RECONCILE_INTERVAL_MS);
  }

  stop(): void {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
      logger.info('Mute reconciliation job stopped');
    }
  }

  private async reconcile(
    row: AiModMuteRow,
    guild: Guild,
    actor: Actor
  ): Promise<Outcome> {
    const userId = row.user_discord_id;
    const { warnMuteThreshold } = configManager.config.moderation;
    const activeCount = await warningRepo.getActiveWarnings(userId);
    const recordedEnd = new Date(row.expires_at).getTime();
    const faded = activeCount < warnMuteThreshold;
    if (!faded && recordedEnd - Date.now() > EXPIRY_REFRESH_WINDOW_MS) return 'skipped';

    const member = await fetchMember(guild, userId);
    if (!member || isReplaced(member, recordedEnd)) {
      await aiModMuteRepo.delete(userId);
      return 'dropped';
    }

    if (faded) {
      // Active count dropped below the threshold: lift the mute.
      if (timeoutEnd(member) > Date.now()) {
        const result = await applyUntimeout(member, actor);
        if (!result.success) {
          logger.warn('Mute reconciliation: a mute could not be lifted', {
            userId,
            detail: result.content,
          });
          return 'skipped';
        }
      } else {
        await aiModMuteRepo.delete(userId);
      }
      return 'unmuted';
    }

    // Still above threshold: refresh the mute if the current Discord timeout
    // has expired (or is about to) so the user isn't free in the window between
    // Discord's natural expiry and the next tick.
    const result = await reconcileMuteForUser(guild, member.user, actor, activeCount);
    return result?.success ? 'extended' : 'skipped';
  }

  async run(): Promise<void> {
    if (this.isRunning) {
      logger.debug('Mute reconciliation already in progress, skipping');
      return;
    }
    if (!this.client) {
      logger.debug('Mute reconciliation: no client bound, skipping');
      return;
    }
    if (!db.isAvailable()) {
      logger.debug('Mute reconciliation: db unavailable, skipping');
      return;
    }

    this.isRunning = true;
    const startTime = Date.now();

    try {
      const rows = await aiModMuteRepo.findAll();
      if (rows.length === 0) {
        this.isRunning = false;
        return;
      }

      const guild = getConfiguredGuild(this.client);
      if (!guild) {
        logger.warn(
          'Mute reconciliation: configured guild not found in cache'
        );
        this.isRunning = false;
        return;
      }

      const actor: Actor = {
        id: this.client.user?.id ?? '0',
        label: t('moderation.aiModerator'),
        type: 'ai',
      };

      const outcomes: Record<Outcome, number> = {
        unmuted: 0,
        extended: 0,
        dropped: 0,
        skipped: 0,
      };

      for (const row of rows) {
        try {
          outcomes[await this.reconcile(row, guild, actor)] += 1;
        } catch (error) {
          // The row stays, and the next run looks at it again.
          logger.error('Mute reconciliation row failed', {
            userId: row.user_discord_id,
            error: (error as Error).message,
          });
        }
      }

      logger.info('Mute reconciliation completed', {
        durationMs: Date.now() - startTime,
        rows: rows.length,
        ...outcomes,
      });
    } catch (error) {
      logger.error('Mute reconciliation failed', {
        error: (error as Error).message,
        stack: (error as Error).stack,
      });
    } finally {
      this.isRunning = false;
    }
  }
}

export default new MuteReconciliationJob();
