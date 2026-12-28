import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Events, MessageFlags } from 'discord.js';

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../src/utils/i18n.js', () => ({
  t: vi.fn((key: string) => `translated:${key}`),
}));

import event from '../src/events/interactionCreate.js';
import logger from '../src/utils/logger.js';
import configManager from '../src/config/config.js';
import { t } from '../src/utils/i18n.js';

const MENTION_RESPONSE = 'Please DM me to use commands.';

function makeInteraction(
  overrides: Record<string, unknown> = {},
  commands: Map<string, unknown> = new Map()
) {
  return {
    commandName: 'ping',
    user: { id: 'u1' },
    guildId: 'g1',
    replied: false,
    deferred: false,
    isAutocomplete: vi.fn(() => false),
    isChatInputCommand: vi.fn(() => true),
    inGuild: vi.fn(() => false),
    reply: vi.fn().mockResolvedValue(undefined),
    followUp: vi.fn().mockResolvedValue(undefined),
    respond: vi.fn().mockResolvedValue(undefined),
    client: { commands },
    ...overrides,
  } as never;
}

let originalMentionResponse: string;

beforeEach(() => {
  vi.clearAllMocks();
  originalMentionResponse = configManager.config.bot.mentionResponse;
  configManager.config.bot.mentionResponse = MENTION_RESPONSE;
});

afterEach(() => {
  configManager.config.bot.mentionResponse = originalMentionResponse;
});

describe('interactionCreate event metadata', () => {
  it('registers for InteractionCreate', () => {
    expect(event.name).toBe(Events.InteractionCreate);
    expect(event.once).toBeFalsy();
  });
});

describe('routing interactions', () => {
  it('delegates autocomplete interactions to the command handler in DMs and returns early', async () => {
    const autocomplete = vi.fn().mockResolvedValue(undefined);
    const execute = vi.fn().mockResolvedValue(undefined);
    const commands = new Map([['ping', { autocomplete, execute }]]);
    const interaction = makeInteraction(
      {
        isAutocomplete: vi.fn(() => true),
        isChatInputCommand: vi.fn(() => true),
        inGuild: vi.fn(() => false),
      },
      commands
    );

    await event.execute(interaction);

    expect(autocomplete).toHaveBeenCalledTimes(1);
    expect(autocomplete).toHaveBeenCalledWith(interaction);
    expect(interaction.isChatInputCommand).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('ignores interactions that are not chat input commands', async () => {
    const get = vi.fn();
    const interaction = makeInteraction({
      isAutocomplete: vi.fn(() => false),
      isChatInputCommand: vi.fn(() => false),
      client: { commands: { get } },
    });

    await event.execute(interaction);

    expect(get).not.toHaveBeenCalled();
    expect(interaction.reply).not.toHaveBeenCalled();
    expect(interaction.followUp).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('logs a warning and returns when the command is not registered', async () => {
    const interaction = makeInteraction({ commandName: 'missing' }, new Map());

    await event.execute(interaction);

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith('Unknown command', { command: 'missing' });
    expect(interaction.inGuild).not.toHaveBeenCalled();
    expect(interaction.reply).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('replies with the ephemeral mention response instead of running the command in a guild', async () => {
    const execute = vi.fn().mockResolvedValue(undefined);
    const commands = new Map([['ping', { execute }]]);
    const interaction = makeInteraction(
      {
        inGuild: vi.fn(() => true),
        user: { id: 'u42' },
        guildId: 'g99',
      },
      commands
    );

    await event.execute(interaction);

    expect(interaction.reply).toHaveBeenCalledTimes(1);
    expect(interaction.reply).toHaveBeenCalledWith({
      content: MENTION_RESPONSE,
      flags: MessageFlags.Ephemeral,
    });
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith(
      'Slash command used in channel - returned mention response',
      {
        command: 'ping',
        userId: 'u42',
        guildId: 'g99',
      }
    );
    expect(execute).not.toHaveBeenCalled();
  });

  it('executes the command and logs execution when invoked in a DM', async () => {
    const execute = vi.fn().mockResolvedValue(undefined);
    const commands = new Map([['ping', { execute }]]);
    const interaction = makeInteraction(
      {
        inGuild: vi.fn(() => false),
        user: { id: 'u7' },
      },
      commands
    );

    await event.execute(interaction);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith(interaction);
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith('Command executed', {
      command: 'ping',
      userId: 'u7',
    });
    expect(logger.error).not.toHaveBeenCalled();
    expect(interaction.reply).not.toHaveBeenCalled();
    expect(interaction.followUp).not.toHaveBeenCalled();
  });
});

describe('command execution errors', () => {
  it('logs the error and calls followUp ephemerally when the interaction was already replied to', async () => {
    const execute = vi.fn().mockRejectedValue(new Error('boom'));
    const commands = new Map([['ping', { execute }]]);
    const interaction = makeInteraction(
      {
        inGuild: vi.fn(() => false),
        replied: true,
        deferred: false,
      },
      commands
    );

    await event.execute(interaction);

    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith('Command execution error', {
      command: 'ping',
      error: 'boom',
    });
    expect(t).toHaveBeenCalledWith('errors.commandFailed');
    expect(interaction.followUp).toHaveBeenCalledTimes(1);
    expect(interaction.followUp).toHaveBeenCalledWith({
      content: 'translated:errors.commandFailed',
      flags: MessageFlags.Ephemeral,
    });
    expect(interaction.reply).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('logs the error and calls followUp ephemerally when the interaction was deferred', async () => {
    const execute = vi.fn().mockRejectedValue(new Error('timeout'));
    const commands = new Map([['ping', { execute }]]);
    const interaction = makeInteraction(
      {
        inGuild: vi.fn(() => false),
        replied: false,
        deferred: true,
      },
      commands
    );

    await event.execute(interaction);

    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith('Command execution error', {
      command: 'ping',
      error: 'timeout',
    });
    expect(t).toHaveBeenCalledWith('errors.commandFailed');
    expect(interaction.followUp).toHaveBeenCalledTimes(1);
    expect(interaction.followUp).toHaveBeenCalledWith({
      content: 'translated:errors.commandFailed',
      flags: MessageFlags.Ephemeral,
    });
    expect(interaction.reply).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('logs the error and calls reply ephemerally when the interaction was neither replied to nor deferred', async () => {
    const execute = vi.fn().mockRejectedValue(new Error('failed'));
    const commands = new Map([['ping', { execute }]]);
    const interaction = makeInteraction(
      {
        inGuild: vi.fn(() => false),
        replied: false,
        deferred: false,
      },
      commands
    );

    await event.execute(interaction);

    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith('Command execution error', {
      command: 'ping',
      error: 'failed',
    });
    expect(t).toHaveBeenCalledWith('errors.commandFailed');
    expect(interaction.reply).toHaveBeenCalledTimes(1);
    expect(interaction.reply).toHaveBeenCalledWith({
      content: 'translated:errors.commandFailed',
      flags: MessageFlags.Ephemeral,
    });
    expect(interaction.followUp).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('logs which command it was when the user cannot be told either', async () => {
    const execute = vi.fn().mockRejectedValue(new Error('failed'));
    const interaction = makeInteraction(
      { reply: vi.fn().mockRejectedValue(new Error('Unknown interaction')) },
      new Map([['ping', { execute }]])
    );

    await expect(event.execute(interaction)).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenLastCalledWith('Could not say that a command failed', {
      command: 'ping',
      userId: 'u1',
      error: 'Unknown interaction',
    });
  });
});
