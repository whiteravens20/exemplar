import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { exchangeCode, fetchUser } from '../src/api/dashboard/oauth.js';
import logger from '../src/utils/logger.js';

const discord = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', discord);
});
afterEach(() => vi.unstubAllGlobals());

const json = (value: unknown) => new Response(JSON.stringify(value));

/** An answer whose body was not read, and what is told when it is let go. */
function refusal(status: number) {
  const letGo = vi.fn();
  return { response: new Response(new ReadableStream({ cancel: letGo }), { status }), letGo };
}

describe('exchanging the code for a token', () => {
  const exchange = () =>
    exchangeCode({
      code: 'the-code',
      clientId: 'client-1',
      clientSecret: 'the secret & more',
      redirectUri: 'https://dash.example.com/callback',
    });

  it('sends Discord what it asks for, as a form', async () => {
    discord.mockResolvedValue(json({ access_token: 'token-1', token_type: 'Bearer' }));

    expect(await exchange()).toBe('token-1');

    const [url, init] = discord.mock.lastCall as [string, RequestInit];
    expect(url).toBe('https://discord.com/api/oauth2/token');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'content-type': 'application/x-www-form-urlencoded' });
    expect(Object.fromEntries(new URLSearchParams(init.body as string))).toEqual({
      client_id: 'client-1',
      client_secret: 'the secret & more',
      grant_type: 'authorization_code',
      code: 'the-code',
      redirect_uri: 'https://dash.example.com/callback',
    });
  });

  it('gives no token for a code Discord does not take', async () => {
    const { response, letGo } = refusal(400);
    discord.mockResolvedValue(response);

    expect(await exchange()).toBeNull();
    expect(logger.warn).toHaveBeenCalledWith('Discord token exchange failed', { status: 400 });
    expect(letGo).toHaveBeenCalled();
  });

  it('gives no token for an answer without one', async () => {
    discord.mockResolvedValue(json({ error: 'invalid_grant' }));

    expect(await exchange()).toBeNull();
  });

  it('gives no token while Discord cannot be reached', async () => {
    discord.mockRejectedValue(new Error('getaddrinfo ENOTFOUND discord.com'));

    expect(await exchange()).toBeNull();
    expect(logger.error).toHaveBeenCalledWith('Discord token exchange threw', {
      error: 'getaddrinfo ENOTFOUND discord.com',
    });
  });

  it('never writes the secret or the code into the log', async () => {
    discord.mockResolvedValueOnce(refusal(401).response).mockRejectedValueOnce(new Error('gone'));
    await exchange();
    await exchange();

    const logged = JSON.stringify([
      vi.mocked(logger.warn).mock.calls,
      vi.mocked(logger.error).mock.calls,
    ]);
    expect(logged).toContain('gone');
    expect(logged).not.toMatch(/the secret|the-code/);
  });
});

describe('asking who has signed in', () => {
  it('shows Discord the token and gives the profile it answers with', async () => {
    const profile = { id: '123456789012345678', username: 'alice', global_name: 'Alice' };
    discord.mockResolvedValue(json(profile));

    expect(await fetchUser('token-1')).toEqual(profile);
    expect(discord).toHaveBeenCalledExactlyOnceWith('https://discord.com/api/users/@me', {
      headers: { authorization: 'Bearer token-1' },
    });
  });

  it('knows nobody by a token Discord does not take', async () => {
    const { response, letGo } = refusal(401);
    discord.mockResolvedValue(response);

    expect(await fetchUser('expired')).toBeNull();
    expect(logger.warn).toHaveBeenCalledWith('Discord /users/@me failed', { status: 401 });
    expect(letGo).toHaveBeenCalled();
  });

  it.each([null, {}, { username: 'alice' }, { id: 5 }])(
    'knows nobody by a profile without an id: %j',
    async (profile) => {
      discord.mockResolvedValue(json(profile));

      expect(await fetchUser('token-1')).toBeNull();
    }
  );

  it('knows nobody while Discord cannot be reached', async () => {
    discord.mockRejectedValue(new Error('socket hang up'));

    expect(await fetchUser('token-1')).toBeNull();
    expect(logger.error).toHaveBeenCalledWith('Discord /users/@me threw', {
      error: 'socket hang up',
    });
  });
});
