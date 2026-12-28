import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MessageFlags, PermissionFlagsBits } from 'discord.js';

vi.mock('../src/utils/moderation-actions.js', () => ({
  applyWarn: vi.fn(),
  canModerate: vi.fn(),
}));

vi.mock('../src/utils/i18n.js', () => ({
  t: (key: string) => key,
}));

vi.mock('../src/slashcommands/shared.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/slashcommands/shared.js')>()),
  resolveGuildInvoker: vi.fn(),
  actorFromInteraction: vi.fn(),
}));

import command from '../src/slashcommands/warn.js';
import { applyWarn, canModerate } from '../src/utils/moderation-actions.js';
import { resolveGuildInvoker, actorFromInteraction } from '../src/slashcommands/shared.js';

const targetUser = { id: 'user-2', username: 'target' };
const actor = { id: 'user-1', label: 'mod#0001' };
const warnEmbed = { title: 'warn' };
const autoMuteEmbed = { title: 'autoMute' };
const autoBanEmbed = { title: 'autoBan' };

function makeInteraction(reason = 'spam') {
  const reply = vi.fn().mockResolvedValue(undefined);
  const deferReply = vi.fn().mockResolvedValue(undefined);
  const editReply = vi.fn().mockResolvedValue(undefined);
  const getUser = vi.fn().mockReturnValue(targetUser);
  const getString = vi.fn().mockReturnValue(reason);
  return {
    reply,
    deferReply,
    editReply,
    options: { getUser, getString },
  } as never;
}

function makeBase(options: { hasModerateMembers?: boolean; targetMember?: object | null; fetchRejects?: boolean } = {}) {
  const { hasModerateMembers = true, targetMember = { id: targetUser.id }, fetchRejects = false } = options;
  const has = vi.fn().mockReturnValue(hasModerateMembers);
  const fetch = fetchRejects
    ? vi.fn().mockRejectedValue(new Error('Unknown Member'))
    : vi.fn().mockResolvedValue(targetMember);
  const guild = { id: 'g1', members: { fetch } };
  const invoker = { id: 'user-1', permissions: { has } };
  return { ok: true as const, guild, invoker, has, fetch };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(actorFromInteraction).mockReturnValue(actor);
});

describe('warn execute', () => {
  it('replies ephemerally with the resolver error when guild or invoker cannot be resolved', async () => {
    const interaction = makeInteraction();
    vi.mocked(resolveGuildInvoker).mockResolvedValue({
      ok: false,
      error: 'errors.guildUnavailable',
    });

    await command.execute(interaction);

    expect(interaction.reply).toHaveBeenCalledTimes(1);
    expect(interaction.reply).toHaveBeenCalledWith({
      content: 'errors.guildUnavailable',
      flags: MessageFlags.Ephemeral,
    });
    expect(applyWarn).not.toHaveBeenCalled();
  });

  it('replies ephemerally with missingPermission when the invoker lacks ModerateMembers', async () => {
    const interaction = makeInteraction();
    const base = makeBase({ hasModerateMembers: false });
    vi.mocked(resolveGuildInvoker).mockResolvedValue(base as never);

    await command.execute(interaction);

    expect(base.has).toHaveBeenCalledWith(PermissionFlagsBits.ModerateMembers);
    expect(interaction.reply).toHaveBeenCalledTimes(1);
    expect(interaction.reply).toHaveBeenCalledWith({
      content: 'errors.missingPermission',
      flags: MessageFlags.Ephemeral,
    });
    expect(base.fetch).not.toHaveBeenCalled();
    expect(applyWarn).not.toHaveBeenCalled();
  });

  it('replies ephemerally with cannotWarn when the target is a member who cannot be moderated', async () => {
    const interaction = makeInteraction('bad behavior');
    const targetMember = { id: targetUser.id };
    const base = makeBase({ targetMember });
    vi.mocked(resolveGuildInvoker).mockResolvedValue(base as never);
    vi.mocked(canModerate).mockReturnValue(false);

    await command.execute(interaction);

    expect(interaction.options.getUser).toHaveBeenCalledWith('user', true);
    expect(interaction.options.getString).toHaveBeenCalledWith('reason', true);
    expect(base.fetch).toHaveBeenCalledWith(targetUser.id);
    expect(canModerate).toHaveBeenCalledWith(base.invoker, targetMember);
    expect(interaction.reply).toHaveBeenCalledTimes(1);
    expect(interaction.reply).toHaveBeenCalledWith({
      content: 'commands.warn.cannotWarn',
      flags: MessageFlags.Ephemeral,
    });
    expect(applyWarn).not.toHaveBeenCalled();
  });

  it('proceeds to applyWarn when the target member fetch rejects', async () => {
    const interaction = makeInteraction('off-server');
    const base = makeBase({ fetchRejects: true });
    vi.mocked(resolveGuildInvoker).mockResolvedValue(base as never);
    vi.mocked(applyWarn).mockResolvedValue({
      success: true,
      embed: warnEmbed as never,
    });

    await command.execute(interaction);

    expect(base.fetch).toHaveBeenCalledWith(targetUser.id);
    expect(canModerate).not.toHaveBeenCalled();
    expect(actorFromInteraction).toHaveBeenCalledWith(interaction);
    expect(applyWarn).toHaveBeenCalledWith(base.guild, targetUser, 'off-server', actor);
    expect(interaction.editReply).toHaveBeenCalledWith({ embeds: [warnEmbed] });
  });

  it('proceeds to applyWarn when the target is a member who can be moderated', async () => {
    const interaction = makeInteraction('spam');
    const targetMember = { id: targetUser.id };
    const base = makeBase({ targetMember });
    vi.mocked(resolveGuildInvoker).mockResolvedValue(base as never);
    vi.mocked(canModerate).mockReturnValue(true);
    vi.mocked(applyWarn).mockResolvedValue({
      success: true,
      embed: warnEmbed as never,
    });

    await command.execute(interaction);

    expect(canModerate).toHaveBeenCalledWith(base.invoker, targetMember);
    expect(applyWarn).toHaveBeenCalledWith(base.guild, targetUser, 'spam', actor);
    expect(interaction.editReply).toHaveBeenCalledWith({ embeds: [warnEmbed] });
  });

  it('replies with only the warn embed when applyWarn succeeds without auto actions', async () => {
    const interaction = makeInteraction();
    const base = makeBase({ targetMember: null });
    vi.mocked(resolveGuildInvoker).mockResolvedValue(base as never);
    vi.mocked(applyWarn).mockResolvedValue({
      success: true,
      embed: warnEmbed as never,
    });

    await command.execute(interaction);

    expect(interaction.editReply).toHaveBeenCalledTimes(1);
    expect(interaction.editReply).toHaveBeenCalledWith({ embeds: [warnEmbed] });
  });

  it('appends the auto-mute embed when autoMute has an embed', async () => {
    const interaction = makeInteraction();
    const base = makeBase({ targetMember: null });
    vi.mocked(resolveGuildInvoker).mockResolvedValue(base as never);
    vi.mocked(applyWarn).mockResolvedValue({
      success: true,
      embed: warnEmbed as never,
      autoMute: { success: true, embed: autoMuteEmbed as never },
    });

    await command.execute(interaction);

    expect(interaction.editReply).toHaveBeenCalledWith({
      embeds: [warnEmbed, autoMuteEmbed],
    });
  });

  it('appends the auto-ban embed when autoBan has an embed', async () => {
    const interaction = makeInteraction();
    const base = makeBase({ targetMember: null });
    vi.mocked(resolveGuildInvoker).mockResolvedValue(base as never);
    vi.mocked(applyWarn).mockResolvedValue({
      success: true,
      embed: warnEmbed as never,
      autoBan: { success: true, embed: autoBanEmbed as never },
    });

    await command.execute(interaction);

    expect(interaction.editReply).toHaveBeenCalledWith({
      embeds: [warnEmbed, autoBanEmbed],
    });
  });

  it('appends both auto-mute and auto-ban embeds in order when both are present', async () => {
    const interaction = makeInteraction();
    const base = makeBase({ targetMember: null });
    vi.mocked(resolveGuildInvoker).mockResolvedValue(base as never);
    vi.mocked(applyWarn).mockResolvedValue({
      success: true,
      embed: warnEmbed as never,
      autoMute: { success: true, embed: autoMuteEmbed as never },
      autoBan: { success: true, embed: autoBanEmbed as never },
    });

    await command.execute(interaction);

    expect(interaction.editReply).toHaveBeenCalledWith({
      embeds: [warnEmbed, autoMuteEmbed, autoBanEmbed],
    });
  });

  it('answers with result.content when applyWarn fails with a message', async () => {
    const interaction = makeInteraction();
    const base = makeBase({ targetMember: null });
    vi.mocked(resolveGuildInvoker).mockResolvedValue(base as never);
    vi.mocked(applyWarn).mockResolvedValue({
      success: false,
      content: 'moderation.warn.botTarget',
    });

    await command.execute(interaction);

    expect(interaction.editReply).toHaveBeenCalledTimes(1);
    expect(interaction.editReply).toHaveBeenCalledWith({
      content: 'moderation.warn.botTarget',
    });
  });

  it('answers with operationFailed when applyWarn fails without content', async () => {
    const interaction = makeInteraction();
    const base = makeBase({ targetMember: null });
    vi.mocked(resolveGuildInvoker).mockResolvedValue(base as never);
    vi.mocked(applyWarn).mockResolvedValue({
      success: false,
    });

    await command.execute(interaction);

    expect(interaction.editReply).toHaveBeenCalledTimes(1);
    expect(interaction.editReply).toHaveBeenCalledWith({
      content: 'errors.operationFailed',
    });
  });

  it('answers with operationFailed when applyWarn succeeds without an embed', async () => {
    const interaction = makeInteraction();
    const base = makeBase({ targetMember: null });
    vi.mocked(resolveGuildInvoker).mockResolvedValue(base as never);
    vi.mocked(applyWarn).mockResolvedValue({
      success: true,
    });

    await command.execute(interaction);

    expect(interaction.editReply).toHaveBeenCalledTimes(1);
    expect(interaction.editReply).toHaveBeenCalledWith({
      content: 'errors.operationFailed',
    });
  });
});
