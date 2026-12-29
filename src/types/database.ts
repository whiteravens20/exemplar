// Database model interfaces derived from SQL migrations

export interface Warning {
  id: number;
  user_id: number;
  reason: string;
  issued_by: string;
  issued_at: Date;
  expires_at: Date;
  // Joined fields
  username?: string;
  user_discord_id?: string;
  issued_by_username?: string;
}

// Result types from DB functions

export interface GlobalStats {
  total_messages: string;
  unique_users: string;
  avg_response_time_ms: string;
  messages_by_type?: Record<string, number>;
  top_users?: Array<{ count: number; userId: string; username: string }>;
  peak_hours?: Record<string, number>;
  top_commands?: Array<{ count: number; command: string }>;
}

export interface UserContext {
  user_message: string;
  ai_response: string;
  timestamp: Date;
}

// ── Dashboard moderation event log (issue #18, migration 005) ────────────────

export type ModerationEventType =
  | 'warn'
  | 'ban'
  | 'kick'
  | 'mute'
  | 'unmute'
  | 'unban'
  | 'delete'
  | 'ai_flag'
  // Reaction roles: a role granted, removed or not changed, and the bindings
  // added, removed or dropped.
  | 'role_grant'
  | 'role_revoke'
  | 'role_failed'
  | 'reaction_role'
  // The bot's data cleared with /flushdb.
  | 'data_flush'
  // A member joined the server, or left it, on their own or removed by
  // someone other than the bot.
  | 'member_join'
  | 'member_leave'
  // Done in Discord itself, read from the audit log. Timeouts, bans, unbans,
  // deletes and role changes reuse the types above, with `source: 'discord'`
  // in the metadata.
  | 'nickname'
  | 'prune'
  | 'automod'
  // Reserved for the User Feedback & Rating System (issue #17).
  | 'feedback';

export type ModerationSeverity = 'info' | 'low' | 'medium' | 'high' | 'critical';

export type ModerationActorType = 'human' | 'ai' | 'system';

/** Shape inserted into `moderation_logs` via {@link ModerationLogRepository.record}. */
export interface ModerationLogEntry {
  guildId?: string | null;
  eventType: ModerationEventType;
  severity?: ModerationSeverity;
  actorType?: ModerationActorType;
  actorId?: string | null;
  actorLabel?: string | null;
  targetUserId?: string | null;
  targetUsername?: string | null;
  channelId?: string | null;
  action?: string | null;
  reason?: string | null;
  aiReasoning?: string | null;
  aiRule?: string | null;
  metadata?: Record<string, unknown>;
}

/** Row shape as returned from `moderation_logs`. */
export interface ModerationLogRow {
  id: string;
  guild_id: string | null;
  event_type: string;
  severity: string;
  actor_type: string;
  actor_id: string | null;
  actor_label: string | null;
  target_user_id: string | null;
  target_username: string | null;
  channel_id: string | null;
  action: string | null;
  reason: string | null;
  ai_reasoning: string | null;
  ai_rule: string | null;
  metadata: Record<string, unknown>;
  created_at: Date;
}

/** Filter set accepted by {@link ModerationLogRepository.query}. */
export interface ModerationLogFilters {
  from?: Date;
  to?: Date;
  targetUserId?: string;
  channelId?: string;
  actorType?: ModerationActorType;
  eventType?: ModerationEventType;
  severity?: ModerationSeverity;
  search?: string;
  limit?: number;
  offset?: number;
}

export interface ModerationLogPage {
  rows: ModerationLogRow[];
  total: number;
}

export interface ModerationLogStats {
  total: number;
  byType: Record<string, number>;
  bySeverity: Record<string, number>;
  byActorType: Record<string, number>;
  daily: Array<{ day: string; count: number }>;
  topTargets: Array<{ userId: string; username: string | null; count: number }>;
}

// ── Reaction roles (issue #24, migration 006) ────────────────────────────────

/** Row shape as returned from `reaction_roles`. */
export interface ReactionRoleRow {
  id: number;
  guild_id: string;
  channel_id: string;
  message_id: string;
  emoji_key: string;
  emoji_display: string;
  /** Role granted by the reaction; null for a command binding. */
  role_id: string | null;
  /** Command whose reply is DMed to the reacting member; null for a role binding. */
  command: string | null;
  created_by: string;
  created_at: Date;
}

/** Shape inserted into `reaction_roles`. */
export type ReactionRoleInput = Omit<ReactionRoleRow, 'id' | 'created_at'>;

export interface RateLimitCheckResult {
  allowed: boolean;
  remaining: number;
  resetAt: Date;
  current: number;
}
