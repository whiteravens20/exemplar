import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EmbedBuilder, MessageFlags, PermissionFlagsBits } from 'discord.js';
import type { ReactionRoleRow } from '../src/types/database.js';

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../src/utils/i18n.js', () => ({
  t: (key: string, params?: Record<string, unknown>) =>
    params ? `${key}:${JSON.stringify(params)}` : key,
}));

vi.mock('../src/db/connection.js', () => ({
  default: { isAvailable: vi.fn(() => true) },
}));

vi.mock('../src/utils/reaction-role-manager.js', () => ({
  default: {
    bindings: vi.fn(() => []),
    binding: vi.fn(),
    bind: vi.fn(),
    unbind: vi.fn(),
  },
}));

vi.mock('../src/utils/admin-log.js', () => ({
  logBindingChange: vi.fn(),
}));

vi.mock('../src/slashcommands/shared.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/slashcommands/shared.js')>();
  return {
    ...actual,
    resolveGuildInvoker: vi.fn(),
  };
});

import command from '../src/slashcommands/reactionrole.js';
import db from '../src/db/connection.js';
import reactionRoles from '../src/utils/reaction-role-manager.js';
import { resolveGuildInvoker } from '../src/slashcommands/shared.js';

function makeRow(overrides: Partial<ReactionRoleRow> = {}): ReactionRoleRow {
  return {
    id: 1,
    guild_id: 'g1',
    channel_id: 'c1',
    message_id: 'm1',
    emoji_key: '⭐',
    emoji_display: '⭐',
    role_id: 'r1',
    command: null,
    created_by: 'u1',
    created_at: 0,
    ...overrides,
  } as ReactionRoleRow;
}

function makeInteraction(messageFilter: string | null = null) {
  const reply = vi.fn().mockResolvedValue(undefined);
  const interaction = {
    options: {
      getSubcommand: vi.fn(() => 'list'),
      getString: vi.fn((name: string) => (name === 'message' ? messageFilter : null)),
    },
    reply,
  };
  return { interaction: interaction as never, reply };
}

const guild = {
  id: 'g1',
  roles: {
    cache: new Map([['r1', { id: 'r1', name: 'Member' }]]),
  },
};

const invoker = {
  permissions: {
    has: vi.fn((perm: bigint) => perm === PermissionFlagsBits.ManageRoles),
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(db.isAvailable).mockReturnValue(true);
  vi.mocked(resolveGuildInvoker).mockResolvedValue({
    ok: true,
    guild: guild as never,
    invoker: invoker as never,
  });
  vi.mocked(reactionRoles.bindings).mockReturnValue([]);
});

describe('message filter', () => {
  const guildId = '123456789012345678';
  const channelId = '234567890123456789';
  const messageId = '345678901234567890';

  it('lists all bindings when no message filter is given', async () => {
    vi.mocked(reactionRoles.bindings).mockReturnValue([makeRow()]);
    const { interaction, reply } = makeInteraction(null);

    await command.execute(interaction);

    expect(reactionRoles.bindings).toHaveBeenCalledTimes(1);
    expect(reactionRoles.bindings).toHaveBeenCalledWith(undefined);
    expect(reply).toHaveBeenCalledTimes(1);
    expect(reply).toHaveBeenCalledWith({ embeds: [expect.any(EmbedBuilder)] });
  });

  it('replies ephemerally with an error when the filter is not a valid message reference', async () => {
    const { interaction, reply } = makeInteraction('not-a-message');

    await command.execute(interaction);

    expect(reactionRoles.bindings).not.toHaveBeenCalled();
    expect(reply).toHaveBeenCalledTimes(1);
    expect(reply).toHaveBeenCalledWith({
      content: 'commands.reactionrole.invalidMessage',
      flags: MessageFlags.Ephemeral,
    });
  });

  it('filters by message ID when given a valid Discord message link', async () => {
    vi.mocked(reactionRoles.bindings).mockReturnValue([makeRow({ message_id: messageId })]);
    const { interaction, reply } = makeInteraction(
      `https://discord.com/channels/${guildId}/${channelId}/${messageId}`
    );

    await command.execute(interaction);

    expect(reactionRoles.bindings).toHaveBeenCalledTimes(1);
    expect(reactionRoles.bindings).toHaveBeenCalledWith(messageId);
    expect(reply).toHaveBeenCalledTimes(1);
  });

  it('filters by message ID when given a valid channel-message pair', async () => {
    vi.mocked(reactionRoles.bindings).mockReturnValue([makeRow({ message_id: messageId })]);
    const { interaction, reply } = makeInteraction(`${channelId}-${messageId}`);

    await command.execute(interaction);

    expect(reactionRoles.bindings).toHaveBeenCalledTimes(1);
    expect(reactionRoles.bindings).toHaveBeenCalledWith(messageId);
    expect(reply).toHaveBeenCalledTimes(1);
  });
});

describe('empty result', () => {
  it('replies with the empty-list message when no bindings exist', async () => {
    vi.mocked(reactionRoles.bindings).mockReturnValue([]);
    const { interaction, reply } = makeInteraction(null);

    await command.execute(interaction);

    expect(reply).toHaveBeenCalledTimes(1);
    expect(reply).toHaveBeenCalledWith('commands.reactionrole.listEmpty');
  });
});

describe('listing bindings', () => {
  it('groups bindings on the same message under one link and separates different messages with a blank line', async () => {
    vi.mocked(reactionRoles.bindings).mockReturnValue([
      makeRow({ id: 1, channel_id: 'c1', message_id: 'm1', emoji_display: '⭐' }),
      makeRow({ id: 2, channel_id: 'c1', message_id: 'm1', emoji_display: '🔥' }),
      makeRow({ id: 3, channel_id: 'c2', message_id: 'm2', emoji_display: '🎯' }),
    ]);
    const { interaction, reply } = makeInteraction(null);

    await command.execute(interaction);

    const payload = reply.mock.calls[0][0] as { embeds: EmbedBuilder[] };
    expect(payload.embeds).toHaveLength(1);
    const embed = payload.embeds[0].toJSON();
    expect(embed.color).toBe(0x9b59b6);
    expect(embed.title).toBe('commands.reactionrole.listTitle');
    expect(embed.description).toMatch(
      /^https:\/\/discord\.com\/channels\/g1\/c1\/m1\n`#1` ⭐ → \*\*[^*]+\*\*\n`#2` 🔥 → \*\*[^*]+\*\*\n\nhttps:\/\/discord\.com\/channels\/g1\/c2\/m2\n`#3` 🎯 → \*\*[^*]+\*\*$/
    );
  });

  it('omits the truncation notice when all bindings fit within the embed budget', async () => {
    vi.mocked(reactionRoles.bindings).mockReturnValue([
      makeRow({ id: 1, message_id: 'm1' }),
      makeRow({ id: 2, message_id: 'm2' }),
    ]);
    const { interaction, reply } = makeInteraction(null);

    await command.execute(interaction);

    const embed = (reply.mock.calls[0][0] as { embeds: EmbedBuilder[] }).embeds[0].toJSON();
    expect(embed.description).not.toContain('commands.reactionrole.listMore');
  });
});

describe('embed budget truncation', () => {
  it('stops before a message block that exceeds the budget and reports the exact number of hidden bindings', async () => {
    const longEmoji = 'a'.repeat(1000);
    vi.mocked(reactionRoles.bindings).mockReturnValue([
      makeRow({ id: 1, channel_id: 'c1', message_id: 'm1', emoji_display: longEmoji }),
      makeRow({ id: 2, channel_id: 'c1', message_id: 'm1', emoji_display: longEmoji }),
      makeRow({ id: 3, channel_id: 'c2', message_id: 'm2', emoji_display: longEmoji }),
      makeRow({ id: 4, channel_id: 'c2', message_id: 'm2', emoji_display: longEmoji }),
      makeRow({ id: 5, channel_id: 'c2', message_id: 'm2', emoji_display: longEmoji }),
    ]);
    const { interaction, reply } = makeInteraction(null);

    await command.execute(interaction);

    const embed = (reply.mock.calls[0][0] as { embeds: EmbedBuilder[] }).embeds[0].toJSON();
    expect(embed.description).toContain('https://discord.com/channels/g1/c1/m1');
    expect(embed.description).toContain('`#1`');
    expect(embed.description).toContain('`#2`');
    expect(embed.description).not.toContain('https://discord.com/channels/g1/c2/m2');
    expect(embed.description).not.toContain('`#3`');
    expect(embed.description?.endsWith('\n\ncommands.reactionrole.listMore:{"count":3}')).toBe(true);
  });

  it('shows the bindings that fit when one message has more than a list holds', async () => {
    const longEmoji = 'a'.repeat(200);
    const rows = Array.from({ length: 30 }, (_, i) =>
      makeRow({ id: i + 1, channel_id: 'c1', message_id: 'm1', emoji_display: longEmoji })
    );
    vi.mocked(reactionRoles.bindings).mockReturnValue([
      ...rows,
      makeRow({ id: 31, channel_id: 'c2', message_id: 'm2' }),
    ]);
    const { interaction, reply } = makeInteraction(null);

    await command.execute(interaction);

    const { description = '' } = (
      reply.mock.calls[0][0] as { embeds: EmbedBuilder[] }
    ).embeds[0].toJSON();
    const shown = description.match(/`#\d+`/g) ?? [];
    expect(shown.length).toBeGreaterThan(10);
    expect(shown).toEqual(rows.slice(0, shown.length).map((row) => `\`#${row.id}\``));
    expect(description.length).toBeLessThanOrEqual(4096);
    expect(description).toContain('https://discord.com/channels/g1/c1/m1');
    expect(description).toContain(`commands.reactionrole.listMore:{"count":${31 - shown.length}}`);
  });

  it('shows what is left of the room for a long message after a short one', async () => {
    vi.mocked(reactionRoles.bindings).mockReturnValue([
      makeRow({ id: 1, channel_id: 'c1', message_id: 'm1' }),
      ...Array.from({ length: 5 }, (_, i) =>
        makeRow({ id: i + 2, channel_id: 'c2', message_id: 'm2', emoji_display: 'a'.repeat(1000) })
      ),
    ]);
    const { interaction, reply } = makeInteraction(null);

    await command.execute(interaction);

    const { description = '' } = (
      reply.mock.calls[0][0] as { embeds: EmbedBuilder[] }
    ).embeds[0].toJSON();
    expect(description.match(/`#\d+`/g)).toEqual(['`#1`', '`#2`', '`#3`', '`#4`']);
    expect(description).toContain('commands.reactionrole.listMore:{"count":2}');
  });
});
