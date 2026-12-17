import {
  AuditLogEvent,
  Events,
  type Client,
  type Guild,
  type GuildAuditLogsEntry,
} from 'discord.js';
import configManager from '../config/config.js';
import { logStaffAction, type Person } from '../utils/admin-log.js';
import { departureNear } from '../utils/member-departure.js';
import { memberOf, staffActions } from '../utils/staff-actions.js';
import type { BotEvent } from '../types/discord.js';

/** How long a ban entry waits for the member's departure, whose event may come second. */
const BAN_SETTLE_MS = 5_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A user an entry names, with their name when Discord gives it. */
async function person(client: Client, id: string | null): Promise<Person | null> {
  if (!id) return null;
  try {
    const user = await client.users.fetch(id);
    return { id, tag: user.tag, bot: user.bot };
  } catch {
    return { id, tag: null, bot: false };
  }
}

/**
 * What staff, other bots, integrations and AutoMod do to members in Discord
 * itself. Discord sends each new audit-log entry to a bot with View Audit Log.
 */
const event: BotEvent = {
  name: Events.GuildAuditLogEntryCreate,
  async execute(entry: GuildAuditLogsEntry, guild: Guild, banSettleMs = BAN_SETTLE_MS) {
    if (guild.id !== configManager.config.discord.serverId) return;
    // The bot logs what it does itself, as moderation or as reaction roles.
    if (entry.executorId === guild.client.user.id) return;
    const actions = staffActions(entry);
    if (actions.length === 0) return;
    if (entry.action === AuditLogEvent.MemberBanAdd && entry.targetId) {
      // A banned member also leaves, and the departure log names the ban with
      // the roles they held. Discord does not say which event comes first.
      await sleep(banSettleMs);
      const departure = departureNear(entry.targetId, entry.createdTimestamp);
      if (departure && (await departure).kind === 'banned') return;
    }
    const executor = await person(guild.client, entry.executorId);
    for (const action of actions) {
      const memberId = memberOf(entry, action);
      const target = memberId === executor?.id ? executor : await person(guild.client, memberId);
      await logStaffAction(guild, action, {
        executor,
        target,
        reason: entry.reason,
        auditLogEntryId: entry.id,
      });
    }
  },
};

export default event;
