import fs from 'node:fs';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// migrate.ts works through the migrations when it is loaded, against the
// database of the settings; here one that only takes note of what it is sent.
const { sent, pool, client, opened } = vi.hoisted(() => {
  const all: unknown[][] = [];
  return {
    sent: all,
    pool: { query: vi.fn(), connect: vi.fn(), end: vi.fn() },
    client: { query: vi.fn(), release: vi.fn() },
    opened: vi.fn(),
  };
});
vi.mock('pg', () => ({
  default: {
    Pool: function (config: unknown) {
      opened(config);
      return pool;
    },
  },
}));
// The settings of whoever runs the tests are none of theirs.
vi.mock('dotenv/config', () => ({}));

const FOLDER = new URL('../migrations/', import.meta.url);
const FILES = fs
  .readdirSync(FOLDER)
  .filter((file) => file.endsWith('.sql'))
  .sort();
const LAST = FILES[FILES.length - 1];
const textOf = (file: string) => fs.readFileSync(new URL(file, FOLDER), 'utf8');
const RECORD = 'INSERT INTO schema_migrations (migration_name) VALUES ($1)';

/** What the database says has been run, and what it answers a statement with. */
let known: string[];
let refuses: string | null;
const answer = async (sql: string, params?: unknown[]) => {
  sent.push(params ? [sql.trim(), params] : [sql.trim()]);
  if (sql === refuses) throw new Error('syntax error at or near "TABEL"');
  return { rows: known.map((migration_name) => ({ migration_name })) };
};
/** One migration from its beginning to its end. */
const whole = (file: string) => [['BEGIN'], [textOf(file).trim()], [RECORD, [file]], ['COMMIT']];

const said = () => vi.mocked(console.log).mock.calls.join('\n');
const exit = vi.fn();
const argv = process.argv;

async function run(...words: string[]) {
  process.argv = ['node', 'migrate.js', ...words];
  vi.resetModules();
  await import('../src/scripts/migrate.js');
  await vi.waitFor(() => expect(pool.end).toHaveBeenCalled());
}

beforeEach(() => {
  vi.resetAllMocks();
  sent.length = 0;
  known = [];
  refuses = null;
  pool.query.mockImplementation(answer);
  client.query.mockImplementation(answer);
  pool.connect.mockResolvedValue(client);
  vi.spyOn(console, 'log').mockReturnValue(undefined);
  vi.spyOn(console, 'error').mockReturnValue(undefined);
  vi.spyOn(process, 'exit').mockImplementation(exit as never);
  for (const name of ['HOST', 'PORT', 'NAME', 'USER', 'PASSWORD', 'SSL', 'SSL_REJECT_UNAUTHORIZED'])
    vi.stubEnv(`DB_${name}`, undefined);
});

afterEach(() => {
  process.argv = argv;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('migrate up', () => {
  it.each([['up'], []])('runs every migration in its order, each as a whole', async (...words) => {
    await run(...(words as string[]));

    const [[table], [select], ...rest] = sent;
    expect(table).toMatch(/^CREATE TABLE IF NOT EXISTS schema_migrations \(/);
    expect(select).toBe('SELECT migration_name FROM schema_migrations');
    expect(rest).toEqual(FILES.flatMap(whole));
    expect(exit).not.toHaveBeenCalled();
    expect(said()).toContain('Migration process completed successfully');
  });

  it('keeps all statements of a migration on one connection, and gives it back', async () => {
    await run('up');

    // The pool may hand every statement to another one.
    expect(client.query).toHaveBeenCalledTimes(4 * FILES.length);
    expect(pool.connect).toHaveBeenCalledTimes(FILES.length);
    expect(client.release).toHaveBeenCalledTimes(FILES.length);
  });

  it('runs none a second time', async () => {
    known = FILES.slice(0, -1);

    await run('up');

    expect(sent.slice(2)).toEqual(whole(LAST));
    expect(said()).toContain(`- Migration ${FILES[0]} already executed`);
    expect(said()).toContain(`✓ Migration ${LAST} completed`);
  });

  it('takes one that fails back and stops there, with an exit code that says so', async () => {
    refuses = textOf(FILES[1]);

    await run('up');

    expect(sent.slice(2)).toEqual([...whole(FILES[0]), ['BEGIN'], [refuses.trim()], ['ROLLBACK']]);
    expect(client.release).toHaveBeenCalledTimes(2);
    expect(console.error).toHaveBeenCalledExactlyOnceWith(
      '❌ Migration failed:',
      'syntax error at or near "TABEL"'
    );
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(said()).not.toContain('successfully');
  });
});

describe('migrate down', () => {
  it('forgets the last migration, and says that its tables are still there', async () => {
    known = [LAST];

    await run('down');

    expect(sent.slice(1)).toEqual([
      ['SELECT migration_name FROM schema_migrations ORDER BY executed_at DESC LIMIT 1'],
      ['DELETE FROM schema_migrations WHERE migration_name = $1', [LAST]],
    ]);
    expect(said()).toContain(`✓ Migration ${LAST} rolled back (tracking only)`);
    expect(said()).toContain('Manual database cleanup may be required');
    expect(exit).not.toHaveBeenCalled();
  });

  it('has nothing to forget in a new database', async () => {
    await run('down');

    expect(sent).toHaveLength(2);
    expect(said()).toContain('No migrations to roll back');
  });
});

it('touches nothing when it is told to go another way', async () => {
  // The real one does not come back.
  exit.mockImplementation(() => {
    throw new Error('gone');
  });

  await expect(run('sideways')).rejects.toThrow('gone');

  expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  expect(console.error).toHaveBeenCalledWith(
    'Usage: node dist/scripts/migrate.js [up|down]'
  );
  expect(sent).toEqual([]);
});

describe('the database it goes to', () => {
  it('is the one of the example when nothing is set', async () => {
    await run('up');

    expect(opened).toHaveBeenCalledExactlyOnceWith({
      host: 'localhost',
      port: 5432,
      database: 'discord_bot',
      user: 'bot_user',
      password: undefined,
    });
  });

  it('is the one of the settings', async () => {
    vi.stubEnv('DB_HOST', 'db.example.com');
    vi.stubEnv('DB_PORT', '6543');
    vi.stubEnv('DB_NAME', 'bot');
    vi.stubEnv('DB_USER', 'someone');
    vi.stubEnv('DB_PASSWORD', 'word');

    await run('up');

    expect(opened).toHaveBeenCalledExactlyOnceWith({
      host: 'db.example.com',
      port: 6543,
      database: 'bot',
      user: 'someone',
      password: 'word',
    });
  });

  it.each([
    [undefined, true],
    ['true', true],
    ['false', false],
  ])('has to show its certificate over TLS, unless told otherwise: %s', async (value, checked) => {
    vi.stubEnv('DB_SSL', 'true');
    vi.stubEnv('DB_SSL_REJECT_UNAUTHORIZED', value);

    await run('up');

    expect(opened).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ ssl: { rejectUnauthorized: checked } })
    );
  });
});
