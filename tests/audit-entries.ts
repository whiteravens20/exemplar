import {
  Client,
  Collection,
  GuildAuditLogsEntry,
  Partials,
  SnowflakeUtil,
  type AuditLogEvent,
} from 'discord.js';

/**
 * Audit-log entries built by discord.js itself from the payloads Discord sends,
 * so the tests read entries the way the bot gets them.
 */

/** A client that never logs in, with the partials the bot sets. */
export function offlineClient(): Client {
  return new Client({ intents: [], partials: [Partials.User, Partials.GuildMember] });
}

/** The parts of a guild that discord.js reads while building an entry. */
export function entryGuild(client: Client, id = 'g1') {
  return {
    id,
    client,
    channels: { cache: new Collection() },
    roles: { cache: new Collection() },
    members: { cache: new Collection() },
    autoModerationRules: { cache: new Collection() },
  };
}

export interface RawEntry {
  action_type: AuditLogEvent;
  user_id?: string | null;
  target_id?: string | null;
  changes?: Array<{ key: string; old_value?: unknown; new_value?: unknown }>;
  options?: Record<string, string>;
  reason?: string;
  /** When the entry was made; the entry's ID carries it. */
  at?: number;
}

export function auditEntry(guild: ReturnType<typeof entryGuild>, raw: RawEntry): GuildAuditLogsEntry {
  const { at = Date.now(), ...data } = raw;
  const id = SnowflakeUtil.generate({ timestamp: at }).toString();
  const Entry = GuildAuditLogsEntry as unknown as new (
    guild: unknown,
    data: unknown
  ) => GuildAuditLogsEntry;
  return new Entry(guild, { id, user_id: null, target_id: null, ...data });
}
