import fs from 'node:fs';
import { parse } from 'dotenv';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import en from '../src/locales/en.json' with { type: 'json' };
import type { BotConfig } from '../src/types/config.js';

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** .env.example, the way dotenv reads it. */
const EXAMPLE = parse(fs.readFileSync(new URL('../.env.example', import.meta.url), 'utf8'));

/** The settings of a bot that is started with these variables and no others. */
async function settings(variables: Record<string, string> = {}) {
  for (const name of Object.keys(EXAMPLE)) vi.stubEnv(name, undefined);
  for (const [name, value] of Object.entries(variables)) vi.stubEnv(name, value);
  vi.resetModules();
  const { default: configManager } = await import('../src/config/config.js');
  const { default: logger } = await import('../src/utils/logger.js');
  return { config: configManager.config, configManager, logger: vi.mocked(logger) };
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllEnvs());

describe('the settings', () => {
  it('are the ones .env.example shows when nothing is set', async () => {
    const { config: bare } = await settings();
    const { config: example } = await settings(EXAMPLE);

    // What there is no default for: everybody has their own.
    expect(example).toEqual({
      ...bare,
      discord: {
        token: 'your_discord_bot_token_here',
        clientId: 'your_client_id_here',
        serverId: 'your_server_id_for_ai_assistant',
      },
      n8n: {
        workflowUrl: 'https://your-n8n-instance.com/webhook/workflow',
        apiKey: 'replace_with_a_random_secret',
      },
      moderation: {
        ...bare.moderation,
        allowedRoles: ['role_id_1', 'role_id_2', 'role_id_3'],
        rulesText: expect.stringContaining('No spam'),
      },
      database: { ...bare.database, password: 'your_secure_password_here' },
    } satisfies BotConfig);
  });

  it('are empty, not made up, where there is no default', async () => {
    const { config } = await settings();

    expect(config.discord).toEqual({ token: '', clientId: '', serverId: '' });
    expect(config.n8n).toEqual({ workflowUrl: '', apiKey: '' });
    expect(config.database.password).toBeUndefined();
    expect(config.dashboard).toMatchObject({
      enabled: false,
      oauthClientSecret: '',
      sessionSecret: '',
      allowedRoles: [],
      cookieSecure: false,
    });
    expect(config.moderation).toMatchObject({
      allowedRoles: [],
      modLogChannelId: undefined,
      aiMode: 'off',
      aiModerationUrl: '',
      includeChannels: [],
      exemptRoles: [],
      rulesText: '',
    });
    expect(config.bot).toEqual({
      // The bot has words of its own for these two.
      mentionResponse: en.bot.mentionResponse,
      restrictedResponse: en.bot.restrictedResponse,
      rulesText: '',
      welcomeDmText: '',
    });
  });

  it('are taken from the variables, each from its own', async () => {
    const { config } = await settings({
      DISCORD_TOKEN: 'token',
      DISCORD_CLIENT_ID: 'client',
      DISCORD_SERVER_ID: 'server',
      N8N_WORKFLOW_URL: 'https://n8n/assistant',
      N8N_API_KEY: 'key',
      HARDCODED_MENTION_RESPONSE: 'mention',
      RESTRICTED_RESPONSE: 'restricted',
      RULES_TEXT: 'rules',
      WELCOME_DM_TEXT: 'welcome',
      ALLOWED_ROLES_FOR_AI: 'ai-1, ai-2',
      MOD_LOG_CHANNEL_ID: 'mod-log',
      AI_MODERATION_MODE: 'shadow',
      N8N_MODERATION_WORKFLOW_URL: 'https://n8n/moderation',
      AI_MOD_INCLUDE_CHANNELS: 'channel-1',
      AI_MOD_EXEMPT_ROLES: 'exempt-1',
      AI_MOD_MUTE_THRESHOLD: '4',
      AI_MOD_BAN_THRESHOLD: '50',
      AI_MOD_MAX_CONCURRENT: '8',
      MOD_RULES_TEXT: 'rules for the model',
      LOG_LEVEL: 'debug',
      DB_HOST: 'db',
      DB_PORT: '6543',
      DB_NAME: 'bot',
      DB_USER: 'someone',
      DB_PASSWORD: 'word',
      DB_SSL: 'true',
      DB_MAX_CONNECTIONS: '20',
      DB_IDLE_TIMEOUT: '1000',
      DB_CONNECTION_TIMEOUT: '2000',
      HEALTH_CHECK_PORT: '3100',
      DASHBOARD_ENABLED: 'true',
      DASHBOARD_PORT: '3200',
      DISCORD_CLIENT_SECRET: 'client secret',
      DASHBOARD_OAUTH_REDIRECT_URI: 'https://dash/callback',
      DASHBOARD_PUBLIC_BASE_URL: 'https://dash',
      DASHBOARD_SESSION_SECRET: 'session secret',
      DASHBOARD_ALLOWED_ROLES: 'dash-1',
      DASHBOARD_COOKIE_SECURE: 'true',
      DASHBOARD_SESSION_TTL_SECONDS: '600',
    });

    expect(config).toEqual({
      discord: { token: 'token', clientId: 'client', serverId: 'server' },
      n8n: { workflowUrl: 'https://n8n/assistant', apiKey: 'key' },
      bot: {
        mentionResponse: 'mention',
        restrictedResponse: 'restricted',
        rulesText: 'rules',
        welcomeDmText: 'welcome',
      },
      moderation: {
        allowedRoles: ['ai-1', 'ai-2'],
        modLogChannelId: 'mod-log',
        aiMode: 'shadow',
        aiModerationUrl: 'https://n8n/moderation',
        includeChannels: ['channel-1'],
        exemptRoles: ['exempt-1'],
        warnMuteThreshold: 4,
        warnBanThreshold: 50,
        maxConcurrent: 8,
        rulesText: 'rules for the model',
      },
      logging: { level: 'debug' },
      database: {
        host: 'db',
        port: 6543,
        name: 'bot',
        user: 'someone',
        password: 'word',
        ssl: true,
        maxConnections: 20,
        idleTimeoutMs: 1000,
        connectionTimeoutMs: 2000,
      },
      health: { port: 3100 },
      dashboard: {
        enabled: true,
        port: 3200,
        oauthClientSecret: 'client secret',
        oauthRedirectUri: 'https://dash/callback',
        publicBaseUrl: 'https://dash',
        sessionSecret: 'session secret',
        allowedRoles: ['dash-1'],
        cookieSecure: true,
        sessionTtlSeconds: 600,
      },
    } satisfies BotConfig);
  });

  it.each(['TRUE', '1', 'yes', ''])('switch nothing on by %j', async (value) => {
    const { config } = await settings({
      DB_SSL: value,
      DASHBOARD_ENABLED: value,
      DASHBOARD_COOKIE_SECURE: value,
    });

    expect(config.database.ssl).toBe(false);
    expect(config.dashboard).toMatchObject({ enabled: false, cookieSecure: false });
  });

  it.each(['0', '-1', 'many', ''])('do not take %j for a number of warnings', async (value) => {
    const { config } = await settings({
      AI_MOD_MUTE_THRESHOLD: value,
      AI_MOD_BAN_THRESHOLD: value,
      AI_MOD_MAX_CONCURRENT: value,
      DASHBOARD_SESSION_TTL_SECONDS: value,
    });

    // A threshold of nought would ban on the first warning.
    expect(config.moderation).toMatchObject({
      warnMuteThreshold: 3,
      warnBanThreshold: 100,
      maxConcurrent: 2,
    });
    expect(config.dashboard.sessionTtlSeconds).toBe(12 * 60 * 60);
  });

  it('take a list apart at its commas, whatever stands around them', async () => {
    const { config } = await settings({ ALLOWED_ROLES_FOR_AI: ' a ,b,, c,' });

    expect(config.moderation.allowedRoles).toEqual(['a', 'b', 'c']);
  });
});

describe('the mode of the AI moderation', () => {
  it.each([
    ['off', 'off'],
    ['shadow', 'shadow'],
    ['enforce', 'enforce'],
    ['Shadow', 'shadow'],
    ['ENFORCE', 'enforce'],
    ['', 'off'],
  ])('%j is %s', async (value, mode) => {
    const { config, logger } = await settings({ AI_MODERATION_MODE: value });

    expect(config.moderation.aiMode).toBe(mode);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('is off for a word it does not know, and says so', async () => {
    const { config, logger } = await settings({ AI_MODERATION_MODE: 'on' });

    expect(config.moderation.aiMode).toBe('off');
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      'Unknown AI_MODERATION_MODE="on" — treating as "off"'
    );
  });
});

describe('what the bot does not start without', () => {
  const NEEDED = {
    DISCORD_TOKEN: 'token',
    DISCORD_CLIENT_ID: 'client',
    DISCORD_SERVER_ID: 'server',
    N8N_WORKFLOW_URL: 'https://n8n/assistant',
  };
  const DASHBOARD = {
    ...NEEDED,
    DASHBOARD_ENABLED: 'true',
    DISCORD_CLIENT_SECRET: 'client secret',
    DASHBOARD_SESSION_SECRET: 'x'.repeat(32),
  };

  it('are these four settings and no others', async () => {
    const { configManager, logger } = await settings(NEEDED);

    expect(configManager.validateRequiredConfig()).toBe(true);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it.each([
    ['DISCORD_TOKEN', 'discord.token'],
    ['DISCORD_CLIENT_ID', 'discord.clientId'],
    ['DISCORD_SERVER_ID', 'discord.serverId'],
    ['N8N_WORKFLOW_URL', 'n8n.workflowUrl'],
  ])('is %s, which is named when it is missing', async (variable, name) => {
    const { configManager, logger } = await settings({ ...NEEDED, [variable]: '' });

    expect(configManager.validateRequiredConfig()).toBe(false);
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(`Missing required configuration: ${name}`);
  });

  it('is a dashboard with its secrets, once it is switched on', async () => {
    const { configManager, logger } = await settings(DASHBOARD);

    expect(configManager.validateRequiredConfig()).toBe(true);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it.each([
    ['DISCORD_CLIENT_SECRET', ''],
    ['DASHBOARD_SESSION_SECRET', ''],
    ['DASHBOARD_SESSION_SECRET', 'x'.repeat(31)],
  ])('is a dashboard whose %s is "%s"', async (variable, value) => {
    const { configManager, logger } = await settings({ ...DASHBOARD, [variable]: value });

    expect(configManager.validateRequiredConfig()).toBe(false);
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(variable));
  });

  it.each([
    ['clientId', 'DISCORD_CLIENT_ID'],
    ['oauthRedirectUri', 'DASHBOARD_OAUTH_REDIRECT_URI'],
  ])('is a dashboard that does not know its %s', async (name, variable) => {
    const { config, configManager, logger } = await settings(DASHBOARD);
    Object.assign(name === 'clientId' ? config.discord : config.dashboard, { [name]: '' });

    expect(configManager.validateDashboardConfig()).toBe(false);
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(variable));
  });
});
