import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import logger from '../src/utils/logger.js';
import N8NClient from '../src/utils/n8n-client.js';

/** What n8n got, and what it answers with: one status after the other, then the last one again. */
interface Got {
  path?: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
}
let got: Got[];
let answers: { status: number; body?: string; type?: string; silent?: boolean }[];
let n8n: http.Server;
let url: string;

beforeEach(async () => {
  vi.clearAllMocks();
  got = [];
  answers = [{ status: 200, body: '{"response":"hi"}' }];
  n8n = http.createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    got.push({ path: req.url, headers: req.headers, body: JSON.parse(text) });
    const { status, body, type = 'application/json', silent } =
      answers.length > 1 ? answers.shift()! : answers[0];
    if (!silent) res.writeHead(status, { 'content-type': type }).end(body);
  });
  await new Promise<void>((resolve) => n8n.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(n8n.address() as AddressInfo).port}/webhook/secret-path`;
});

afterEach(() => {
  n8n.closeAllConnections();
  n8n.close();
});

const send = (client = new N8NClient(url, 'the key', { retryDelay: 1 })) =>
  client.sendMessage('user-1', 'alice', 'hello', 'guild-1');

describe('a message to the workflow', () => {
  it('says whose it is, from where and when, and shows the key', async () => {
    const before = Date.now();

    expect(await send()).toEqual({ success: true, data: { response: 'hi' }, status: 200 });

    expect(got).toHaveLength(1);
    expect(got[0].path).toBe('/webhook/secret-path');
    expect(got[0].headers).toMatchObject({
      'x-api-key': 'the key',
      'content-type': 'application/json',
    });
    const { timestamp, ...rest } = got[0].body;
    expect(rest).toEqual({
      userId: 'user-1',
      userName: 'alice',
      message: 'hello',
      serverId: 'guild-1',
      mode: 'chat',
      platform: 'discord',
    });
    expect(Date.parse(timestamp as string)).toBeGreaterThanOrEqual(before);
  });

  it('shows no key when there is none', async () => {
    await send(new N8NClient(url));

    expect(got[0].headers).not.toHaveProperty('x-api-key');
  });

  it('brings along what was said before, if anything was', async () => {
    const client = new N8NClient(url);
    const context = [
      {
        user_message: 'my name is Alice',
        ai_response: 'hello Alice',
        timestamp: new Date('2026-06-01T12:00:00Z'),
      },
    ];

    await client.sendMessage('user-1', 'alice', 'who am I?', 'guild-1', 'code', context);
    await client.sendMessage('user-1', 'alice', 'who am I?', 'guild-1', 'code', []);
    await client.sendMessage('user-1', 'alice', 'who am I?', 'guild-1', 'code', null);

    expect(got[0].body).toMatchObject({
      mode: 'code',
      conversationContext: [
        {
          userMessage: 'my name is Alice',
          aiResponse: 'hello Alice',
          timestamp: '2026-06-01T12:00:00.000Z',
        },
      ],
    });
    expect(got[1].body).not.toHaveProperty('conversationContext');
    expect(got[2].body).not.toHaveProperty('conversationContext');
  });

  it.each([
    ['who sent it', ['', 'alice', 'hello']],
    ['their name', ['user-1', '', 'hello']],
    ['what it says', ['user-1', 'alice', '']],
  ])('is not sent without %s', async (_title, [id, name, text]) => {
    expect(await new N8NClient(url).sendMessage(id, name, text, 'guild-1')).toEqual({
      success: false,
      error: 'Invalid input parameters',
    });
    expect(got).toEqual([]);
  });

  it('may be answered with nothing, or with plain text', async () => {
    answers = [{ status: 200 }, { status: 200, body: 'just text', type: 'text/plain' }];

    expect(await send()).toEqual({ success: true, data: '', status: 200 });
    expect(await send()).toEqual({ success: true, data: 'just text', status: 200 });
  });
});

describe('a message the workflow does not take', () => {
  it.each([500, 502, 503, 429])('is sent again after a %d, until it is taken', async (status) => {
    answers = [{ status }, { status }, { status: 200, body: '{"response":"hi"}' }];

    expect(await send()).toMatchObject({ success: true, data: { response: 'hi' } });
    expect(got).toHaveLength(3);
    expect(got[2].body).toEqual(got[0].body);
  });

  it.each([400, 401, 403, 404])('is not sent again after a %d: it would be the same', async (status) => {
    answers = [{ status }];

    expect(await send()).toEqual({
      success: false,
      status,
      error: `Request failed with status code ${status}`,
      isRetryable: false,
    });
    expect(got).toHaveLength(1);
  });

  it('is given up after three more tries', async () => {
    answers = [{ status: 500 }];

    expect(await send()).toMatchObject({ success: false, status: 500, isRetryable: true });
    expect(got).toHaveLength(4);
  });

  it('is sent as often as the client was told', async () => {
    answers = [{ status: 500 }];

    await send(new N8NClient(url, '', { retryDelay: 1, maxRetries: 0 }));

    expect(got).toHaveLength(1);
  });

  it('is not sent again when no answer came in time: n8n is still at it', async () => {
    answers = [{ status: 200, silent: true }];

    const result = await send(new N8NClient(url, '', { retryDelay: 1, timeout: 50 }));

    expect(result).toMatchObject({ success: false, status: undefined, isRetryable: false });
    // The word the assistant looks for.
    expect(result.error).toContain('timeout');
    expect(got).toHaveLength(1);
  });

  it('is given two minutes for its answer, unless the client was told otherwise', () => {
    const timeoutOf = (client: N8NClient) =>
      (client as unknown as { client: { defaults: { timeout: number } } }).client.defaults.timeout;

    expect(timeoutOf(new N8NClient(url))).toBe(2 * 60 * 1000);
    expect(timeoutOf(new N8NClient(url, '', { timeout: 5 }))).toBe(5);
  });

  it.each(['ECONNABORTED', 'ETIMEDOUT'])('is not sent again after %s', async (code) => {
    const client = new N8NClient(url, '', { retryDelay: 1 });
    const post = vi.fn().mockRejectedValue(Object.assign(new Error('timeout'), { code }));
    (client as unknown as { client: { post: unknown } }).client.post = post;

    expect(await send(client)).toMatchObject({ success: false, isRetryable: false });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('is sent again when n8n could not be reached', async () => {
    n8n.close();

    const result = await send(new N8NClient(url, '', { retryDelay: 1 }));

    expect(result).toMatchObject({ success: false, status: undefined, isRetryable: true });
    expect(result.error).toContain('ECONNREFUSED');
    expect(logger.error).toHaveBeenCalledTimes(4);
  });

  it('waits twice as long before every further try', async () => {
    answers = [{ status: 500 }];
    const waits: number[] = [];
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((then: () => void, ms = 0) => {
      if (ms >= 1000 && ms <= 4000) waits.push(ms);
      queueMicrotask(then);
      return 0;
    }) as never);
    try {
      const client = new N8NClient(url);
      // The server is not needed for this, and it would need the timers.
      const post = vi.fn().mockRejectedValue({ message: 'no', response: { status: 500 } });
      (client as unknown as { client: { post: unknown } }).client.post = post;
      await send(client);

      expect(post).toHaveBeenCalledTimes(4);
      expect(waits).toEqual([1000, 2000, 4000]);
    } finally {
      vi.restoreAllMocks();
    }
  });
});

it('never writes the address of the webhook or the key into the log', async () => {
  answers = [{ status: 500 }];
  await send();
  answers = [{ status: 200, body: '{"response":"hi"}' }];
  await send();

  const logged = JSON.stringify(
    [logger.info, logger.warn, logger.error, logger.debug].map((one) => vi.mocked(one).mock.calls)
  );
  expect(logged).toContain('[REDACTED]');
  expect(logged).not.toMatch(/secret-path|the key/);
});

it('writes no more than 100 characters of the answer into the log', async () => {
  answers = [{ status: 200, body: JSON.stringify({ response: 'x'.repeat(1000) }) }];
  await send();

  const logged = JSON.stringify(vi.mocked(logger.debug).mock.calls);
  expect(logged).toContain('x'.repeat(80));
  expect(logged).not.toContain('x'.repeat(101));
});
