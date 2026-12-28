import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const SECOND = 1000;

vi.mock('../src/utils/n8n-client.js', () => ({
  default: class {
    sendMessage = async () => ({ success: true, data: { response: 'Here you go.' } });
  },
}));
vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
// A database that does not answer: the pool gives up after DB_CONNECTION_TIMEOUT, five seconds unless
// it is set, and the limit is then kept in memory.
vi.mock('../src/db/repositories/rate-limit-repository.js', () => ({
  default: {
    checkAndUpdateLimit: () =>
      new Promise((resolve) => setTimeout(() => resolve(null), 5 * SECOND)),
  },
}));

import codeCommand from '../src/slashcommands/code.js';

describe('/code while the database does not answer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('gives Discord its first answer within three seconds', async () => {
    const asked = Date.now();
    const first = vi.fn(async () => {
      if (Date.now() - asked > 3 * SECOND) throw new Error('Unknown interaction');
    });
    const editReply = vi.fn().mockResolvedValue(undefined);
    const outcome = codeCommand
      .execute({
        user: { id: 'user-1', username: 'alice' },
        client: { guilds: { cache: new Map() } },
        options: { getString: () => 'sort a list in Python' },
        reply: first,
        deferReply: first,
        editReply,
        followUp: vi.fn().mockResolvedValue(undefined),
      } as never)
      .then(
        () => 'answered',
        (error: Error) => error.message
      );
    await vi.advanceTimersByTimeAsync(10 * SECOND);

    expect(await outcome).toBe('answered');
    expect(editReply).toHaveBeenCalled();
  });
});
