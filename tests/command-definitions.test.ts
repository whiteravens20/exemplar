import { describe, it, expect, vi } from 'vitest';
import { ApplicationIntegrationType, InteractionContextType } from 'discord.js';

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import ban from '../src/slashcommands/ban.js';
import code from '../src/slashcommands/code.js';
import flushdb from '../src/slashcommands/flushdb.js';
import flushmemory from '../src/slashcommands/flushmemory.js';
import help from '../src/slashcommands/help.js';
import kick from '../src/slashcommands/kick.js';
import mute from '../src/slashcommands/mute.js';
import reactionrole from '../src/slashcommands/reactionrole.js';
import rules from '../src/slashcommands/rules.js';
import stats from '../src/slashcommands/stats.js';
import unban from '../src/slashcommands/unban.js';
import unmute from '../src/slashcommands/unmute.js';
import warn from '../src/slashcommands/warn.js';
import warnings from '../src/slashcommands/warnings.js';

interface Option {
  name: string;
  description: string;
  required?: boolean;
  max_length?: number;
  options?: Option[];
}

/** What each command cannot do without, `!`, and how long a text it takes. */
const COMMANDS = {
  ban: [ban, ['user!', 'reason 512']],
  code: [code, ['message! 4000']],
  flushdb: [flushdb, ['confirm!']],
  flushmemory: [flushmemory, []],
  help: [help, []],
  kick: [kick, ['user!', 'reason 512']],
  mute: [mute, ['user!', 'duration!', 'reason 512']],
  reactionrole: [reactionrole, ['add', 'remove', 'list']],
  rules: [rules, []],
  stats: [stats, ['days']],
  unban: [unban, ['user_id!']],
  unmute: [unmute, ['user!']],
  warn: [warn, ['user!', 'reason! 512']],
  warnings: [warnings, ['user']],
} as const;

const told = (command: { data: { toJSON(): unknown } }) =>
  command.data.toJSON() as {
    name: string;
    description: string;
    options?: Option[];
    contexts: number[];
    integration_types: number[];
  };

describe.each(Object.entries(COMMANDS))('/%s', (name, [command, options]) => {
  it('is registered with Discord with the options it needs', () => {
    const { options: known = [], ...about } = told(command);

    expect(about.name).toBe(name);
    expect(
      known.map(({ name: option, required, max_length }) =>
        [`${option}${required ? '!' : ''}`, max_length].filter(Boolean).join(' ')
      )
    ).toEqual(options);
  });

  it('is offered in a channel and in a DM with the bot, on the server alone', () => {
    expect(told(command).contexts).toEqual([
      InteractionContextType.Guild,
      InteractionContextType.BotDM,
    ]);
    expect(told(command).integration_types).toEqual([ApplicationIntegrationType.GuildInstall]);
  });

  it('says what it does, and what each of its options is', () => {
    const texts = (some: Option[]): string[] =>
      some.flatMap((one) => [one.description, ...texts(one.options ?? [])]);

    // A text that is missing in the locale file comes out as its key.
    for (const text of [told(command).description, ...texts(told(command).options ?? [])]) {
      expect(text).toMatch(/\S \S/);
    }
  });
});
