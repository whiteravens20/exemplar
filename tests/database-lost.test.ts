import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import configManager from '../src/config/config.js';
import db from '../src/db/connection.js';
import RateLimiter from '../src/utils/rate-limiter.js';

const message = (type: string, body: string | number[]) => {
  const content = Buffer.from(body as never);
  const length = Buffer.alloc(4);
  length.writeInt32BE(content.length + 4);
  return Buffer.concat([Buffer.from(type), length, content]);
};
const READY = message('Z', 'I');

/** Speaks as much of PostgreSQL's protocol as it takes to go away in the middle of a transaction. */
const database = net.createServer((socket) => {
  let greeted = false;
  socket.on('error', () => undefined);
  socket.on('data', (data) => {
    if (!greeted) {
      greeted = true;
      socket.write(Buffer.concat([message('R', [0, 0, 0, 0]), READY]));
    } else if (data.includes('BEGIN')) {
      socket.destroy();
    } else {
      socket.write(Buffer.concat([message('C', 'SELECT 1\0'), READY]));
    }
  });
});

describe('a database lost in the middle of a transaction', () => {
  // index.ts ends the process on an exception nobody caught.
  const uncaught: Error[] = [];
  let others: NodeJS.UncaughtExceptionListener[];

  beforeEach(async () => {
    others = process.listeners('uncaughtException');
    process.removeAllListeners('uncaughtException');
    process.on('uncaughtException', (error) => uncaught.push(error));
    await new Promise<void>((resolve) => database.listen(0, '127.0.0.1', resolve));
    configManager.config.database.host = '127.0.0.1';
    configManager.config.database.port = (database.address() as AddressInfo).port;
    await db.initialize();
  });

  afterEach(async () => {
    await db.close();
    database.close();
    process.removeAllListeners('uncaughtException');
    for (const listener of others) process.on('uncaughtException', listener);
  });

  it('lets a message through on the limit in memory, and the bot goes on', async () => {
    expect(db.isAvailable()).toBe(true);

    const result = await new RateLimiter(5, 60_000).checkLimit('user-1');

    expect(result).toMatchObject({ allowed: true, remaining: 4 });
    expect(uncaught).toEqual([]);
  });

  it('is left for a new connection, and the next query goes through', async () => {
    await expect(db.transaction(async () => 'never')).rejects.toThrow();

    await expect(db.query('SELECT 1')).resolves.toBeDefined();
    expect(uncaught).toEqual([]);
  });
});
