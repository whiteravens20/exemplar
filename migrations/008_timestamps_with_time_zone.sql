-- Migration: 008 - Timestamps with a time zone
-- Description: The tables of migrations 001 to 004 kept their times as
-- TIMESTAMP, which has no zone. NOW() was stored in the zone of the database
-- and read back in the zone of the bot, so where the two differ a warning
-- looked issued and expired hours off, and the mute that lasts as long as it
-- ended at the wrong time. TIMESTAMPTZ is the same moment everywhere.
--
-- The times already stored are taken as the zone of the database, in which
-- NOW() wrote them. With the bot and the database in one zone, as under Docker
-- Compose, none of them changes.

ALTER TABLE users
  ALTER COLUMN created_at TYPE TIMESTAMPTZ,
  ALTER COLUMN updated_at TYPE TIMESTAMPTZ;

ALTER TABLE conversations
  ALTER COLUMN timestamp TYPE TIMESTAMPTZ;

ALTER TABLE rate_limits
  ALTER COLUMN updated_at TYPE TIMESTAMPTZ;

ALTER TABLE warnings
  ALTER COLUMN issued_at TYPE TIMESTAMPTZ,
  ALTER COLUMN expires_at TYPE TIMESTAMPTZ;

ALTER TABLE message_stats
  ALTER COLUMN timestamp TYPE TIMESTAMPTZ;

ALTER TABLE command_usage
  ALTER COLUMN executed_at TYPE TIMESTAMPTZ;

ALTER TABLE ai_mod_active_mutes
  ALTER COLUMN applied_at TYPE TIMESTAMPTZ,
  ALTER COLUMN expires_at TYPE TIMESTAMPTZ;

-- Both return such a time, and the type a function returns cannot be replaced.
DROP FUNCTION IF EXISTS get_user_context(VARCHAR, INTEGER);
CREATE FUNCTION get_user_context(
  p_discord_id VARCHAR(20),
  p_limit INTEGER DEFAULT 20
)
RETURNS TABLE (
  user_message TEXT,
  ai_response TEXT,
  "timestamp" TIMESTAMPTZ
) AS $$
BEGIN
  RETURN QUERY
  SELECT
    c.user_message,
    c.ai_response,
    c.timestamp
  FROM conversations c
  JOIN users u ON u.id = c.user_id
  WHERE u.discord_id = p_discord_id
    AND c.timestamp > NOW() - INTERVAL '24 hours'
  ORDER BY c.timestamp DESC
  LIMIT p_limit;
END;
$$ LANGUAGE plpgsql;

DROP FUNCTION IF EXISTS get_user_stats(VARCHAR, INTEGER);
CREATE FUNCTION get_user_stats(
  p_discord_id VARCHAR(20),
  p_days INTEGER DEFAULT 30
)
RETURNS TABLE (
  total_messages BIGINT,
  avg_response_time_ms NUMERIC,
  messages_by_type JSONB,
  commands_used JSONB,
  first_message TIMESTAMPTZ,
  last_message TIMESTAMPTZ
) AS $$
BEGIN
  RETURN QUERY
  WITH user_data AS (
    SELECT id FROM users WHERE discord_id = p_discord_id
  ),
  user_stats AS (
    SELECT * FROM message_stats
    WHERE user_id = (SELECT id FROM user_data)
      AND timestamp > NOW() - (p_days || ' days')::INTERVAL
  )
  SELECT
    COUNT(*)::BIGINT,
    ROUND(AVG(response_time_ms)::NUMERIC, 2),
    (SELECT jsonb_object_agg(message_type, cnt)
     FROM (SELECT message_type, COUNT(*) as cnt FROM user_stats GROUP BY message_type) t),
    (SELECT jsonb_agg(jsonb_build_object('command', command_name, 'count', cnt))
     FROM (
       SELECT command_name, COUNT(*) as cnt
       FROM command_usage
       WHERE user_id = (SELECT id FROM user_data)
         AND executed_at > NOW() - (p_days || ' days')::INTERVAL
       GROUP BY command_name
     ) c),
    MIN(timestamp),
    MAX(timestamp)
  FROM user_stats;
END;
$$ LANGUAGE plpgsql;
