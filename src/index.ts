import 'dotenv/config';

import {
  Client,
  GatewayIntentBits,
  Collection,
  REST,
  Routes,
  Partials,
  Events,
} from 'discord.js';
import logger from './utils/logger.js';
import configManager from './config/config.js';
import db from './db/connection.js';
import HealthCheckServer from './api/server.js';
import DashboardServer from './api/dashboard/server.js';
import cleanupJob from './jobs/database-cleanup.js';
import muteReconciliationJob from './jobs/mute-reconciliation.js';
import reactionRoles from './utils/reaction-role-manager.js';
import { checkStaffLogSetup } from './utils/admin-log.js';
import { checkWelcomeDmSetup } from './utils/welcome-dm.js';
import type { SlashCommand } from './types/discord.js';

// Import events
import errorEvent from './events/error.js';
import readyEvent from './events/ready.js';
import interactionCreateEvent from './events/interactionCreate.js';
import messageCreateEvent from './events/messageCreate.js';
import messageDeleteEvent from './events/messageDelete.js';
import messageDeleteBulkEvent from './events/messageDeleteBulk.js';
import messageReactionAddEvent from './events/messageReactionAdd.js';
import messageReactionRemoveEvent from './events/messageReactionRemove.js';
import guildRoleDeleteEvent from './events/guildRoleDelete.js';
import guildMemberAddEvent from './events/guildMemberAdd.js';
import guildMemberRemoveEvent from './events/guildMemberRemove.js';
import guildAuditLogEntryCreateEvent from './events/guildAuditLogEntryCreate.js';
import guildAvailableEvent from './events/guildAvailable.js';

// Import slash commands
import banCommand from './slashcommands/ban.js';
import kickCommand from './slashcommands/kick.js';
import muteCommand from './slashcommands/mute.js';
import unmuteCommand from './slashcommands/unmute.js';
import unbanCommand from './slashcommands/unban.js';
import warnCommand from './slashcommands/warn.js';
import helpCommand from './slashcommands/help.js';
import rulesCommand, { checkRulesText } from './slashcommands/rules.js';
import codeCommand from './slashcommands/code.js';
import flushmemoryCommand from './slashcommands/flushmemory.js';
import warningsCommand from './slashcommands/warnings.js';
import statsCommand from './slashcommands/stats.js';
import flushdbCommand from './slashcommands/flushdb.js';
import reactionroleCommand from './slashcommands/reactionrole.js';

// Validate configuration
if (!configManager.validateRequiredConfig()) {
  logger.error('❌ Configuration validation failed');
  process.exit(1);
}

// Initialize client
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.DirectMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildModeration,
    GatewayIntentBits.GuildMessageReactions,
  ],
  partials: [
    Partials.Channel, // Required for DM support
    Partials.Message, // Required for uncached messages
    Partials.Reaction, // Reaction roles on messages sent before the last restart
    Partials.User,
    // Departures of members not cached yet: before the member list is loaded
    // (events/guildAvailable.ts), or when loading it failed
    Partials.GuildMember,
  ],
  // The texts come from the locale files and the operator's settings, and may
  // name @everyone, @here or a role. Only users, and the author of a message
  // the bot replies to, can be pinged.
  allowedMentions: { parse: ['users'], repliedUser: true },
});

client.commands = new Collection<string, SlashCommand>();

// Register slash commands statically (no dynamic require)
const slashCommands: SlashCommand[] = [
  banCommand,
  kickCommand,
  muteCommand,
  unmuteCommand,
  unbanCommand,
  warnCommand,
  helpCommand,
  rulesCommand,
  codeCommand,
  flushmemoryCommand,
  warningsCommand,
  statsCommand,
  flushdbCommand,
  reactionroleCommand,
];

const commandsJson: unknown[] = [];
for (const command of slashCommands) {
  client.commands.set(command.data.name, command);
  commandsJson.push(command.data.toJSON());
  logger.info(`Loaded command: ${command.data.name}`);
}

// Register events statically
const events = [
  errorEvent,
  readyEvent,
  interactionCreateEvent,
  messageCreateEvent,
  messageDeleteEvent,
  messageDeleteBulkEvent,
  messageReactionAddEvent,
  messageReactionRemoveEvent,
  guildRoleDeleteEvent,
  guildMemberAddEvent,
  guildMemberRemoveEvent,
  guildAuditLogEntryCreateEvent,
  guildAvailableEvent,
];

for (const event of events) {
  if (event.once) {
    client.once(event.name, (...args: unknown[]) => event.execute(...args));
  } else {
    client.on(event.name, (...args: unknown[]) => event.execute(...args));
  }
  logger.info(`Loaded event: ${event.name}`);
}

// Register slash commands with Discord API
async function registerCommands(): Promise<void> {
  try {
    logger.info('Registering slash commands...');

    const rest = new REST().setToken(configManager.config.discord.token);

    await rest.put(
      Routes.applicationCommands(configManager.config.discord.clientId),
      { body: commandsJson }
    );

    logger.info(
      `✅ Successfully registered ${commandsJson.length} slash commands`
    );
  } catch (error) {
    logger.error('Error registering commands', {
      error: (error as Error).message,
    });
  }
}

// Server references for graceful shutdown
let healthServer: HealthCheckServer | null = null;
let dashboardServer: DashboardServer | null = null;

// Login to Discord
async function start(): Promise<void> {
  try {
    logger.info('🤖 Starting Discord bot...');

    // Initialize database connection
    logger.info('Connecting to database...');
    await db.initialize();

    // Start health check server
    const healthPort = configManager.config.health.port;
    healthServer = new HealthCheckServer(healthPort);
    await healthServer.start();

    // Start database cleanup job
    cleanupJob.start();

    // Start mute reconciliation after the client is ready so guild + member
    // lookups succeed on the first run (handles restart-resilience of mutes
    // applied by the escalation ladder before the previous shutdown).
    client.once(Events.ClientReady, () => {
      muteReconciliationJob.start(client);

      const guild = client.guilds.cache.get(configManager.config.discord.serverId);
      if (guild) {
        void checkStaffLogSetup(guild);
        checkWelcomeDmSetup(guild);
      }
      checkRulesText();

      // Reaction roles (issue #24): load the bindings and drop those whose
      // message or role was deleted while the bot was offline.
      const loadReactionRoles = (): void => {
        reactionRoles.load(client).catch((error: Error) => {
          logger.error('Failed to load reaction roles', { error: error.message });
        });
      };
      loadReactionRoles();
      // The bindings are read once; after a start without a database they would
      // stay empty until the next restart.
      db.onReconnect(loadReactionRoles);

      // Start the logging dashboard (issue #18) once the client is ready — it
      // reuses the client for RBAC and live ban/mute lookups. Opt-in.
      if (configManager.config.dashboard.enabled) {
        dashboardServer = new DashboardServer(client);
        dashboardServer.start().catch((error: Error) => {
          logger.error('Failed to start dashboard server', {
            error: error.message,
          });
          dashboardServer = null;
        });
      }
    });

    await registerCommands();
    await client.login(configManager.config.discord.token);
  } catch (error) {
    logger.error('Failed to start bot', {
      error: (error as Error).message,
    });
    process.exit(1);
  }
}

// Graceful shutdown
process.on('SIGINT', async () => {
  logger.info('Shutting down bot...');

  // Stop background jobs
  cleanupJob.stop();
  muteReconciliationJob.stop();

  // Stop HTTP servers
  if (healthServer) await healthServer.stop();
  if (dashboardServer) await dashboardServer.stop();

  // Close database connection
  await db.close();

  // Destroy Discord client
  await client.destroy();

  process.exit(0);
});

process.on('SIGTERM', async () => {
  logger.info('Received SIGTERM, shutting down...');

  cleanupJob.stop();
  muteReconciliationJob.stop();
  if (healthServer) await healthServer.stop();
  if (dashboardServer) await dashboardServer.stop();
  await db.close();
  await client.destroy();

  process.exit(0);
});

// Error handlers
process.on('unhandledRejection', (reason: unknown) => {
  const error = reason instanceof Error ? reason : new Error(String(reason));
  logger.error('Unhandled promise rejection', {
    error: error.message,
    stack: error.stack,
  });
});

process.on('uncaughtException', (error: unknown) => {
  const err = error instanceof Error ? error : new Error(String(error));
  logger.error('Uncaught exception', {
    error: err.message,
    stack: err.stack,
  });
  process.exit(1);
});

// Discord.js warnings
client.on('warn', (info: string) => {
  logger.warn('Discord client warning', { info });
});

client.on('debug', (info: string) => {
  // Only log important debug info
  if (info.includes('Heartbeat') || info.includes('Session')) {
    logger.debug(info);
  }
});

start();
