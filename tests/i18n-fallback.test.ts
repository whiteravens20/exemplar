import fs from 'node:fs';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import en from '../src/locales/en.json' with { type: 'json' };

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** Starts the bot's texts in Polish, of which there are only these. */
async function polishWith(texts: object) {
  const read = fs.readFileSync;
  vi.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, options: never) =>
    String(file).endsWith('pl.json')
      ? JSON.stringify(texts)
      : read(file, options)) as typeof fs.readFileSync);
  vi.stubEnv('BOT_LANGUAGE', 'pl');
  vi.resetModules();
  const i18n = await import('../src/utils/i18n.js');
  const { default: logger } = await import('../src/utils/logger.js');
  return { ...i18n, logger: vi.mocked(logger) };
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('a language that lacks some of the texts', () => {
  const { errors, dashboard } = en;

  it('has the English ones in their place, never a key', async () => {
    const { i18n, t } = await polishWith({ errors: { adminOnly: 'Tylko dla administracji' } });

    expect(i18n.language).toBe('pl');
    expect(t('errors.adminOnly')).toBe('Tylko dla administracji');
    expect(t('errors.commandFailed')).toBe(errors.commandFailed);
  });

  it('has them on the dashboard, too', async () => {
    const { stringsFor } = await polishWith({ dashboard: { title: 'Dziennik' } });

    const strings = stringsFor('dashboard');
    expect(strings.title).toBe('Dziennik');
    expect(strings['login.signIn']).toBe(dashboard.login.signIn);
  });

  it('has them where a whole group is missing, and nothing for a group there is not', async () => {
    const { stringsFor } = await polishWith({ dashboard: 'not a group' });

    expect(stringsFor('dashboard').title).toBe(dashboard.title);
    expect(stringsFor('no such group')).toEqual({});
  });

  it('is named at the start, with the first twenty of what it lacks', async () => {
    const { logger, missingKeys, flattenKeys } = await polishWith({ errors });

    const [text, about] = logger.warn.mock.lastCall as unknown as [string, { keys: string[] }];
    const missing = missingKeys({ en: { translation: en }, pl: { translation: { errors } } }, 'pl');
    expect(missing.length).toBeGreaterThan(20);
    expect(text).toBe(
      `Language "pl" is missing ${missing.length} translation(s); English is used for them`
    );
    expect(about.keys).toEqual(missing.slice(0, 20));
    for (const key of flattenKeys({ errors })) expect(missing).not.toContain(key);
  });

  it('is not named when it lacks nothing', async () => {
    const { logger } = await polishWith(en);

    expect(logger.warn).not.toHaveBeenCalled();
  });
});
