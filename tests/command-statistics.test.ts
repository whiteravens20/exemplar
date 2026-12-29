import fs from 'node:fs';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../src/db/connection.js', () => ({
  default: { isAvailable: () => true, query: vi.fn() },
}));
vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import analytics from '../src/db/repositories/analytics-repository.js';
import interactionCreate from '../src/events/interactionCreate.js';

const NAMES = fs
  .readdirSync(new URL('../src/slashcommands/', import.meta.url))
  .map((file) => file.replace(/\.ts$/, ''))
  .filter((name) => name !== 'shared');

beforeEach(() => {
  vi.spyOn(analytics, 'logCommand').mockResolvedValue(true);
});
afterEach(() => vi.restoreAllMocks());

/** Has a member run the command, which itself does nothing here: whether it is counted is the question. */
async function run(name: string, execute = vi.fn().mockResolvedValue(undefined)) {
  await interactionCreate.execute({
    commandName: name,
    user: { id: 'user-1', username: 'alice' },
    client: { commands: new Map([[name, { data: { name }, execute }]]) },
    isAutocomplete: () => false,
    isChatInputCommand: () => true,
    inGuild: () => false,
    reply: vi.fn(),
  });
  expect(execute).toHaveBeenCalledTimes(1);
}

describe('the commands /stats counts', () => {
  it.each(NAMES)('include /%s', async (name) => {
    await run(name);

    expect(analytics.logCommand).toHaveBeenCalledExactlyOnceWith(
      'user-1',
      'alice',
      name,
      expect.any(Boolean),
      true
    );
  });

  it('include one that failed, as one that did', async () => {
    await run('rules', vi.fn().mockRejectedValue(new Error('no')));

    expect(analytics.logCommand).toHaveBeenCalledExactlyOnceWith(
      'user-1',
      'alice',
      'rules',
      false,
      false
    );
  });
});
