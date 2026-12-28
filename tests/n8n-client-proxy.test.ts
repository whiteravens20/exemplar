import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, vi } from 'vitest';

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import N8NClient from '../src/utils/n8n-client.js';

describe('a request the proxy in front of n8n gave up waiting for', () => {
  /** One message to a proxy that answers `status`: how often it is sent, and what comes of it. */
  async function send(status: number) {
    let requests = 0;
    const proxy = http.createServer((req, res) => {
      requests++;
      req.resume();
      res.writeHead(status).end();
    });
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    const { port } = proxy.address() as AddressInfo;

    const client = new N8NClient(`http://127.0.0.1:${port}/webhook/x`, '', { retryDelay: 1 });
    const result = await client.sendMessage('user-1', 'alice', 'hello', 'guild-1');
    proxy.close();

    expect(result).toMatchObject({ success: false, status });
    return { requests, error: result.error };
  }

  it('is not sent again', async () => {
    expect(await send(504)).toMatchObject({ requests: 1 });
    // Cloudflare has a status of its own for it.
    expect(await send(524)).toMatchObject({ requests: 1 });
  });

  it('is told as a timeout, by the word the assistant looks for', async () => {
    expect((await send(504)).error).toContain('timeout');
    expect((await send(500)).error).not.toContain('timeout');
  });

  it('is sent again after a 503, which nobody has started on', async () => {
    expect(await send(503)).toMatchObject({ requests: 4 });
  });
});
