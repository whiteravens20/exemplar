import { ServerResponse, IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  appendSetCookie,
  parseCookies,
  serializeCookie,
} from '../src/api/dashboard/http-helpers.js';
import {
  signState,
  signValue,
  verifySession,
  verifyState,
  verifyValue,
} from '../src/api/dashboard/session.js';

const SECRET = 'a secret of more than thirty-two characters';

describe('the cookies a browser sends', () => {
  it('are those with a name and a value, and nothing else', () => {
    expect(parseCookies('no value; =no name;; a=1; b=x=y')).toEqual(
      new Map([
        ['a', '1'],
        ['b', 'x=y'],
      ])
    );
  });

  it('are read as they were written', () => {
    const value = 'a b;c=d,"é"';
    const [pair] = serializeCookie('name', value).split('; ');

    expect(parseCookies(pair).get('name')).toBe(value);
  });
});

describe('the cookies an answer sets', () => {
  it('are all sent, one after the other', () => {
    const response = new ServerResponse(new IncomingMessage(new Socket()));

    for (const cookie of ['a=1', 'b=2', 'c=3']) appendSetCookie(response as never, cookie);

    expect(response.getHeader('Set-Cookie')).toEqual(['a=1', 'b=2', 'c=3']);
  });

  it('are out of reach of scripts, unless told otherwise', () => {
    expect(serializeCookie('a', '1', { path: '/x', sameSite: 'Strict' })).toBe(
      'a=1; Path=/x; SameSite=Strict; HttpOnly'
    );
    expect(serializeCookie('a', '1', { httpOnly: false })).toBe('a=1; Path=/; SameSite=Lax');
  });
});

describe('the state of a sign-in', () => {
  afterEach(() => vi.useRealTimers());

  it('counts for ten minutes, as its cookie does', () => {
    vi.useFakeTimers({ now: new Date('2026-06-01T12:00:00Z') });
    const state = signState('nonce', SECRET);

    vi.advanceTimersByTime(600_000);
    expect(verifyState(state, 'nonce', SECRET)).toBe(true);
    vi.advanceTimersByTime(1_000);
    expect(verifyState(state, 'nonce', SECRET)).toBe(false);
  });
});

describe('a signed value', () => {
  /** What the bot itself would sign, had it been given this. */
  const signed = (text: string) => {
    const [, signature] = signValue(JSON.parse(text), SECRET).split('.');
    return `${Buffer.from(text).toString('base64url')}.${signature}`;
  };

  it('that was altered after it was signed is none', () => {
    expect(verifyValue(signed('{"a":1}'), SECRET)).toEqual({ a: 1 });
    // The same to a reader of JSON, and not the same to the signature.
    expect(verifyValue(signed('{ "a": 1 }'), SECRET)).toBeNull();
    expect(verifyValue(`.${signValue({}, SECRET).split('.')[1]}`, SECRET)).toBeNull();
  });

  it.each([
    ['of a number in place of a name', { username: 5 }],
    ['of a word in place of a yes or no', { authorized: 'yes' }],
    ['that does not say who is an administrator', { isAdmin: undefined }],
    ['without an end', { exp: undefined }],
    ['without a user', { userId: undefined }],
  ])('%s is no session', (_title, change) => {
    const session = {
      userId: 'user-1',
      username: 'alice',
      authorized: true,
      isAdmin: false,
      exp: Math.floor(Date.now() / 1000) + 60,
    };

    expect(verifySession(signValue(session, SECRET), SECRET)).toEqual(session);
    expect(verifySession(signValue({ ...session, ...change }, SECRET), SECRET)).toBeNull();
  });
});
