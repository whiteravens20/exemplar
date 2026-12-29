import { describe, it, expect, vi, beforeEach } from 'vitest';

const { db, client } = vi.hoisted(() => {
  const client = { query: vi.fn() };
  return {
    client,
    db: { isAvailable: vi.fn(), query: vi.fn(), transaction: vi.fn() },
  };
});

vi.mock('../src/db/connection.js', () => ({ default: db }));
vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import conversations from '../src/db/repositories/conversation-repository.js';

/** n8n makes its table on first use, and only in the database its credential points to. */
let n8nKeepsItsMemoryHere: boolean;
/** How many rows each table has of the user, or in all; null as when the driver does not say. */
let own: number | null;
let ofN8n: number | null;

const asked = () => db.query.mock.calls.map(([sql]) => (sql as string).trim());

beforeEach(() => {
  vi.resetAllMocks();
  n8nKeepsItsMemoryHere = false;
  own = 2;
  ofN8n = 5;
  db.isAvailable.mockReturnValue(true);
  db.query.mockImplementation(async (sql: string) => {
    if (sql.includes("to_regclass('n8n_chat_histories')")) {
      return { rows: [{ present: n8nKeepsItsMemoryHere }] };
    }
    if (sql.startsWith('DELETE FROM conversations')) return { rowCount: own };
    if (sql.startsWith('DELETE FROM n8n_chat_histories')) return { rowCount: ofN8n };
    return { rows: [] };
  });
  db.transaction.mockImplementation((work: (tx: typeof client) => unknown) => work(client));
  client.query.mockImplementation(async (sql: string) =>
    sql.includes('COUNT')
      ? { rows: [{ bot_count: String(own), n8n_count: sql.includes('n8n_chat') ? String(ofN8n) : '0' }] }
      : { rows: [] }
  );
});

describe('a conversation', () => {
  it('is saved with both sides of it', async () => {
    expect(await conversations.saveMessage('user-1', 'ann', 'hello', 'hi there')).toBe(true);
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO conversations'), [
      'user-1',
      'ann',
      'hello',
      'hi there',
    ]);
  });

  it('is read as far back as it was asked for, twenty messages by itself', async () => {
    const rows = [{ user_message: 'hello', ai_response: 'hi', timestamp: new Date() }];
    db.query.mockResolvedValue({ rows });

    expect(await conversations.getRecentMessages('user-1', 4)).toBe(rows);
    expect(db.query).toHaveBeenLastCalledWith('SELECT * FROM get_user_context($1, $2)', ['user-1', 4]);
    await conversations.getRecentMessages('user-1');
    expect(db.query).toHaveBeenLastCalledWith(expect.any(String), ['user-1', 20]);
  });
});

describe('flushing the conversations of one user', () => {
  it('leaves n8n alone when it keeps its memory somewhere else', async () => {
    expect(await conversations.flushUserConversations('user-1')).toBe(2);

    expect(db.query).toHaveBeenCalledWith(
      expect.stringMatching(/^DELETE FROM conversations\s+WHERE user_id = \(SELECT id FROM users/),
      ['user-1']
    );
    expect(asked().filter((sql) => sql.startsWith('DELETE FROM n8n'))).toEqual([]);
  });

  it('removes the memory of n8n too when it is kept here, of that user alone', async () => {
    n8nKeepsItsMemoryHere = true;

    expect(await conversations.flushUserConversations('user-1')).toBe(7);
    expect(db.query).toHaveBeenLastCalledWith(
      expect.stringMatching(/^DELETE FROM n8n_chat_histories\s+WHERE session_id = \$1$/),
      ['user-1']
    );
  });

  it('counts what the driver does not count as nothing', async () => {
    n8nKeepsItsMemoryHere = true;
    own = null;
    expect(await conversations.flushUserConversations('user-1')).toBe(5);
    ofN8n = null;
    expect(await conversations.flushUserConversations('user-1')).toBe(0);
  });

  it('takes no answer about the table of n8n for a no', async () => {
    db.query.mockImplementation(async (sql: string) =>
      sql.startsWith('DELETE FROM conversations') ? { rowCount: 2 } : { rows: [] }
    );
    expect(await conversations.flushUserConversations('user-1')).toBe(2);
  });
});

describe('flushing everything', () => {
  const statements = () => client.query.mock.calls.map(([sql]) => sql as string);

  it('counts first and clears then, in one transaction', async () => {
    expect(await conversations.flushAll()).toBe(2);

    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(statements()).toEqual([
      expect.stringMatching(/^SELECT COUNT\(\*\) as bot_count/),
      'TRUNCATE conversations, rate_limits, message_stats, command_usage',
    ]);
  });

  it('clears the memory of n8n too when it is kept here, and counts both', async () => {
    n8nKeepsItsMemoryHere = true;

    expect(await conversations.flushAll()).toBe(7);
    expect(statements()[1]).toBe(
      'TRUNCATE conversations, rate_limits, message_stats, command_usage, n8n_chat_histories'
    );
  });
});

// A command that says "0 deleted" would be believed. null is told as a failure.
describe.each<[string, () => Promise<unknown>, unknown]>([
  ['saveMessage', () => conversations.saveMessage('user-1', 'ann', 'hello', 'hi'), false],
  ['getRecentMessages', () => conversations.getRecentMessages('user-1'), null],
  ['flushUserConversations', () => conversations.flushUserConversations('user-1'), null],
  ['flushAll', () => conversations.flushAll(), null],
])('%s without a database', (_name, ask, without) => {
  it('asks nothing when there is none', async () => {
    db.isAvailable.mockReturnValue(false);

    expect(await ask()).toBe(without);
    expect(db.query).not.toHaveBeenCalled();
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('says so, and does not throw, when it does not answer', async () => {
    db.query.mockRejectedValue(new Error('Connection terminated unexpectedly'));

    expect(await ask()).toBe(without);
  });
});
