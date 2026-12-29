import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { pool, opened } = vi.hoisted(() => ({
  pool: { query: vi.fn(), on: vi.fn(), end: vi.fn() },
  opened: vi.fn(),
}));
vi.mock('pg', () => ({
  default: {
    Pool: function (config: unknown) {
      opened(config);
      return pool;
    },
  },
}));
vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type Database = (typeof import('../src/db/connection.js'))['default'];
let db: Database;
let logger: typeof import('../src/utils/logger.js').default;
let settings: (typeof import('../src/config/config.js'))['default']['config']['database'];

beforeEach(async () => {
  vi.resetModules();
  ({ default: db } = await import('../src/db/connection.js'));
  ({ default: logger } = await import('../src/utils/logger.js'));
  ({ database: settings } = (await import('../src/config/config.js')).default.config);
  vi.resetAllMocks();
  pool.query.mockResolvedValue({ rows: [{ one: 1 }] });
  Object.assign(settings, {
    host: 'db.example.com',
    port: 6543,
    name: 'bot',
    user: 'someone',
    password: 'the password',
    ssl: false,
    maxConnections: 7,
    idleTimeoutMs: 1000,
    connectionTimeoutMs: 2000,
  });
  vi.useFakeTimers();
});
afterEach(async () => {
  await db.close();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('the connection to the database', () => {
  it('goes where the settings say, and lets no statement run for ever', async () => {
    await db.initialize();

    expect(opened).toHaveBeenCalledExactlyOnceWith({
      host: 'db.example.com',
      port: 6543,
      database: 'bot',
      user: 'someone',
      password: 'the password',
      max: 7,
      idleTimeoutMillis: 1000,
      connectionTimeoutMillis: 2000,
      statement_timeout: 30_000,
    });
    expect(pool.query).toHaveBeenCalledExactlyOnceWith('SELECT 1');
    expect(db.isAvailable()).toBe(true);
    expect(logger.info).toHaveBeenCalledExactlyOnceWith(
      'Database connection established successfully',
      { host: 'db.example.com', database: 'bot' }
    );
  });

  it.each([
    [undefined, true],
    ['true', true],
    ['false', false],
  ])('asks for the certificate over TLS, unless told otherwise: %s', async (value, checked) => {
    vi.stubEnv('DB_SSL_REJECT_UNAUTHORIZED', value);
    settings.ssl = true;

    await db.initialize();

    expect(opened).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ ssl: { rejectUnauthorized: checked } })
    );
  });

  it('is not there before the start, and says so', async () => {
    expect(db.isAvailable()).toBe(false);
    expect(() => db.getPool()).toThrow('Call initialize() first');
    await expect(db.query('SELECT 1')).rejects.toThrow('Database connection not available');
    expect(pool.query).not.toHaveBeenCalled();
  });

  it('outlives the loss of one that was not in use', async () => {
    await db.initialize();
    const [event, listener] = pool.on.mock.lastCall as [string, (error: Error) => void];
    expect(event).toBe('error');

    // Without anyone who listens, this error would end the bot.
    listener(new Error('terminating connection due to administrator command'));

    expect(db.isAvailable()).toBe(true);
    expect(logger.error).toHaveBeenCalledExactlyOnceWith('Unexpected database pool error', {
      error: 'terminating connection due to administrator command',
      stack: expect.any(String),
    });
  });

  it('is gone once it was closed', async () => {
    await db.initialize();

    await db.close();

    expect(pool.end).toHaveBeenCalledTimes(1);
    expect(db.isAvailable()).toBe(false);
    expect(logger.info).toHaveBeenLastCalledWith('Database connection pool closed');
  });

  it('can be closed before it was opened', async () => {
    await db.close();

    expect(pool.end).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
  });
});

describe('a statement', () => {
  it('is sent with its values, and answered', async () => {
    await db.initialize();

    expect(await db.query('SELECT $1', [5])).toEqual({ rows: [{ one: 1 }] });
    expect(pool.query).toHaveBeenLastCalledWith('SELECT $1', [5]);
  });

  it('that fails is written down without its values, and the caller is told', async () => {
    await db.initialize();
    pool.query.mockRejectedValue(new Error('duplicate key'));
    const sql = `INSERT INTO users ${'x'.repeat(200)}`;

    await expect(db.query(sql, ['private'])).rejects.toThrow('duplicate key');

    expect(logger.error).toHaveBeenCalledExactlyOnceWith('Database query failed', {
      error: 'duplicate key',
      query: sql.slice(0, 100),
    });
  });
});

describe('a start without the database', () => {
  it('tries three times more, five seconds apart, and then starts the bot without it', async () => {
    pool.query.mockRejectedValue(new Error('ECONNREFUSED'));
    let started = false;
    const start = db.initialize().then(() => (started = true));

    await vi.advanceTimersByTimeAsync(14_999);
    expect(pool.query).toHaveBeenCalledTimes(3);
    expect(started).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await start;

    expect(pool.query).toHaveBeenCalledTimes(4);
    expect(db.isAvailable()).toBe(false);
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      'Database connection unavailable - operating in degraded mode',
      expect.any(Object)
    );
  });

  it('is over with the first try that works', async () => {
    pool.query.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const start = db.initialize();
    await vi.advanceTimersByTimeAsync(5_000);
    await start;

    expect(db.isAvailable()).toBe(true);
    // Nobody looks for a database that is there.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(pool.query).toHaveBeenCalledTimes(2);
  });

  it('tells everybody who waits for the database, also after one of them failed', async () => {
    pool.query.mockRejectedValue(new Error('ECONNREFUSED'));
    const start = db.initialize();
    await vi.advanceTimersByTimeAsync(15_000);
    await start;
    vi.mocked(logger.error).mockClear();
    const second = vi.fn();
    db.onReconnect(() => {
      throw new Error('not my day');
    });
    db.onReconnect(second);

    pool.query.mockResolvedValue({ rows: [] });
    await vi.advanceTimersByTimeAsync(30_000);

    expect(second).toHaveBeenCalledTimes(1);
    expect(db.isAvailable()).toBe(true);
    expect(logger.error).toHaveBeenCalledExactlyOnceWith('Database reconnect listener failed', {
      error: 'not my day',
    });
  });

  it('stops looking for it when the bot is stopped', async () => {
    pool.query.mockRejectedValue(new Error('ECONNREFUSED'));
    const start = db.initialize();
    await vi.advanceTimersByTimeAsync(15_000);
    await start;
    await db.close();
    pool.query.mockClear();

    await vi.advanceTimersByTimeAsync(120_000);

    expect(pool.query).not.toHaveBeenCalled();
  });
});
