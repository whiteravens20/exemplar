import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PermissionsBitField } from 'discord.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../src/db/connection.js', () => ({
  default: { isAvailable: () => true, query: vi.fn() },
}));
vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import DashboardServer from '../src/api/dashboard/server.js';
import { signSession, verifySession, verifyState } from '../src/api/dashboard/session.js';
import configManager from '../src/config/config.js';
import moderationLog from '../src/db/repositories/moderation-log-repository.js';
import warnings from '../src/db/repositories/warning-repository.js';
import { stringsFor, t } from '../src/utils/i18n.js';
import logger from '../src/utils/logger.js';

const SECRET = 'a secret of more than thirty-two characters';
const STAFF = '123456789012345678';
const MEMBER = '223456789012345678';
const CHANNEL = '323456789012345678';
const MINUTE = 60 * 1000;

/** The test's own way to the dashboard; the global one leads the dashboard to Discord. */
const request = globalThis.fetch;
const discord = vi.fn();

const roles = (...ids: string[]) => ({ cache: new Map(ids.map((id) => [id, {}])) });
const nobodySpecial = () => ({
  permissions: new PermissionsBitField(0n),
  roles: roles('every-member'),
  user: { tag: 'alice#0001' },
  communicationDisabledUntilTimestamp: null as number | null,
});

let members: Map<string, ReturnType<typeof nobodySpecial>>;
const guild = {
  ownerId: 'the-owner',
  members: { fetch: vi.fn() },
  bans: { fetch: vi.fn() },
};
const guilds = new Map<string, unknown>();

let dashboard: DashboardServer;
let base: string;

async function start() {
  dashboard = new DashboardServer({ guilds: { cache: guilds } } as never);
  await dashboard.start();
  const { server } = dashboard as unknown as { server: Server };
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeEach(async () => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', discord);

  members = new Map([
    [STAFF, { ...nobodySpecial(), roles: roles('staff') }],
    [MEMBER, nobodySpecial()],
  ]);
  guild.members.fetch.mockImplementation(async (id: string) => {
    const member = members.get(id);
    if (!member) throw new Error('Unknown Member');
    return member;
  });
  guild.bans.fetch.mockRejectedValue(new Error('Unknown Ban'));
  guilds.clear();
  guilds.set('guild-1', guild);

  Object.assign(configManager.config.discord, { serverId: 'guild-1', clientId: 'client-1' });
  Object.assign(configManager.config.dashboard, {
    port: 0,
    oauthClientSecret: 'client secret',
    oauthRedirectUri: 'https://dash.example.com/callback',
    publicBaseUrl: 'https://dash.example.com',
    sessionSecret: SECRET,
    sessionTtlSeconds: 3600,
    allowedRoles: ['staff'],
    cookieSecure: false,
  });
  await start();
});

afterEach(async () => {
  await dashboard.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const session = (userId = STAFF, more = {}) =>
  `dash_session=${signSession(
    { userId, username: 'alice', authorized: true, isAdmin: false, ...more },
    SECRET,
    3600
  )}`;

const get = (path: string, headers: Record<string, string> = {}) =>
  request(base + path, { headers, redirect: 'manual' });

const asStaff = async (path: string) => {
  const response = await get(path, { cookie: session() });
  return { status: response.status, body: await response.json() };
};

/** The cookies an answer sets: name → value and attributes. */
const cookiesOf = (response: Response) =>
  new Map(
    response.headers.getSetCookie().map((line) => {
      const [pair, ...attributes] = line.split('; ');
      const at = pair.indexOf('=');
      return [pair.slice(0, at), { value: decodeURIComponent(pair.slice(at + 1)), attributes }];
    })
  );

describe('signing in', () => {
  it('sends the visitor to Discord with a state only their browser can answer for', async () => {
    const response = await get('/login');

    expect(response.status).toBe(302);
    const url = new URL(response.headers.get('location') as string);
    expect(url.origin + url.pathname).toBe('https://discord.com/api/oauth2/authorize');
    const { state, ...rest } = Object.fromEntries(url.searchParams);
    expect(rest).toEqual({
      client_id: 'client-1',
      redirect_uri: 'https://dash.example.com/callback',
      response_type: 'code',
      scope: 'identify',
      prompt: 'none',
    });

    const cookie = cookiesOf(response).get('dash_state');
    expect(cookie?.attributes).toEqual(['Path=/', 'SameSite=Lax', 'HttpOnly', 'Max-Age=600']);
    expect(verifyState(state, cookie?.value, SECRET)).toBe(true);
  });

  it('makes a new state for every try', async () => {
    const values = new Set<string | undefined>();
    for (let i = 0; i < 3; i++) values.add(cookiesOf(await get('/login')).get('dash_state')?.value);

    expect(values.size).toBe(3);
  });

  it('sends one who has signed in to the page', async () => {
    const response = await get('/login', { cookie: session() });

    expect([response.status, response.headers.get('location')]).toEqual([302, '/']);
  });
});

describe('coming back from Discord', () => {
  const answer = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

  /** Goes to Discord and comes back with what the visitor then brings along. */
  async function comeBack(change: { query?: (state: string) => string; cookie?: string } = {}) {
    const response = await get('/login');
    const state = new URL(response.headers.get('location') as string).searchParams.get('state');
    const nonce = cookiesOf(response).get('dash_state')?.value;
    const query = change.query ?? ((value: string) => `?code=the-code&state=${value}`);
    return get(`/callback${query(state as string)}`, {
      cookie: change.cookie ?? `dash_state=${nonce}`,
    });
  }

  const signsIn = (id: string, names = {}) =>
    discord
      .mockResolvedValueOnce(answer({ access_token: 'token-1' }))
      .mockResolvedValueOnce(answer({ id, username: 'alice', ...names }));

  it('opens a session that lasts as long as the setting says', async () => {
    signsIn(STAFF, { global_name: 'Alice' });

    const response = await comeBack();

    expect([response.status, response.headers.get('location')]).toEqual([302, '/']);
    const cookies = cookiesOf(response);
    expect(cookies.get('dash_session')?.attributes).toEqual([
      'Path=/',
      'SameSite=Lax',
      'HttpOnly',
      'Max-Age=3600',
    ]);
    const opened = verifySession(cookies.get('dash_session')?.value, SECRET);
    expect(opened).toEqual({
      userId: STAFF,
      username: 'Alice',
      authorized: true,
      isAdmin: false,
      exp: expect.any(Number),
    });
    expect((opened?.exp as number) - Date.now() / 1000).toBeGreaterThan(3590);
    // The state has had its one use.
    expect(cookies.get('dash_state')).toEqual({
      value: '',
      attributes: expect.arrayContaining(['Max-Age=0']),
    });
    expect(logger.info).toHaveBeenCalledWith('Dashboard login', {
      userId: STAFF,
      authorized: true,
    });
  });

  it('exchanges the code it was given, with the secret of the application', async () => {
    signsIn(STAFF);

    await comeBack();

    const [[tokenUrl, exchange], [, profile]] = discord.mock.calls;
    expect(tokenUrl).toBe('https://discord.com/api/oauth2/token');
    expect(Object.fromEntries(new URLSearchParams(exchange.body))).toEqual({
      client_id: 'client-1',
      client_secret: 'client secret',
      grant_type: 'authorization_code',
      code: 'the-code',
      redirect_uri: 'https://dash.example.com/callback',
    });
    expect(profile.headers).toEqual({ authorization: 'Bearer token-1' });
  });

  it('lets one in who may see nothing, and says so to the page', async () => {
    signsIn(MEMBER);

    const cookies = cookiesOf(await comeBack());

    expect(verifySession(cookies.get('dash_session')?.value, SECRET)).toMatchObject({
      userId: MEMBER,
      username: 'alice',
      authorized: false,
      isAdmin: false,
    });
  });

  it.each([
    ['without a state', { query: () => '?code=the-code' }],
    ['with a state of its own making', { query: () => '?code=the-code&state=made.up' }],
    ['with a state sent twice', { query: (s: string) => `?code=x&state=${s}&state=${s}` }],
    ['in a browser that did not ask', { cookie: 'other=1' }],
    ['in a browser that asked another time', { cookie: 'dash_state=another' }],
  ])('refuses one who comes %s', async (_title, change) => {
    const response = await comeBack(change);

    expect(response.status).toBe(400);
    expect(response.headers.get('content-type')).toContain('text/plain');
    expect(await response.text()).toBe(t('dashboard.callback.invalidState'));
    expect(cookiesOf(response).has('dash_session')).toBe(false);
    expect(cookiesOf(response).get('dash_state')?.value).toBe('');
    expect(discord).not.toHaveBeenCalled();
  });

  it('refuses one who said no at Discord', async () => {
    const response = await comeBack({ query: (s) => `?error=access_denied&state=${s}` });

    expect(response.status).toBe(400);
    expect(response.headers.get('content-type')).toContain('text/plain');
    expect(await response.text()).toBe(t('dashboard.callback.missingCode'));
    expect(discord).not.toHaveBeenCalled();
  });

  it.each([
    ['takes no such code', () => [answer({}, 400)], 'authFailed'],
    ['knows no such token', () => [answer({ access_token: 'x' }), answer({}, 401)], 'profileFailed'],
  ] as const)('opens no session when Discord %s', async (_title, answers, text) => {
    for (const one of answers()) discord.mockResolvedValueOnce(one);

    const response = await comeBack();

    expect(response.status).toBe(401);
    expect(response.headers.get('content-type')).toContain('text/plain');
    expect(await response.text()).toBe(t(`dashboard.callback.${text}`));
    expect(cookiesOf(response).has('dash_session')).toBe(false);
  });

  it('opens no session when it fails itself, and does not say of what', async () => {
    signsIn(STAFF);
    vi.spyOn(guilds, 'get').mockImplementation(() => {
      throw new Error('the inside of the bot');
    });

    const response = await comeBack();

    expect(response.status).toBe(500);
    expect(response.headers.get('content-type')).toContain('text/plain');
    expect(await response.text()).toBe(t('dashboard.callback.failed'));
    expect(cookiesOf(response).has('dash_session')).toBe(false);
    expect(logger.error).toHaveBeenCalledWith('Dashboard callback error', {
      error: 'the inside of the bot',
    });
  });
});

describe('signing out', () => {
  const signOut = (cookie?: string) =>
    request(`${base}/logout`, { method: 'POST', headers: cookie ? { cookie } : {} });

  it('takes the session out of the browser', async () => {
    const response = await signOut(session());

    expect(response.status).toBe(204);
    expect(cookiesOf(response).get('dash_session')).toEqual({
      value: '',
      attributes: expect.arrayContaining(['Max-Age=0', 'HttpOnly']),
    });
  });

  it('has the rights looked up anew at the next sign-in', async () => {
    await asStaff('/api/feedback');
    await asStaff('/api/feedback');
    expect(guild.members.fetch).toHaveBeenCalledTimes(1);

    await signOut(session());
    await asStaff('/api/feedback');

    expect(guild.members.fetch).toHaveBeenCalledTimes(2);
  });

  it('is no error for one who has not signed in', async () => {
    expect((await signOut()).status).toBe(204);
  });
});

describe('who is shown what', () => {
  const GUARDED = [
    '/api/logs',
    '/api/logs/1',
    '/api/stats',
    `/api/users/${MEMBER}`,
    '/api/feedback',
    '/api/config',
  ];

  it.each([...GUARDED, '/api/me'])('nobody gets %s without a session', async (path) => {
    for (const cookie of ['', 'dash_session=made.up', session().replace(/.$/, '')]) {
      const response = await get(path, { cookie });

      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: 'Authentication required' });
    }
  });

  it.each(GUARDED)('a member without rights does not get %s', async (path) => {
    // What the session says of the rights does not count: only the server does.
    const response = await get(path, {
      cookie: session(MEMBER, { authorized: true, isAdmin: true }),
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'You are not authorized to view this data' });
    expect(logger.warn).toHaveBeenCalledWith('Dashboard access denied', { userId: MEMBER });
  });

  it('asks the server again after a minute, so that a role taken away counts', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const cookie = session();
    const status = async () => (await get('/api/feedback', { cookie })).status;
    expect(await status()).toBe(200);

    members.set(STAFF, nobodySpecial());
    vi.setSystemTime(Date.now() + MINUTE - 1);
    expect(await status()).toBe(200);
    vi.setSystemTime(Date.now() + 1);
    expect(await status()).toBe(403);
  });

  it('tells the page whose session it is', async () => {
    const response = await get('/api/me', { cookie: session(MEMBER, { authorized: false }) });

    expect(await response.json()).toEqual({
      userId: MEMBER,
      username: 'alice',
      authorized: false,
      isAdmin: false,
    });
  });

  it('gives everyone the texts, for the page to sign in on needs them', async () => {
    const response = await get('/api/i18n');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ language: 'en', strings: stringsFor('dashboard') });
  });

  it.each([
    ['/', 'text/html'],
    ['/app.js', 'text/javascript'],
    ['/styles.css', 'text/css'],
  ])('gives everyone %s, for the page itself holds nothing', async (path, type) => {
    const response = await get(path);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain(type);
  });

  it('says of an address there is not that it is not there', async () => {
    const response = await get('/.env');

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'Not found' });
  });
});

describe('the log', () => {
  const page = { rows: [{ id: 7 }], total: 1, limit: 50, offset: 0 };

  it('is asked for with every filter that was set', async () => {
    const query = vi.spyOn(moderationLog, 'query').mockResolvedValue(page as never);

    const answer = await asStaff(
      `/api/logs?from=2026-01-01T00:00:00Z&to=2026-02-01T00:00:00Z&userId=${MEMBER}` +
        `&channelId=${CHANNEL}&actorType=ai&eventType=ban&severity=high&search=%20spam%20` +
        '&limit=20&offset=40'
    );

    expect(answer).toEqual({ status: 200, body: page });
    expect(query).toHaveBeenCalledExactlyOnceWith({
      from: new Date('2026-01-01T00:00:00Z'),
      to: new Date('2026-02-01T00:00:00Z'),
      targetUserId: MEMBER,
      channelId: CHANNEL,
      actorType: 'ai',
      eventType: 'ban',
      severity: 'high',
      search: 'spam',
      limit: 20,
      offset: 40,
    });
  });

  it.each([
    ...['info', 'low', 'medium', 'high', 'critical'].map((value) => ['severity', value]),
    ...['human', 'ai', 'system'].map((value) => ['actorType', value]),
  ])('can be asked for by %s: %s', async (filter, value) => {
    const query = vi.spyOn(moderationLog, 'query').mockResolvedValue(page as never);

    await asStaff(`/api/logs?${filter}=${value}`);

    expect(query).toHaveBeenCalledExactlyOnceWith({ [filter]: value, limit: 50, offset: 0 });
  });

  it.each([
    ['nothing', ''],
    ['nonsense', '?from=x&to=y&userId=1&channelId=2&actorType=z&eventType=z&severity=z&limit=z&offset=z'],
  ])('is asked for from its newest entry on when %s was set', async (_title, filters) => {
    const query = vi.spyOn(moderationLog, 'query').mockResolvedValue(page as never);

    await asStaff(`/api/logs${filters}`);

    expect(query).toHaveBeenCalledExactlyOnceWith({ limit: 50, offset: 0 });
  });

  it.each([
    ['?limit=0&offset=-5', { limit: 1, offset: 0 }],
    ['?limit=1000&offset=99999999', { limit: 200, offset: 1_000_000 }],
  ])('keeps %s within bounds', async (filters, bounds) => {
    const query = vi.spyOn(moderationLog, 'query').mockResolvedValue(page as never);

    await asStaff(`/api/logs${filters}`);

    expect(query).toHaveBeenCalledExactlyOnceWith(bounds);
  });

  it('gives one entry by its number', async () => {
    const getById = vi.spyOn(moderationLog, 'getById').mockResolvedValueOnce({ id: 7 } as never);

    expect(await asStaff('/api/logs/7')).toEqual({ status: 200, body: { id: 7 } });
    expect(getById).toHaveBeenCalledExactlyOnceWith('7');

    getById.mockResolvedValueOnce(null);
    expect(await asStaff('/api/logs/8')).toEqual({ status: 404, body: { error: 'Not found' } });
  });

  it.each(['x', '7x', '-7', '1.5'])('asks for no entry with the number %s', async (id) => {
    const getById = vi.spyOn(moderationLog, 'getById');

    expect(await asStaff(`/api/logs/${id}`)).toEqual({
      status: 400,
      body: { error: 'Invalid id' },
    });
    expect(getById).not.toHaveBeenCalled();
  });

  it.each([
    ['', 7],
    ['?days=30', 30],
    ['?days=0', 1],
    ['?days=1000', 90],
  ])('is summed up over the days that were asked for: "%s"', async (query, days) => {
    const getStats = vi.spyOn(moderationLog, 'getStats').mockResolvedValue({ total: 3 } as never);

    expect(await asStaff(`/api/stats${query}`)).toEqual({ status: 200, body: { total: 3 } });
    expect(getStats).toHaveBeenCalledExactlyOnceWith(days);
  });
});

describe("a member's profile", () => {
  beforeEach(() => {
    vi.spyOn(warnings, 'getActiveWarnings').mockResolvedValue(2);
    vi.spyOn(warnings, 'getWarningHistory').mockResolvedValue([
      {
        id: 1,
        reason: 'spam',
        issued_at: new Date('2026-01-01T00:00:00Z'),
        expires_at: new Date('2026-01-31T00:00:00Z'),
        issued_by: STAFF,
        is_active: true,
      },
    ] as never);
    vi.spyOn(moderationLog, 'query').mockResolvedValue({ rows: [{ id: 7 }], total: 1 } as never);
  });

  const profile = async () => (await asStaff(`/api/users/${MEMBER}`)).body;

  it('shows the active warnings and what has happened', async () => {
    expect(await asStaff(`/api/users/${MEMBER}`)).toEqual({
      status: 200,
      body: {
        userId: MEMBER,
        username: 'alice#0001',
        banned: false,
        banReason: null,
        muted: false,
        mutedUntil: null,
        activeWarnings: 2,
        warnings: [
          {
            reason: 'spam',
            issuedAt: '2026-01-01T00:00:00.000Z',
            expiresAt: '2026-01-31T00:00:00.000Z',
            issuedBy: STAFF,
          },
        ],
        recentEvents: [{ id: 7 }],
      },
    });
    expect(warnings.getActiveWarnings).toHaveBeenCalledExactlyOnceWith(MEMBER);
    expect(warnings.getWarningHistory).toHaveBeenCalledExactlyOnceWith(MEMBER, false);
    expect(moderationLog.query).toHaveBeenCalledExactlyOnceWith({
      targetUserId: MEMBER,
      limit: 50,
    });
  });

  it('shows how long a mute lasts, and none that is over', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const until = Date.now() + 5 * MINUTE;
    members.set(MEMBER, { ...nobodySpecial(), communicationDisabledUntilTimestamp: until });
    expect(await profile()).toMatchObject({
      muted: true,
      mutedUntil: new Date(until).toISOString(),
    });

    members.set(MEMBER, { ...nobodySpecial(), communicationDisabledUntilTimestamp: Date.now() });
    expect(await profile()).toMatchObject({ muted: false, mutedUntil: null });
  });

  it('shows the ban of one who is no longer there', async () => {
    members.delete(MEMBER);
    guild.bans.fetch.mockResolvedValue({ reason: 'raid', user: { tag: 'bob#0002' } });
    expect(await profile()).toMatchObject({
      username: 'bob#0002',
      banned: true,
      banReason: 'raid',
      muted: false,
    });
    expect(guild.bans.fetch).toHaveBeenCalledWith(MEMBER);

    guild.bans.fetch.mockResolvedValue({ reason: undefined, user: { tag: 'bob#0002' } });
    expect(await profile()).toMatchObject({ banned: true, banReason: null });
  });

  it('shows what was written down of one Discord does not know', async () => {
    members.delete(MEMBER);

    expect(await profile()).toMatchObject({
      username: null,
      banned: false,
      muted: false,
      activeWarnings: 2,
    });
  });

  it('shows what was written down while the server is not to be had', async () => {
    await profile();
    // Who may see it is still known from the minute before.
    guilds.clear();

    expect(await profile()).toMatchObject({ username: null, banned: false, activeWarnings: 2 });
  });

  it('is not looked for by what is no id', async () => {
    expect(await asStaff('/api/users/alice')).toEqual({
      status: 400,
      body: { error: 'Invalid user id' },
    });
    expect(warnings.getActiveWarnings).not.toHaveBeenCalled();
  });
});

describe('the settings it shows', () => {
  const { config } = configManager;
  let before: typeof config;
  beforeEach(() => {
    before = structuredClone(config);
  });
  afterEach(() => {
    Object.assign(config, before);
  });

  it('are these, and hold no secret', async () => {
    config.discord.token = 'SECRET-1';
    Object.assign(config.n8n, { workflowUrl: 'https://SECRET-2', apiKey: 'SECRET-3' });
    Object.assign(config.bot, { welcomeDmText: 'Hello SECRET-4', rulesText: 'SECRET-5' });
    Object.assign(config.moderation, {
      aiMode: 'shadow',
      aiModerationUrl: 'https://SECRET-6',
      warnMuteThreshold: 3,
      warnBanThreshold: 100,
      maxConcurrent: 2,
      includeChannels: ['channel-1'],
      exemptRoles: ['exempt'],
      allowedRoles: ['every-member'],
      modLogChannelId: 'channel-2',
      rulesText: 'SECRET-7',
    });
    config.logging.level = 'info';
    Object.assign(config.database, {
      host: 'SECRET-8',
      user: 'SECRET-9',
      password: 'SECRET-10',
      name: 'discord_bot',
      ssl: true,
      maxConnections: 10,
    });

    const { status, body } = await asStaff('/api/config');

    expect(status).toBe(200);
    expect(body).toEqual({
      bot: { welcomeDmConfigured: true },
      moderation: {
        aiMode: 'shadow',
        aiModerationConfigured: true,
        warnMuteThreshold: 3,
        warnBanThreshold: 100,
        maxConcurrent: 2,
        includeChannels: ['channel-1'],
        exemptRoles: ['exempt'],
        allowedRoles: ['every-member'],
        modLogChannelId: 'channel-2',
        rulesConfigured: true,
      },
      dashboard: { allowedRoles: ['staff'], cookieSecure: false, sessionTtlSeconds: 3600 },
      logging: { level: 'info' },
      database: { name: 'discord_bot', ssl: true, maxConnections: 10 },
    });
    // A setting added later must not bring one of these along.
    for (const secret of ['SECRET', SECRET, 'client secret']) {
      expect(JSON.stringify(body)).not.toContain(secret);
    }
  });

  it('say what has not been set', async () => {
    config.bot.welcomeDmText = '  ';
    Object.assign(config.moderation, {
      aiModerationUrl: '',
      rulesText: '',
      modLogChannelId: undefined,
    });

    expect((await asStaff('/api/config')).body).toMatchObject({
      bot: { welcomeDmConfigured: false },
      moderation: {
        aiModerationConfigured: false,
        rulesConfigured: false,
        modLogChannelId: null,
      },
    });
  });
});

it('has no feedback to show until members can give some', async () => {
  expect(await asStaff('/api/feedback')).toEqual({ status: 200, body: { items: [] } });
});

describe('what guards the page', () => {
  it('sends the headers SECURITY.md names with every answer', async () => {
    for (const path of ['/', '/api/logs', '/nothing']) {
      const { headers } = await get(path);

      expect(headers.get('content-security-policy')).toBe(
        "default-src 'self'; img-src 'self' https://cdn.discordapp.com data:; " +
          "style-src 'self'; script-src 'self'; base-uri 'none'; " +
          "form-action 'self'; frame-ancestors 'none'"
      );
      expect(headers.get('x-frame-options')).toBe('DENY');
      expect(headers.get('x-content-type-options')).toBe('nosniff');
      expect(headers.get('referrer-policy')).toBe('no-referrer');
      expect(headers.get('permissions-policy')).toBe('geolocation=(), microphone=(), camera=()');
      expect(headers.has('x-powered-by')).toBe(false);
      // Over plain HTTP a promise of HTTPS would be none.
      expect(headers.has('strict-transport-security')).toBe(false);
    }
  });

  it.each([
    ['/', '300;w=60'],
    ['/api/i18n', '120;w=60'],
    ['/login', '10;w=60'],
    ['/callback', '10;w=60'],
  ])('lets one address ask for %s no more than %s', async (path, policy) => {
    const { headers } = await get(path);

    expect(headers.get('ratelimit-policy')).toBe(policy);
    expect(headers.has('x-ratelimit-limit')).toBe(false);
  });

  it('stops one who tries to sign in over and over, but not in the page', async () => {
    for (let i = 0; i < 5; i++) {
      expect((await get('/login')).status).toBe(302);
      expect((await get('/callback')).status).toBe(400);
    }

    expect((await get('/login')).status).toBe(429);
    expect((await get('/callback')).status).toBe(429);
    expect((await get('/')).status).toBe(200);
  });

  it('takes no body of more than 16 kB', async () => {
    const post = (length: number) =>
      request(`${base}/logout`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: `["${'x'.repeat(length - 4)}"]`,
      });

    expect((await post(16 * 1024)).status).toBe(204);
    expect((await post(16 * 1024 + 1)).status).toBe(413);
  });
});

describe('behind a proxy that speaks HTTPS', () => {
  beforeEach(async () => {
    await dashboard.stop();
    configManager.config.dashboard.cookieSecure = true;
    await start();
  });

  it('has every cookie sent over HTTPS alone, and says that it stays so', async () => {
    const login = await get('/login');
    const callback = await get('/callback');
    const logout = await request(`${base}/logout`, { method: 'POST' });

    for (const response of [login, callback, logout]) {
      expect(response.headers.get('strict-transport-security')).toBe(
        'max-age=31536000; includeSubDomains'
      );
      for (const { attributes } of cookiesOf(response).values()) {
        expect(attributes).toContain('Secure');
      }
      expect(cookiesOf(response).size).toBe(1);
    }
  });

  it('counts by the address the proxy names, not by its own', async () => {
    const from = (address: string) => get('/login', { 'x-forwarded-for': address });
    for (let i = 0; i < 10; i++) await from('203.0.113.1');

    expect((await from('203.0.113.1')).status).toBe(429);
    expect((await from('203.0.113.2')).status).toBe(302);
    // What a visitor writes in front of the proxy's own entry does not count.
    expect((await from('203.0.113.9, 203.0.113.1')).status).toBe(429);
  });
});

it('does not believe an address a visitor names when there is no proxy', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const from = (address: string) => get('/login', { 'x-forwarded-for': address });
  for (let i = 0; i < 10; i++) await from(`203.0.113.${i}`);

  expect((await from('203.0.113.99')).status).toBe(429);
});

describe('starting and stopping', () => {
  it('says where it is, and answers nobody once it is stopped', async () => {
    expect(logger.info).toHaveBeenCalledExactlyOnceWith('Dashboard server started', {
      port: 0,
      url: 'https://dash.example.com',
    });
    vi.mocked(logger.info).mockClear();

    await dashboard.stop();

    expect(logger.info).toHaveBeenCalledExactlyOnceWith('Dashboard server stopped');
    await expect(get('/')).rejects.toThrow();
  });

  it('can be stopped before it has been started', async () => {
    vi.mocked(logger.info).mockClear();

    await new DashboardServer({ guilds: { cache: guilds } } as never).stop();

    expect(logger.info).not.toHaveBeenCalled();
  });
});
