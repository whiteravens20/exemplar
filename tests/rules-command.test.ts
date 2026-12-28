import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import configManager from '../src/config/config.js';
import logger from '../src/utils/logger.js';
import rulesCommand, { checkRulesText } from '../src/slashcommands/rules.js';
import { t } from '../src/utils/i18n.js';

/** What /rules shows for a RULES_TEXT. */
async function shown(rulesText: string): Promise<string> {
  configManager.config.bot.rulesText = rulesText;
  const reply = vi.fn().mockResolvedValue(undefined);
  await rulesCommand.execute({ user: { id: 'user-1' }, reply } as never);
  return reply.mock.calls[0][0].embeds[0].data.description;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('/rules', () => {
  it('shows the rules, or says that there are none', async () => {
    expect(await shown('Be kind.')).toBe('Be kind.');
    expect(await shown('  ')).toBe(t('commands.rules.notConfigured'));
  });

  it('shows as much of long rules as Discord takes, and that there is more', async () => {
    expect(await shown('a'.repeat(4096))).toBe('a'.repeat(4096));
    expect(await shown('a'.repeat(5000))).toBe(`${'a'.repeat(4095)}…`);
  });

  it('says at startup when they are too long', () => {
    configManager.config.bot.rulesText = 'a'.repeat(4096);
    checkRulesText();
    expect(logger.warn).not.toHaveBeenCalled();

    configManager.config.bot.rulesText = 'a'.repeat(5000);
    checkRulesText();
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('5000'));
  });
});
