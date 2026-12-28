import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MessageFlags, type ChatInputCommandInteraction, type EmbedBuilder } from 'discord.js';

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../src/db/connection.js', () => ({
  default: { isAvailable: vi.fn() },
}));

vi.mock('../src/db/repositories/warning-repository.js', () => ({
  default: { getAllWarnings: vi.fn(), getWarningHistory: vi.fn() },
}));

vi.mock('../src/db/repositories/analytics-repository.js', () => ({
  default: { logCommand: vi.fn() },
}));

vi.mock('../src/utils/i18n.js', () => ({
  t: vi.fn((key: string, params?: Record<string, unknown>) =>
    params ? `${key}:${JSON.stringify(params)}` : key
  ),
}));

vi.mock('../src/slashcommands/shared.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/slashcommands/shared.js')>();
  return {
    ...actual,
    getDmAccess: vi.fn(),
  };
});

import command from '../src/slashcommands/warnings.js';
import configManager from '../src/config/config.js';
import logger from '../src/utils/logger.js';
import db from '../src/db/connection.js';
import warningRepo from '../src/db/repositories/warning-repository.js';
import analyticsRepo from '../src/db/repositories/analytics-repository.js';
import { getDmAccess } from '../src/slashcommands/shared.js';
import type { Warning } from '../src/types/database.js';

const NOW = new Date('2025-01-01T00:00:00.000Z');
const ISSUED_AT = new Date('2024-12-20T00:00:00.000Z');
const EXPIRES_IN_2_DAYS = new Date('2025-01-02T12:00:00.000Z'); // 1.5 days -> Math.ceil = 2

function makeWarning(overrides: Partial<Warning> = {}): Warning {
  return {
    id: 1,
    user_id: 10,
    reason: 'Spam',
    issued_by: 'mod-1',
    issued_at: ISSUED_AT,
    expires_at: EXPIRES_IN_2_DAYS,
    username: 'alice',
    user_discord_id: 'u-alice',
    issued_by_username: 'modName',
    ...overrides,
  };
}

function makeInteraction(opts: {
  userId?: string;
  username?: string;
  requestedUser?: { id: string; username: string } | null;
  botId?: string;
  fetchUser?: ReturnType<typeof vi.fn>;
} = {}) {
  const reply = vi.fn().mockResolvedValue(undefined);
  const getUser = vi.fn().mockReturnValue(opts.requestedUser ?? null);
  const fetch = opts.fetchUser ?? vi.fn().mockRejectedValue(new Error('not found'));

  const interaction = {
    user: { id: opts.userId ?? 'caller-1', username: opts.username ?? 'caller' },
    options: { getUser },
    client: {
      user: { id: opts.botId ?? 'bot-99' },
      users: { fetch },
    },
    reply,
  } as unknown as ChatInputCommandInteraction;

  return { interaction, reply, getUser, fetch };
}

function getRepliedEmbed(reply: ReturnType<typeof vi.fn>): EmbedBuilder {
  expect(reply).toHaveBeenCalledTimes(1);
  const payload = reply.mock.calls[0][0];
  expect(payload.embeds).toHaveLength(1);
  return payload.embeds[0] as EmbedBuilder;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  configManager.config.bot.restrictedResponse = 'Access restricted.';
  vi.mocked(db.isAvailable).mockReturnValue(true);
  vi.mocked(analyticsRepo.logCommand).mockResolvedValue(undefined as never);
  vi.mocked(getDmAccess).mockResolvedValue({
    guild: null,
    member: null,
    isAiAllowed: true,
    isAdmin: false,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('access and database guards', () => {
  it('replies ephemerally with restrictedResponse and exits when user has neither AI access nor admin role', async () => {
    vi.mocked(getDmAccess).mockResolvedValue({
      guild: null,
      member: null,
      isAiAllowed: false,
      isAdmin: false,
    });
    const { interaction, reply } = makeInteraction();

    await command.execute(interaction);

    expect(reply).toHaveBeenCalledWith({
      content: 'Access restricted.',
      flags: MessageFlags.Ephemeral,
    });
    expect(db.isAvailable).not.toHaveBeenCalled();
    expect(warningRepo.getAllWarnings).not.toHaveBeenCalled();
    expect(warningRepo.getWarningHistory).not.toHaveBeenCalled();
    expect(analyticsRepo.logCommand).not.toHaveBeenCalled();
  });

  it('allows an admin without AI access to run the command', async () => {
    vi.mocked(getDmAccess).mockResolvedValue({
      guild: null,
      member: null,
      isAiAllowed: false,
      isAdmin: true,
    });
    vi.mocked(warningRepo.getAllWarnings).mockResolvedValue([]);
    const { interaction, reply } = makeInteraction();

    await command.execute(interaction);

    expect(warningRepo.getAllWarnings).toHaveBeenCalledWith(false);
    expect(reply).toHaveBeenCalledWith({
      content: 'commands.warnings.all.none',
      flags: MessageFlags.Ephemeral,
    });
  });

  it('replies ephemerally with databaseUnavailable when db.isAvailable() is false', async () => {
    vi.mocked(db.isAvailable).mockReturnValue(false);
    const { interaction, reply } = makeInteraction();

    await command.execute(interaction);

    expect(reply).toHaveBeenCalledWith({
      content: 'commands.warnings.databaseUnavailable',
      flags: MessageFlags.Ephemeral,
    });
    expect(warningRepo.getAllWarnings).not.toHaveBeenCalled();
    expect(warningRepo.getWarningHistory).not.toHaveBeenCalled();
    expect(analyticsRepo.logCommand).not.toHaveBeenCalled();
  });
});

describe('empty warning lists', () => {
  it('replies ephemerally with all.none when admin queries all warnings and none exist', async () => {
    vi.mocked(getDmAccess).mockResolvedValue({
      guild: null,
      member: null,
      isAiAllowed: true,
      isAdmin: true,
    });
    vi.mocked(warningRepo.getAllWarnings).mockResolvedValue([]);
    const { interaction, reply, getUser } = makeInteraction({ requestedUser: null });

    await command.execute(interaction);

    expect(getUser).toHaveBeenCalledWith('user');
    expect(warningRepo.getAllWarnings).toHaveBeenCalledWith(false);
    expect(analyticsRepo.logCommand).toHaveBeenCalledWith('caller-1', 'caller', 'warnings', false, true);
    expect(reply).toHaveBeenCalledWith({
      content: 'commands.warnings.all.none',
      flags: MessageFlags.Ephemeral,
    });
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('replies ephemerally with user.none when admin queries a specific user with no warnings', async () => {
    vi.mocked(getDmAccess).mockResolvedValue({
      guild: null,
      member: null,
      isAiAllowed: true,
      isAdmin: true,
    });
    vi.mocked(warningRepo.getWarningHistory).mockResolvedValue([]);
    const { interaction, reply } = makeInteraction({
      requestedUser: { id: 'target-1', username: 'bob' },
    });

    await command.execute(interaction);

    expect(warningRepo.getWarningHistory).toHaveBeenCalledWith('target-1', false);
    expect(reply).toHaveBeenCalledWith({
      content: 'commands.warnings.user.none',
      flags: MessageFlags.Ephemeral,
    });
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('replies ephemerally with own.none when non-admin has no warnings even if a user option is supplied', async () => {
    vi.mocked(warningRepo.getWarningHistory).mockResolvedValue([]);
    const { interaction, reply } = makeInteraction({
      userId: 'caller-7',
      requestedUser: { id: 'target-1', username: 'bob' },
    });

    await command.execute(interaction);

    expect(warningRepo.getWarningHistory).toHaveBeenCalledWith('caller-7', false);
    expect(reply).toHaveBeenCalledWith({
      content: 'commands.warnings.own.none',
      flags: MessageFlags.Ephemeral,
    });
    expect(logger.info).not.toHaveBeenCalled();
  });
});

describe('warning embeds', () => {
  it('shows all warnings embed using username or user_discord_id as field name, exact metadata, and null targetId in log', async () => {
    vi.mocked(getDmAccess).mockResolvedValue({
      guild: null,
      member: null,
      isAiAllowed: true,
      isAdmin: true,
    });
    vi.mocked(warningRepo.getAllWarnings).mockResolvedValue([
      makeWarning({ username: 'alice', user_discord_id: 'u-1', reason: 'First', issued_by_username: 'modA' }),
      makeWarning({ id: 2, username: '', user_discord_id: 'u-2', reason: 'Second', issued_by_username: 'modB' }),
    ]);
    const { interaction, reply } = makeInteraction();

    await command.execute(interaction);

    const data = getRepliedEmbed(reply).toJSON();
    expect(data.color).toBe(0xffaa00);
    expect(data.title).toBe('commands.warnings.all.title');
    expect(data.description).toBe('commands.warnings.all.count:{"count":2}');
    expect(data.timestamp).toBe(NOW.toISOString());
    expect(data.footer).toBeUndefined();
    expect(data.fields).toEqual([
      {
        name: 'alice',
        value: [
          'commands.warnings.reason:{"reason":"First"}',
          `commands.warnings.issued:${JSON.stringify({ date: ISSUED_AT })}`,
          'commands.warnings.expiresIn:{"count":2}',
          'commands.warnings.issuedBy:{"moderator":"modA"}',
        ].join('\n'),
        inline: false,
      },
      {
        name: 'u-2',
        value: [
          'commands.warnings.reason:{"reason":"Second"}',
          `commands.warnings.issued:${JSON.stringify({ date: ISSUED_AT })}`,
          'commands.warnings.expiresIn:{"count":2}',
          'commands.warnings.issuedBy:{"moderator":"modB"}',
        ].join('\n'),
        inline: false,
      },
    ]);
    expect(logger.info).toHaveBeenCalledWith('User checked warnings', {
      userId: 'caller-1',
      isAdmin: true,
      targetId: null,
      warningCount: 2,
    });
  });

  it('shows user warning history embed for admin with numbered entry titles and logs targetId', async () => {
    vi.mocked(getDmAccess).mockResolvedValue({
      guild: null,
      member: null,
      isAiAllowed: true,
      isAdmin: true,
    });
    vi.mocked(warningRepo.getWarningHistory).mockResolvedValue([
      makeWarning({ reason: 'Rude', issued_by_username: 'modA' }),
    ]);
    const { interaction, reply } = makeInteraction({
      requestedUser: { id: 'target-42', username: 'charlie' },
    });

    await command.execute(interaction);

    const data = getRepliedEmbed(reply).toJSON();
    expect(data.title).toBe('commands.warnings.user.title:{"user":"charlie"}');
    expect(data.description).toBe('commands.warnings.user.count:{"count":1}');
    expect(data.fields).toEqual([
      {
        name: 'commands.warnings.entryTitle:{"number":1}',
        value: [
          'commands.warnings.reason:{"reason":"Rude"}',
          `commands.warnings.issued:${JSON.stringify({ date: ISSUED_AT })}`,
          'commands.warnings.expiresIn:{"count":2}',
          'commands.warnings.issuedBy:{"moderator":"modA"}',
        ].join('\n'),
        inline: false,
      },
    ]);
    expect(logger.info).toHaveBeenCalledWith('User checked warnings', {
      userId: 'caller-1',
      isAdmin: true,
      targetId: 'target-42',
      warningCount: 1,
    });
  });

  it('shows own warnings embed for non-admin without moderator lines or client.users.fetch calls', async () => {
    vi.mocked(warningRepo.getWarningHistory).mockResolvedValue([
      makeWarning({ reason: 'Self note', issued_by_username: 'secretMod' }),
    ]);
    const fetchUser = vi.fn();
    const { interaction, reply } = makeInteraction({
      userId: 'caller-5',
      requestedUser: { id: 'other-9', username: 'other' },
      fetchUser,
    });

    await command.execute(interaction);

    expect(warningRepo.getWarningHistory).toHaveBeenCalledWith('caller-5', false);
    expect(fetchUser).not.toHaveBeenCalled();
    const data = getRepliedEmbed(reply).toJSON();
    expect(data.title).toBe('commands.warnings.own.title');
    expect(data.description).toBe('commands.warnings.own.count:{"count":1}');
    expect(data.fields).toEqual([
      {
        name: 'commands.warnings.entryTitle:{"number":1}',
        value: [
          'commands.warnings.reason:{"reason":"Self note"}',
          `commands.warnings.issued:${JSON.stringify({ date: ISSUED_AT })}`,
          'commands.warnings.expiresIn:{"count":2}',
        ].join('\n'),
        inline: false,
      },
    ]);
    expect(logger.info).toHaveBeenCalledWith('User checked warnings', {
      userId: 'caller-5',
      isAdmin: false,
      targetId: null,
      warningCount: 1,
    });
  });
});

describe('issuer name resolution and analytics error handling', () => {
  it('resolves issuer names from issued_by_username, AI bot id, cached Discord fetch, and omits on fetch failure', async () => {
    vi.mocked(getDmAccess).mockResolvedValue({
      guild: null,
      member: null,
      isAiAllowed: true,
      isAdmin: true,
    });
    const fetchUser = vi.fn().mockImplementation((id: string) => {
      if (id === 'mod-known') return Promise.resolve({ username: 'FetchedMod' });
      return Promise.reject(new Error('unknown user'));
    });
    vi.mocked(warningRepo.getAllWarnings).mockResolvedValue([
      makeWarning({ id: 1, username: 'u1', issued_by: 'mod-direct', issued_by_username: 'DirectMod' }),
      makeWarning({ id: 2, username: 'u2', issued_by: 'bot-99', issued_by_username: undefined }),
      makeWarning({ id: 3, username: 'u3', issued_by: 'mod-known', issued_by_username: undefined }),
      makeWarning({ id: 4, username: 'u4', issued_by: 'mod-known', issued_by_username: undefined }),
      makeWarning({ id: 5, username: 'u5', issued_by: 'mod-missing', issued_by_username: undefined }),
      makeWarning({ id: 6, username: 'u6', issued_by: 'mod-missing', issued_by_username: undefined }),
    ]);
    const { interaction, reply } = makeInteraction({ botId: 'bot-99', fetchUser });

    await command.execute(interaction);

    expect(fetchUser).toHaveBeenCalledTimes(2);
    expect(fetchUser).toHaveBeenNthCalledWith(1, 'mod-known');
    expect(fetchUser).toHaveBeenNthCalledWith(2, 'mod-missing');
    const fields = getRepliedEmbed(reply).toJSON().fields ?? [];
    expect(fields[0].value).toContain('commands.warnings.issuedBy:{"moderator":"DirectMod"}');
    expect(fields[1].value).toContain('commands.warnings.issuedBy:{"moderator":"moderation.aiModerator"}');
    expect(fields[2].value).toContain('commands.warnings.issuedBy:{"moderator":"FetchedMod"}');
    expect(fields[3].value).toContain('commands.warnings.issuedBy:{"moderator":"FetchedMod"}');
    expect(fields[4].value).not.toContain('commands.warnings.issuedBy');
    expect(fields[5].value).not.toContain('commands.warnings.issuedBy');
  });

  it('logs an error and continues replying when analyticsRepo.logCommand rejects', async () => {
    vi.mocked(analyticsRepo.logCommand).mockRejectedValue(new Error('analytics down'));
    vi.mocked(warningRepo.getWarningHistory).mockResolvedValue([makeWarning()]);
    const { interaction, reply } = makeInteraction();

    await command.execute(interaction);

    expect(logger.error).toHaveBeenCalledWith('Failed to log command', { error: 'analytics down' });
    expect(getRepliedEmbed(reply).toJSON().title).toBe('commands.warnings.own.title');
  });
});

describe('25-warning pagination limit', () => {
  it('omits the footer when there are exactly 25 warnings', async () => {
    const warnings = Array.from({ length: 25 }, (_, i) =>
      makeWarning({ id: i + 1, reason: `Reason ${i + 1}` })
    );
    vi.mocked(warningRepo.getWarningHistory).mockResolvedValue(warnings);
    const { interaction, reply } = makeInteraction();

    await command.execute(interaction);

    const data = getRepliedEmbed(reply).toJSON();
    expect(data.fields).toHaveLength(25);
    expect(data.footer).toBeUndefined();
  });

  it('slices fields to 25 and sets the footer when there are 26 warnings', async () => {
    const warnings = Array.from({ length: 26 }, (_, i) =>
      makeWarning({ id: i + 1, reason: `Reason ${i + 1}` })
    );
    vi.mocked(warningRepo.getWarningHistory).mockResolvedValue(warnings);
    const { interaction, reply } = makeInteraction();

    await command.execute(interaction);

    const data = getRepliedEmbed(reply).toJSON();
    expect(data.fields).toHaveLength(25);
    expect(data.fields?.[24].name).toBe('commands.warnings.entryTitle:{"number":25}');
    expect(data.footer).toEqual({
      text: 'commands.warnings.footer:{"shown":25,"total":26}',
    });
  });
});
