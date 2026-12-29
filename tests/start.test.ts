import fs from 'node:fs';
import {
  Client,
  Events,
  GatewayIntentBits,
  IntentsBitField,
  Partials,
  REST,
  Routes,
} from 'discord.js';
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';

// index.ts starts the bot when it is loaded. What that reaches for outside of
// the process is replaced: Discord, the database, the two ports, the two jobs
// and the process itself. The client and the servers are real, up to the call
// that would connect or listen.
vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
// The settings of whoever runs the tests are none of theirs.
vi.mock('dotenv/config', () => ({}));

/** The files of a folder of src, without their ending. */
const filesOf = (folder: string) =>
  fs
    .readdirSync(new URL(`../src/${folder}/`, import.meta.url))
    .map((file) => file.replace(/\.ts$/, ''));

const guild = { id: 'guild-1' };
/** What the bot has done, in the order it did it. */
let done: string[];
const does = (what: string) => async () => void done.push(what);
/** What it wants to do when the process is told something. */
let onProcess: Map<string, (value?: unknown) => unknown>;
const exit = vi.fn();
const login = vi.fn();
const register = vi.fn();
let signIn: MockInstance<Client['login']>;
let client: Client;

/** The bot's modules, new for every start, with their ways out of the process closed. */
async function prepare() {
  vi.resetModules();
  const { default: config } = await import('../src/config/config.js');
  const { default: logger } = await import('../src/utils/logger.js');
  const { default: db } = await import('../src/db/connection.js');
  const { default: HealthCheckServer } = await import('../src/api/server.js');
  const { default: DashboardServer } = await import('../src/api/dashboard/server.js');
  const { default: cleanup } = await import('../src/jobs/database-cleanup.js');
  const { default: mutes } = await import('../src/jobs/mute-reconciliation.js');
  const { default: reactionRoles } = await import('../src/utils/reaction-role-manager.js');
  const staffLog = await import('../src/utils/admin-log.js');
  const welcome = await import('../src/utils/welcome-dm.js');
  const rules = await import('../src/slashcommands/rules.js');

  vi.clearAllMocks();
  Object.assign(config.config.discord, {
    token: 'the token',
    clientId: 'client-1',
    serverId: guild.id,
  });
  config.config.n8n.workflowUrl = 'https://n8n.example.com/webhook';
  Object.assign(config.config.dashboard, {
    enabled: false,
    oauthClientSecret: 'client secret',
    sessionSecret: 'a secret of more than thirty-two characters',
  });

  return {
    config: config.config,
    logger: vi.mocked(logger),
    db: {
      initialize: vi.spyOn(db, 'initialize').mockImplementation(does('database')),
      close: vi.spyOn(db, 'close').mockImplementation(does('database closed')),
      onReconnect: vi.spyOn(db, 'onReconnect').mockReturnValue(undefined),
    },
    health: {
      start: vi.spyOn(HealthCheckServer.prototype, 'start').mockImplementation(does('health')),
      stop: vi.spyOn(HealthCheckServer.prototype, 'stop').mockImplementation(does('health closed')),
    },
    dashboard: {
      start: vi.spyOn(DashboardServer.prototype, 'start').mockImplementation(does('dashboard')),
      stop: vi
        .spyOn(DashboardServer.prototype, 'stop')
        .mockImplementation(does('dashboard closed')),
    },
    cleanup: {
      start: vi.spyOn(cleanup, 'start').mockImplementation(does('cleanup')),
      stop: vi.spyOn(cleanup, 'stop').mockImplementation(does('cleanup stopped')),
    },
    mutes: {
      start: vi.spyOn(mutes, 'start').mockImplementation(does('mutes')),
      stop: vi.spyOn(mutes, 'stop').mockImplementation(does('mutes stopped')),
    },
    loadReactionRoles: vi
      .spyOn(reactionRoles, 'load')
      .mockImplementation(does('reaction roles')),
    checks: [
      vi.spyOn(staffLog, 'checkStaffLogSetup').mockResolvedValue(undefined),
      vi.spyOn(welcome, 'checkWelcomeDmSetup').mockReturnValue(undefined),
    ],
    checkRulesText: vi.spyOn(rules, 'checkRulesText').mockReturnValue(undefined),
  };
}

let bot: Awaited<ReturnType<typeof prepare>>;

/** Loads index.ts, and waits until the bot has signed in or given up. */
async function start() {
  await import('../src/index.js');
  await vi.waitFor(() => expect(login.mock.calls.length + exit.mock.calls.length).toBeGreaterThan(0));
  client = signIn.mock.contexts[0] as Client;
  client?.guilds.cache.set(guild.id, guild as never);
}

/** Has Discord let the bot in, as it does some time after the login. */
function letIn() {
  Object.assign(client, { user: { tag: 'bot', setPresence: vi.fn(), setActivity: vi.fn() } });
  client.emit(Events.ClientReady, client as Client<true>);
}

beforeEach(async () => {
  done = [];
  onProcess = new Map();
  bot = await prepare();
  // Only from here on: the status the bot shows changes by a timer.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  vi.spyOn(process, 'on').mockImplementation(((what: string, then: () => void) => {
    onProcess.set(what, then);
    return process;
  }) as never);
  vi.spyOn(process, 'exit').mockImplementation(exit as never);
  login.mockImplementation(does('signed in'));
  signIn = vi.spyOn(Client.prototype, 'login').mockImplementation(login);
  vi.spyOn(Client.prototype, 'destroy').mockImplementation(does('discord closed'));
  register.mockImplementation(does('commands'));
  vi.spyOn(REST.prototype, 'put').mockImplementation(register);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe('a start', () => {
  it('takes one step after the other, and Discord last', async () => {
    await start();

    expect(done).toEqual(['database', 'health', 'cleanup', 'commands', 'signed in']);
    expect(login).toHaveBeenCalledExactlyOnceWith('the token');
    expect(exit).not.toHaveBeenCalled();
    expect(bot.logger.error).not.toHaveBeenCalled();
  });

  it('tells Discord of every command there is a file for', async () => {
    await start();

    const [route, { body }] = register.mock.lastCall as [string, { body: { name: string }[] }];
    const commands = filesOf('slashcommands').filter((file) => file !== 'shared');
    expect(route).toBe(Routes.applicationCommands('client-1'));
    expect(body.map(({ name }) => name).sort()).toEqual(commands.sort());
    // What is told to Discord can be run, too.
    expect([...client.commands.keys()].sort()).toEqual(commands.sort());
    for (const [name, command] of client.commands) expect(command.data.name).toBe(name);
  });

  it('listens to every event there is a file for', async () => {
    const events = await Promise.all(
      filesOf('events').map(async (file) => (await import(`../src/events/${file}.ts`)).default)
    );
    for (const event of events) vi.spyOn(event, 'execute').mockReturnValue(undefined);
    await start();

    for (const event of events) {
      client.emit(event.name, 'one', 'two');
      client.emit(event.name, 'one', 'two');

      expect(event.execute, event.name).toHaveBeenCalledTimes(event.once ? 1 : 2);
      expect(event.execute).toHaveBeenLastCalledWith('one', 'two');
    }
  });

  it('asks Discord for what its features need', async () => {
    await start();

    const needed = new IntentsBitField([
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers, // the welcome DM, who joins and who leaves
      GatewayIntentBits.GuildMessages, // AI moderation
      GatewayIntentBits.DirectMessages, // the assistant
      GatewayIntentBits.MessageContent, // both of these
      GatewayIntentBits.GuildModeration, // the audit log
      GatewayIntentBits.GuildMessageReactions, // reaction roles
    ]);
    expect(client.options.intents.toArray()).toEqual(needed.toArray());
    // Without these, discord.js keeps to itself what it has not cached.
    expect([...(client.options.partials ?? [])].sort()).toEqual(
      [
        Partials.Channel,
        Partials.Message,
        Partials.Reaction,
        Partials.User,
        Partials.GuildMember,
      ].sort()
    );
  });

  it('has no text of its own ping everybody or a role', async () => {
    await start();

    expect(client.options.allowedMentions).toEqual({ parse: ['users'], repliedUser: true });
  });

  it('ends at once when a setting is missing that it needs', async () => {
    bot.config.discord.token = '';
    // The real one does not come back.
    exit.mockImplementation(() => {
      throw new Error('gone');
    });

    await expect(import('../src/index.js')).rejects.toThrow('gone');

    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(done).toEqual([]);
  });

  it('goes on when Discord does not take the commands', async () => {
    register.mockRejectedValue(new Error('Invalid Form Body'));

    await start();

    expect(bot.logger.error).toHaveBeenCalledExactlyOnceWith('Error registering commands', {
      error: 'Invalid Form Body',
    });
    expect(done).toContain('signed in');
  });

  it.each([
    ['Discord does not let it in', () => login.mockRejectedValue(new Error('An invalid token'))],
    ['its port is taken', () => bot.health.start.mockRejectedValue(new Error('An invalid token'))],
  ])('ends when %s', async (_title, change) => {
    change();

    await start();
    await vi.waitFor(() => expect(exit).toHaveBeenCalledExactlyOnceWith(1));

    expect(bot.logger.error).toHaveBeenCalledWith('Failed to start bot', {
      error: 'An invalid token',
    });
  });
});

describe('the bot that was let in', () => {
  it('begins with what needs Discord, and not before', async () => {
    await start();
    expect(bot.mutes.start).not.toHaveBeenCalled();
    expect(bot.loadReactionRoles).not.toHaveBeenCalled();

    letIn();

    expect(bot.mutes.start).toHaveBeenCalledExactlyOnceWith(client);
    expect(bot.loadReactionRoles).toHaveBeenCalledExactlyOnceWith(client);
    for (const check of bot.checks) expect(check).toHaveBeenCalledExactlyOnceWith(guild);
    expect(bot.checkRulesText).toHaveBeenCalledTimes(1);
  });

  it('has nothing to check on a server it is not in', async () => {
    await start();
    client.guilds.cache.clear();

    letIn();

    for (const check of bot.checks) expect(check).not.toHaveBeenCalled();
    expect(bot.checkRulesText).toHaveBeenCalledTimes(1);
    expect(bot.loadReactionRoles).toHaveBeenCalledTimes(1);
  });

  it('reads the reaction roles again once the database is there', async () => {
    await start();
    letIn();

    const [again] = bot.db.onReconnect.mock.lastCall as [() => void];
    again();

    expect(bot.loadReactionRoles).toHaveBeenCalledTimes(2);
    expect(bot.loadReactionRoles).toHaveBeenLastCalledWith(client);
  });

  it('goes on without the reaction roles it could not read', async () => {
    bot.loadReactionRoles.mockRejectedValue(new Error('no such table'));
    await start();

    letIn();

    await vi.waitFor(() =>
      expect(bot.logger.error).toHaveBeenCalledExactlyOnceWith('Failed to load reaction roles', {
        error: 'no such table',
      })
    );
    expect(exit).not.toHaveBeenCalled();
  });

  it.each([true, false])('has a dashboard when it is switched on: %s', async (enabled) => {
    bot.config.dashboard.enabled = enabled;
    await start();
    expect(bot.dashboard.start).not.toHaveBeenCalled();

    letIn();

    expect(bot.dashboard.start).toHaveBeenCalledTimes(enabled ? 1 : 0);
  });

  it('goes on without a dashboard whose port is taken', async () => {
    bot.config.dashboard.enabled = true;
    bot.dashboard.start.mockRejectedValue(new Error('EADDRINUSE'));
    await start();
    letIn();

    await vi.waitFor(() =>
      expect(bot.logger.error).toHaveBeenCalledExactlyOnceWith('Failed to start dashboard server', {
        error: 'EADDRINUSE',
      })
    );
    expect(exit).not.toHaveBeenCalled();

    // One that never ran is not stopped either.
    await onProcess.get('SIGTERM')?.();
    expect(bot.dashboard.stop).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledExactlyOnceWith(0);
  });
});

describe.each(['SIGINT', 'SIGTERM'])('a stop by %s', (signal) => {
  it('closes everything that was opened, and the process last', async () => {
    bot.config.dashboard.enabled = true;
    exit.mockImplementation(() => done.push('gone'));
    await start();
    letIn();
    done = [];

    await onProcess.get(signal)?.();

    expect(done).toEqual([
      'cleanup stopped',
      'mutes stopped',
      'health closed',
      'dashboard closed',
      'database closed',
      'discord closed',
      'gone',
    ]);
    expect(exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('works while the bot still waits for its database', async () => {
    bot.db.initialize.mockReturnValue(new Promise(() => {}));
    await import('../src/index.js');

    await onProcess.get(signal)?.();

    expect(bot.health.stop).not.toHaveBeenCalled();
    expect(done).toEqual([
      'cleanup stopped',
      'mutes stopped',
      'database closed',
      'discord closed',
    ]);
    expect(exit).toHaveBeenCalledExactlyOnceWith(0);
  });
});

describe('an error nobody caught', () => {
  const VALUES: [string, unknown, string][] = [
    ['an error', new Error('lost'), 'lost'],
    ['something else', 'lost', 'lost'],
    ['nothing', undefined, 'undefined'],
  ];

  it.each(VALUES)('in a promise, %s, is written down and no more', async (_title, value, error) => {
    await start();

    onProcess.get('unhandledRejection')?.(value);

    expect(bot.logger.error).toHaveBeenCalledExactlyOnceWith('Unhandled promise rejection', {
      error,
      stack: expect.stringContaining('Error: '),
    });
    expect(exit).not.toHaveBeenCalled();
  });

  it.each(VALUES)('anywhere else, %s, ends the bot', async (_title, value, error) => {
    await start();

    onProcess.get('uncaughtException')?.(value);

    expect(bot.logger.error).toHaveBeenCalledExactlyOnceWith('Uncaught exception', {
      error,
      stack: expect.stringContaining('Error: '),
    });
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });
});

it('writes down what discord.js has to say, and of its details only the connection', async () => {
  await start();

  client.emit(Events.Warn, 'careful');
  client.emit(Events.Debug, '[WS => Shard 0] Heartbeat acknowledged');
  client.emit(Events.Debug, '[WS => Shard 0] Session Limit Information');
  client.emit(Events.Debug, 'Provided token: ab.cd.***');

  expect(bot.logger.warn).toHaveBeenCalledExactlyOnceWith('Discord client warning', {
    info: 'careful',
  });
  expect(bot.logger.debug.mock.calls).toEqual([
    ['[WS => Shard 0] Heartbeat acknowledged'],
    ['[WS => Shard 0] Session Limit Information'],
  ]);
});
