import { describe, it, expect, vi, beforeEach } from 'vitest';

const { client } = vi.hoisted(() => ({
  client: { query: vi.fn(), release: vi.fn(), on: vi.fn(), off: vi.fn() },
}));

vi.mock('pg', () => ({
  default: {
    Pool: class {
      connect = async () => client;
      query = vi.fn().mockResolvedValue({ rows: [] });
      on = vi.fn();
    },
  },
}));
vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import db from '../src/db/connection.js';
import conversationRepo from '../src/db/repositories/conversation-repository.js';

const statements = () => client.query.mock.calls.map(([sql]) => sql as string);

beforeEach(async () => {
  vi.clearAllMocks();
  client.query.mockResolvedValue({ rows: [] });
  await db.initialize();
});

describe('a transaction', () => {
  it('is committed when its work is done', async () => {
    const result = await db.transaction(async (tx) => {
      await tx.query('DELETE FROM a');
      return 'done';
    });

    expect(result).toBe('done');
    expect(statements()).toEqual(['BEGIN', 'DELETE FROM a', 'COMMIT']);
    expect(client.release).toHaveBeenCalledWith(false);
  });

  it('is rolled back when its work fails, and says why', async () => {
    const work = db.transaction(async () => {
      throw new Error('no room');
    });

    await expect(work).rejects.toThrow('no room');
    expect(statements()).toEqual(['BEGIN', 'ROLLBACK']);
    expect(client.release).toHaveBeenCalledWith(false);
  });

  it('does not give a connection back that cannot roll back', async () => {
    client.query.mockImplementation(async (sql: string) => {
      if (sql !== 'BEGIN') throw new Error('Connection terminated unexpectedly');
      return { rows: [] };
    });

    await expect(db.transaction(async (tx) => tx.query('SELECT 1'))).rejects.toThrow(
      'Connection terminated'
    );
    expect(client.release).toHaveBeenCalledWith(true);
  });

  it('hears an error of its connection for as long as it runs', async () => {
    await db.transaction(async () => {
      expect(client.on).toHaveBeenCalledWith('error', expect.any(Function));
      expect(client.off).not.toHaveBeenCalled();
    });
    expect(client.off).toHaveBeenCalledWith('error', client.on.mock.calls[0][1]);
  });
});

describe('/flushdb', () => {
  const counts = { rows: [{ bot_count: '3', n8n_count: '0' }] };

  it('clears everything in one transaction', async () => {
    client.query.mockImplementation(async (sql: string) =>
      sql.includes('COUNT') ? counts : { rows: [] }
    );

    expect(await conversationRepo.flushAll()).toBe(3);

    expect(statements().filter((sql) => sql.startsWith('TRUNCATE'))).toEqual([
      'TRUNCATE conversations, rate_limits, message_stats, command_usage',
    ]);
    expect(statements().at(-1)).toBe('COMMIT');
  });

  it('clears nothing when one of the tables cannot be cleared', async () => {
    client.query.mockImplementation(async (sql: string) => {
      if (sql.startsWith('TRUNCATE')) throw new Error('canceling statement due to lock timeout');
      return sql.includes('COUNT') ? counts : { rows: [] };
    });

    expect(await conversationRepo.flushAll()).toBeNull();

    expect(statements().at(-1)).toBe('ROLLBACK');
    expect(statements()).not.toContain('COMMIT');
  });
});
