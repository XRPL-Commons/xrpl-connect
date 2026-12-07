import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { secp256k1 } from '@noble/curves/secp256k1';
import { deriveAddress } from 'xrpl';
import { MemoryStorageAdapter, Storage, WalletManager } from 'xrpl-connect';
import { LOGIN_ICONS } from '../src/login-icons';
import { PrivyAdapter } from '../src/privy-adapter';
import { PrivySession } from '../src/session';
import type { PrivyLoginMethod, PrivyWallet } from '../src/session-types';

const mocks = vi.hoisted(() => ({
  clients: [] as Array<Record<string, unknown>>,
  initialize: vi.fn(),
  getAccessToken: vi.fn(),
  fetchPrivyRoute: vi.fn(),
  userGet: vi.fn(),
  refreshUser: vi.fn(),
  generateURL: vi.fn(),
  loginWithCode: vi.fn(),
  emailSendCode: vi.fn(),
  emailLoginWithCode: vi.fn(),
  phoneSendCode: vi.fn(),
  phoneLoginWithCode: vi.fn(),
  guestCreate: vi.fn(),
  passkeyGenerateAuthenticationOptions: vi.fn(),
  passkeyGenerateRegistrationOptions: vi.fn(),
  passkeyLinkWithPasskey: vi.fn(),
  passkeyGenerateSignupOptions: vi.fn(),
  passkeyLoginWithPasskey: vi.fn(),
  passkeySignupWithPasskey: vi.fn(),
  farcasterInitializeAuth: vi.fn(),
  farcasterGetStatus: vi.fn(),
  farcasterAuthenticate: vi.fn(),
  telegramAuthenticate: vi.fn(),
  syncWithToken: vi.fn(),
  logout: vi.fn(),
  getURL: vi.fn(),
  setMessagePoster: vi.fn(),
  onMessage: vi.fn(),
  ping: vi.fn(),
  signWithUserSigner: vi.fn(),
  mfaGenerateAuthenticationOptions: vi.fn(),
  mfaSubmitEnrollMfa: vi.fn(),
  create: vi.fn(),
  getWallet: vi.fn(),
  rawSign: vi.fn(),
  Privy: vi.fn(),
}));

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();

  get length(): number {
    return this.values.size;
  }

  clear(): void {
    this.values.clear();
  }

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

vi.mock('@privy-io/js-sdk-core', () => ({
  default: mocks.Privy,
  LocalStorage: class {
    get(key: string): unknown {
      const value = window.localStorage.getItem(key);
      return value === null ? undefined : JSON.parse(value);
    }

    put(key: string, value: unknown): void {
      window.localStorage.setItem(key, JSON.stringify(value));
    }

    del(key: string): void {
      window.localStorage.removeItem(key);
    }

    getKeys(): string[] {
      return Object.keys(window.localStorage);
    }
  },
  create: mocks.create,
  getWallet: mocks.getWallet,
  rawSign: mocks.rawSign,
}));

const userId = 'did:privy:example';
const walletId = 'wallet-xrpl-1';
const address = 'rPEPPER7kftd9w2To4CQk6UCfuHM9c6G';
const publicKey = `02${'11'.repeat(32)}`;

const embeddedAccount = () => ({
  id: walletId,
  address,
  chain_type: 'xrpl',
  connector_type: 'embedded',
  type: 'wallet',
  wallet_client: 'privy',
  wallet_client_type: 'privy',
  user_can_sign: true,
  public_key: publicKey,
});

const externalAccount = () => ({
  id: 'external-xrpl',
  address: 'rExternalWallet',
  chain_type: 'xrpl',
  connector_type: 'injected',
  type: 'wallet',
  wallet_client: 'unknown',
  wallet_client_type: 'unknown',
  user_can_sign: true,
});

const user = (accounts: readonly unknown[] = [embeddedAccount()]) => ({
  id: userId,
  linked_accounts: [...accounts],
});

const walletApi = () => ({
  id: walletId,
  address,
  chain_type: 'xrpl',
  public_key: publicKey,
});

const customMethod: PrivyLoginMethod = {
  id: 'custom',
  getCustomToken: vi.fn(async () => 'application-jwt'),
};

const oauthMethod: PrivyLoginMethod = { id: 'google', oauthProvider: 'google' };

function options(loginMethods: readonly PrivyLoginMethod[] = [customMethod]): {
  appId: string;
  redirectUri: string;
  loginMethods: readonly PrivyLoginMethod[];
  timeoutMs: number;
} {
  return {
    appId: 'app-216',
    redirectUri: `${window.location.origin}/wallet/privy`,
    loginMethods,
    timeoutMs: 100,
  };
}

function makeSession(loginMethods: readonly PrivyLoginMethod[] = [customMethod]): PrivySession {
  return new PrivySession(options(loginMethods));
}

function resetURL(path = '/'): void {
  window.history.replaceState({}, '', `${window.location.origin}${path}`);
}

function stubNavigation(): void {
  const target = window;
  const location = {
    get href() {
      return target.location.href;
    },
    get origin() {
      return target.location.origin;
    },
    get pathname() {
      return target.location.pathname;
    },
    get search() {
      return target.location.search;
    },
    get hash() {
      return target.location.hash;
    },
    assign: vi.fn(),
  } as unknown as Location;
  const browser = new Proxy(target, {
    get(value, property, receiver) {
      if (property === 'location') return location;
      const result = Reflect.get(value, property, receiver);
      return typeof result === 'function' ? result.bind(value) : result;
    },
  });
  vi.stubGlobal('window', browser);
}

function configureClient(): void {
  mocks.Privy.mockImplementation(function (this: Record<string, unknown>) {
    const client = {
      initialize: mocks.initialize,
      setMessagePoster: mocks.setMessagePoster,
      getAccessToken: mocks.getAccessToken,
      fetchPrivyRoute: mocks.fetchPrivyRoute,
      user: { get: mocks.userGet, refreshUser: mocks.refreshUser },
      auth: {
        oauth: { generateURL: mocks.generateURL, loginWithCode: mocks.loginWithCode },
        email: { sendCode: mocks.emailSendCode, loginWithCode: mocks.emailLoginWithCode },
        phone: { sendCode: mocks.phoneSendCode, loginWithCode: mocks.phoneLoginWithCode },
        guest: { create: mocks.guestCreate },
        passkey: {
          generateAuthenticationOptions: mocks.passkeyGenerateAuthenticationOptions,
          generateRegistrationOptions: mocks.passkeyGenerateRegistrationOptions,
          linkWithPasskey: mocks.passkeyLinkWithPasskey,
          generateSignupOptions: mocks.passkeyGenerateSignupOptions,
          loginWithPasskey: mocks.passkeyLoginWithPasskey,
          signupWithPasskey: mocks.passkeySignupWithPasskey,
        },
        farcaster: {
          initializeAuth: mocks.farcasterInitializeAuth,
          getFarcasterStatus: mocks.farcasterGetStatus,
          authenticate: mocks.farcasterAuthenticate,
        },
        telegram: { authenticate: mocks.telegramAuthenticate },
        customProvider: { syncWithToken: mocks.syncWithToken },
        logout: mocks.logout,
      },
      mfa: {
        passkey: { generateAuthenticationOptions: mocks.mfaGenerateAuthenticationOptions },
        submitEnrollMfa: mocks.mfaSubmitEnrollMfa,
      },
      mfaPromises: {
        rootPromise: { current: null },
        on: vi.fn(),
        off: vi.fn(),
      },
      embeddedWallet: {
        getURL: mocks.getURL,
        setMessagePoster: mocks.setMessagePoster,
        onMessage: mocks.onMessage,
        ping: mocks.ping,
        signWithUserSigner: mocks.signWithUserSigner,
      },
      app: { appId: 'app-216' },
    };
    Object.assign(this, client);
    mocks.clients.push(this);
  });
}

function configureExistingUser(): void {
  mocks.getAccessToken.mockResolvedValue('privy-access-token');
  mocks.userGet.mockResolvedValue({ user: user() });
  mocks.refreshUser.mockResolvedValue({ user: user() });
  mocks.getWallet.mockResolvedValue(walletApi());
}

type TestUser = ReturnType<typeof user>;

/** An unsigned access token naming its user; the session reads only `sub`. */
function accessToken(sub: string): string {
  const encode = (value: object): string =>
    btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${encode({ alg: 'ES256', typ: 'JWT' })}.${encode({ sub })}.signature`;
}

/**
 * Model the SDK's single active session: each completed login replaces it and
 * logout clears it, whoever it belongs to.
 */
function modelActiveSession() {
  const session = {
    user: null as TestUser | null,
    signIn(signedIn: TestUser) {
      session.user = signedIn;
      return { user: signedIn };
    },
  };
  mocks.getAccessToken.mockImplementation(async () =>
    session.user ? accessToken(session.user.id) : null
  );
  mocks.userGet.mockImplementation(async () => {
    if (!session.user)
      throw Object.assign(new Error('No tokens found in storage'), { status: 401 });
    return { user: session.user };
  });
  mocks.logout.mockImplementation(async () => {
    session.user = null;
  });
  return session;
}

const staleUser = (): TestUser => ({ id: 'did:privy:stale', linked_accounts: [] });

/**
 * Start a login and cancel it while the SDK request is pending, so the next
 * disconnect abandons it. The returned function completes it as `staleUser`.
 */
async function abandonLogin(
  session: PrivySession,
  active: ReturnType<typeof modelActiveSession>
): Promise<() => void> {
  let completeLogin!: () => void;
  mocks.syncWithToken.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        completeLogin = () => resolve(active.signIn(staleUser()));
      })
  );
  const controller = new AbortController();
  const connecting = session.connect('custom', controller.signal);
  await vi.waitFor(() => expect(mocks.syncWithToken).toHaveBeenCalledOnce());
  controller.abort();
  await expect(connecting).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
  return () => completeLogin();
}

// Tests that let a request stall still run every other Privy request (client
// setup, iframe load) under this budget, so it must leave room for a loaded CI runner.
const STALLED_REQUEST_TIMEOUT_MS = 500;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.clients.length = 0;
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: new MemoryStorage(),
  });
  Object.defineProperty(window, 'sessionStorage', {
    configurable: true,
    value: new MemoryStorage(),
  });
  stubNavigation();
  configureClient();
  mocks.initialize.mockResolvedValue(undefined);
  mocks.getAccessToken.mockResolvedValue(null);
  mocks.fetchPrivyRoute.mockResolvedValue({
    email_auth: false,
    sms_auth: false,
    whatsapp_enabled: false,
    custom_oauth_providers: [],
  });
  mocks.userGet.mockResolvedValue({ user: user() });
  mocks.refreshUser.mockResolvedValue({ user: user() });
  mocks.generateURL.mockResolvedValue({ url: 'https://auth.privy.io/apps/app-216/login' });
  mocks.loginWithCode.mockResolvedValue({ user: user() });
  mocks.emailSendCode.mockResolvedValue({ success: true });
  mocks.emailLoginWithCode.mockResolvedValue({ user: user() });
  mocks.phoneSendCode.mockResolvedValue({ success: true });
  mocks.phoneLoginWithCode.mockResolvedValue({ user: user() });
  mocks.guestCreate.mockResolvedValue({ user: user() });
  mocks.passkeyGenerateAuthenticationOptions.mockResolvedValue({
    options: { challenge: 'Y2hhbGxlbmdl' },
  });
  mocks.passkeyGenerateRegistrationOptions.mockResolvedValue({
    options: {
      challenge: 'Y2hhbGxlbmdl',
      rp: { name: 'XRPL Connect' },
      user: { id: 'dXNlcg', name: 'user', display_name: 'User' },
      pub_key_cred_params: [{ type: 'public-key', alg: -7 }],
    },
  });
  mocks.passkeyLinkWithPasskey.mockResolvedValue({ user: user() });
  mocks.passkeyGenerateSignupOptions.mockResolvedValue({
    options: {
      challenge: 'Y2hhbGxlbmdl',
      rp: { name: 'XRPL Connect' },
      user: { id: 'dXNlcg', name: 'user', display_name: 'User' },
      pub_key_cred_params: [{ type: 'public-key', alg: -7 }],
    },
  });
  mocks.passkeyLoginWithPasskey.mockResolvedValue({ user: user() });
  mocks.passkeySignupWithPasskey.mockResolvedValue({ user: user() });
  mocks.mfaGenerateAuthenticationOptions.mockResolvedValue({
    options: { challenge: 'Y2hhbGxlbmdl', rp_id: 'localhost' },
  });
  mocks.mfaSubmitEnrollMfa.mockResolvedValue(undefined);
  mocks.farcasterInitializeAuth.mockResolvedValue({
    channel_token: 'channel-token',
    connect_uri: 'https://warpcast.com/~/sign-in?channelToken=channel-token',
  });
  mocks.farcasterGetStatus.mockResolvedValue({ state: 'pending', nonce: 'nonce' });
  mocks.farcasterAuthenticate.mockResolvedValue({ user: user() });
  mocks.telegramAuthenticate.mockResolvedValue({ user: user() });
  mocks.syncWithToken.mockResolvedValue({ user: user() });
  mocks.logout.mockResolvedValue(undefined);
  mocks.getURL.mockReturnValue('https://auth.privy.io/apps/app-216/embedded-wallets');
  mocks.setMessagePoster.mockImplementation(() => {
    // The session appends its iframe just before installing the poster; an older
    // iframe may still be in the document while it acknowledges a logout.
    Array.from(document.querySelectorAll('iframe')).at(-1)?.dispatchEvent(new Event('load'));
  });
  mocks.ping.mockResolvedValue(true);
  mocks.signWithUserSigner.mockResolvedValue({ signature: 'user-signer-signature' });
  mocks.create.mockResolvedValue(walletApi());
  mocks.getWallet.mockResolvedValue(walletApi());
  mocks.rawSign.mockResolvedValue({
    method: 'raw_sign',
    data: { encoding: 'hex', signature: `0x${'ab'.repeat(64)}` },
  });
  resetURL();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterEach(async () => {
  resetURL();
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('PrivySession', () => {
  it('discovers fresh dashboard methods while excluding external-wallet auth', async () => {
    mocks.fetchPrivyRoute
      .mockResolvedValueOnce({
        email_auth: true,
        sms_auth: false,
        whatsapp_enabled: false,
        google_oauth: true,
        github_oauth: true,
        discord_oauth: true,
        twitter_oauth: true,
        spotify_oauth: true,
        instagram_oauth: true,
        tiktok_oauth: true,
        linkedin_oauth: true,
        apple_oauth: true,
        line_oauth: true,
        twitch_oauth: true,
        telegram_oauth: true,
        wallet_auth: true,
        external_wallets_for_signup_enabled: true,
        passkey_auth: true,
        farcaster_auth: false,
        guest_auth: false,
        custom_oauth_providers: [
          {
            enabled: true,
            provider: 'custom:acme',
            provider_display_name: 'Acme',
            provider_icon_url: 'https://example.test/acme.svg',
          },
          {
            enabled: false,
            provider: 'custom:disabled',
            provider_display_name: 'Disabled',
          },
        ],
      })
      .mockResolvedValueOnce({
        email_auth: false,
        sms_auth: false,
        whatsapp_enabled: true,
        google_oauth: false,
        github_oauth: true,
        wallet_auth: true,
        custom_oauth_providers: [],
      });
    const session = new PrivySession({
      appId: 'app-216',
      redirectUri: `${window.location.origin}/wallet/privy`,
    });

    const firstMethods = await session.getLoginMethods();
    expect(firstMethods.map(({ id }) => id)).toEqual([
      'email',
      'google',
      'github',
      'discord',
      'twitter',
      'spotify',
      'instagram',
      'tiktok',
      'linkedin',
      'apple',
      'line',
      'twitch',
      'telegram',
      'passkey',
      'custom:acme',
    ]);
    const firstById = new Map(firstMethods.map((method) => [method.id, method]));
    for (const [id, icon] of [
      ['google', LOGIN_ICONS.google],
      ['github', LOGIN_ICONS.github],
      ['discord', LOGIN_ICONS.discord],
      ['twitter', LOGIN_ICONS.twitter],
      ['spotify', LOGIN_ICONS.spotify],
      ['instagram', LOGIN_ICONS.instagram],
      ['tiktok', LOGIN_ICONS.tiktok],
      ['linkedin', LOGIN_ICONS.linkedin],
      ['apple', LOGIN_ICONS.apple],
      ['line', LOGIN_ICONS.line],
      ['twitch', LOGIN_ICONS.twitch],
      ['telegram', LOGIN_ICONS.telegram],
    ] as const) {
      expect(firstById.get(id)).toMatchObject({ icon });
    }
    expect(firstById.get('email')).toMatchObject({ icon: LOGIN_ICONS.email });
    expect(firstById.get('passkey')).toMatchObject({ icon: LOGIN_ICONS.passkey });
    expect(firstById.get('custom:acme')).toMatchObject({
      icon: 'https://example.test/acme.svg',
    });

    const secondMethods = await session.getLoginMethods();
    expect(secondMethods).toEqual([
      {
        id: 'phone',
        label: 'WhatsApp',
        icon: LOGIN_ICONS.whatsapp,
        connectOptions: { loginMethod: 'phone' },
      },
      {
        id: 'github',
        label: 'GitHub',
        icon: LOGIN_ICONS.github,
        connectOptions: { loginMethod: 'github' },
      },
    ]);
    expect(mocks.fetchPrivyRoute).toHaveBeenCalledTimes(2);
    expect(mocks.fetchPrivyRoute).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ path: '/api/v1/apps/:app_id', method: 'GET' }),
      expect.objectContaining({ params: { app_id: 'app-216' }, signal: expect.any(AbortSignal) })
    );
    await session.disconnect();
  });

  it('revalidates the dashboard response when X is enabled or disabled', async () => {
    let dashboard = { google_oauth: true, twitter_oauth: false };
    let cached: typeof dashboard | undefined;
    mocks.fetchPrivyRoute.mockImplementation(async (_route, options) => {
      // Model the browser cache: only a revalidating request reaches the origin.
      const revalidate = new Headers(options.headers).get('cache-control') === 'no-cache';
      if (revalidate || !cached) cached = { ...dashboard };
      return cached;
    });
    const session = new PrivySession({
      appId: 'app-216',
      redirectUri: `${window.location.origin}/wallet/privy`,
    });

    expect((await session.getLoginMethods()).map(({ id }) => id)).toEqual(['google']);
    dashboard = { google_oauth: true, twitter_oauth: true };
    expect(await session.getLoginMethods()).toContainEqual(
      expect.objectContaining({
        id: 'twitter',
        label: 'X',
        connectOptions: { loginMethod: 'twitter' },
      })
    );
    dashboard = { google_oauth: true, twitter_oauth: false };
    expect((await session.getLoginMethods()).map(({ id }) => id)).toEqual(['google']);

    expect(mocks.fetchPrivyRoute).toHaveBeenCalledTimes(3);
    for (const [, options] of mocks.fetchPrivyRoute.mock.calls) {
      // No query parameter the Privy API does not define.
      expect(options.query).toBeUndefined();
    }
    await session.disconnect();
  });

  it('can select built-in dashboard methods explicitly in allowlist mode', async () => {
    mocks.fetchPrivyRoute.mockResolvedValue({
      email_auth: true,
      google_oauth: true,
      passkey_auth: true,
    });
    const session = new PrivySession({
      appId: 'app-216',
      loginMethods: [{ id: 'company', getCustomToken: async () => 'custom-token' }],
      allowedLoginMethods: ['email'],
    });

    await expect(session.getLoginMethods()).resolves.toEqual([
      expect.objectContaining({ id: 'email', connectOptions: { loginMethod: 'email' } }),
    ]);
    await expect(session.connect('company', new AbortController().signal)).rejects.toThrow(
      'not configured'
    );
    await session.disconnect();
  });

  it('allows non-OAuth sessions to omit redirectUri', async () => {
    mocks.fetchPrivyRoute.mockResolvedValue({ email_auth: true });
    const session = new PrivySession({ appId: 'app-216' });

    await expect(session.getLoginMethods()).resolves.toEqual([
      expect.objectContaining({ id: 'email' }),
    ]);
    await session.disconnect();
  });

  it('hides redirect-based dashboard methods without a usable redirectUri', async () => {
    mocks.fetchPrivyRoute.mockResolvedValue({
      email_auth: true,
      google_oauth: true,
      farcaster_auth: true,
    });
    for (const redirectUri of [undefined, 'wallet/privy']) {
      const session = new PrivySession({ appId: 'app-216', redirectUri });
      await expect(session.getLoginMethods()).resolves.toEqual([
        expect.objectContaining({ id: 'email' }),
      ]);
      await session.disconnect();
    }

    const session = new PrivySession({
      appId: 'app-216',
      redirectUri: `${window.location.origin}/wallet/privy`,
    });
    await expect(session.getLoginMethods()).resolves.toEqual([
      expect.objectContaining({ id: 'email' }),
      expect.objectContaining({ id: 'google' }),
      expect.objectContaining({ id: 'farcaster' }),
    ]);
    await session.disconnect();
  });

  it('retries an iframe readiness ping that resolves false', async () => {
    mocks.ping.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const session = new PrivySession({ ...options(), requestTimeoutMs: 1_000 });

    await expect(session.connect('custom', new AbortController().signal)).resolves.toMatchObject({
      id: walletId,
    });
    expect(mocks.ping).toHaveBeenCalledTimes(2);
    await session.disconnect();
  });

  it('reports a rejected origin from the readiness ping without retrying', async () => {
    const failure = Object.assign(new Error('Origin not allowed'), { code: 'invalid_origin' });
    mocks.ping.mockRejectedValue(failure);
    const session = new PrivySession({ ...options(), requestTimeoutMs: 5_000 });

    await expect(session.connect('custom', new AbortController().signal)).rejects.toMatchObject({
      code: 'CONFIGURATION_REQUIRED',
      reason: 'origin_not_allowed',
    });
    expect(mocks.ping).toHaveBeenCalledTimes(1);
    await session.disconnect();
  });

  it('keeps the last readiness ping failure on the iframe timeout', async () => {
    const failure = new Error('iframe postMessage failed');
    mocks.ping.mockRejectedValue(failure);
    const session = new PrivySession({ ...options(), requestTimeoutMs: 100 });

    await expect(session.connect('custom', new AbortController().signal)).rejects.toMatchObject({
      code: 'OPERATION_TIMEOUT',
      reason: 'iframe_not_ready',
      originalError: failure,
    });
    await session.disconnect();
  });

  it('returns a token only while it belongs to the connected user', async () => {
    mocks.getAccessToken.mockResolvedValue(accessToken(userId));
    const session = makeSession();
    await session.connect('custom', new AbortController().signal);

    await expect(session.getAccessToken()).resolves.toBe(accessToken(userId));
    mocks.getAccessToken.mockResolvedValue(accessToken('did:privy:other'));
    await expect(session.getAccessToken()).resolves.toBeNull();
    await session.disconnect();
    await expect(session.getAccessToken()).resolves.toBeNull();
  });

  it('requires a connected, owned wallet for public MFA helpers', async () => {
    const session = makeSession();
    await expect(session.mfa.status()).rejects.toMatchObject({ code: 'NOT_CONNECTED' });

    configureExistingUser();
    await session.connect('custom', new AbortController().signal);
    mocks.userGet.mockResolvedValueOnce({
      user: { id: 'did:privy:other', linked_accounts: [embeddedAccount()] },
    });
    await expect(session.mfa.status()).rejects.toThrow('authenticated user mismatch');
    await session.disconnect();
  });

  it('cancels a native passkey link when the connected session is torn down', async () => {
    configureExistingUser();
    const session = makeSession();
    await session.connect('custom', new AbortController().signal);
    let nativeSignal: AbortSignal | undefined;
    const create = vi.fn(({ signal }: { signal?: AbortSignal }) => {
      nativeSignal = signal;
      return new Promise<Credential>(() => undefined);
    });
    const linking = session.mfa.linkPasskey({ credentials: { create } });

    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
    await session.disconnect();
    await expect(linking).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
    expect(nativeSignal?.aborted).toBe(true);
  });

  it('does not initialize a fresh client after an immediate discovery disconnect', async () => {
    const session = new PrivySession({
      appId: 'app-216',
      redirectUri: `${window.location.origin}/wallet/privy`,
    });
    const discovery = session.getLoginMethods();
    const disconnect = session.disconnect();

    await expect(discovery).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
    await disconnect;
    expect(mocks.Privy).not.toHaveBeenCalled();
    expect(mocks.fetchPrivyRoute).not.toHaveBeenCalled();
  });

  it('does not expose native Telegram auth without seamless-auth enablement', async () => {
    Object.defineProperty(window, 'Telegram', {
      configurable: true,
      value: {
        WebApp: {
          initData: 'user=%7B%22id%22%3A1%7D&auth_date=1700000000&hash=signed-hash',
        },
      },
    });
    mocks.fetchPrivyRoute.mockResolvedValueOnce({
      telegram_auth: true,
      telegram_auth_config: { seamless_auth_enabled: false },
      custom_oauth_providers: [],
    });
    const session = new PrivySession({
      appId: 'app-216',
      redirectUri: `${window.location.origin}/wallet/privy`,
    });

    await expect(session.getLoginMethods()).resolves.not.toContainEqual(
      expect.objectContaining({ id: 'telegram-native' })
    );
    await session.disconnect();
    delete (window as unknown as { Telegram?: unknown }).Telegram;
  });

  it('uses provider-aware icons for special and explicit login methods', async () => {
    Object.defineProperty(window, 'Telegram', {
      configurable: true,
      value: {
        WebApp: {
          initData: 'user=%7B%22id%22%3A1%7D&auth_date=1700000000&hash=signed-hash',
        },
      },
    });
    mocks.fetchPrivyRoute.mockResolvedValueOnce({
      sms_auth: true,
      whatsapp_enabled: true,
      farcaster_auth: true,
      guest_auth: true,
      telegram_auth: true,
      telegram_auth_config: { seamless_auth_enabled: true },
      custom_oauth_providers: [],
    });
    const session = new PrivySession({
      appId: 'app-216',
      redirectUri: `${window.location.origin}/wallet/privy`,
      loginMethods: [{ id: 'github-alias', oauthProvider: 'github' }],
      allowGuestLogin: true,
    });

    const methods = await session.getLoginMethods();
    expect(methods).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'phone', icon: LOGIN_ICONS.whatsapp }),
        expect.objectContaining({ id: 'farcaster', icon: LOGIN_ICONS.farcaster }),
        expect.objectContaining({ id: 'guest', icon: LOGIN_ICONS.guest }),
        expect.objectContaining({ id: 'telegram-native', icon: LOGIN_ICONS.telegram }),
        expect.objectContaining({ id: 'github-alias', icon: LOGIN_ICONS.github }),
      ])
    );
    await session.disconnect();
    delete (window as unknown as { Telegram?: unknown }).Telegram;
  });

  it('neither offers nor performs dashboard guest login unless the application opts in', async () => {
    mocks.fetchPrivyRoute.mockResolvedValue({ guest_auth: true, custom_oauth_providers: [] });
    const session = makeSession([]);

    await expect(session.getLoginMethods()).resolves.toEqual([]);
    await expect(session.connect('guest', new AbortController().signal)).rejects.toThrow(
      'Privy login method "guest" is not configured'
    );
    expect(mocks.guestCreate).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    await session.disconnect();
  });

  it('offers and performs dashboard guest login once the application opts in', async () => {
    mocks.fetchPrivyRoute.mockResolvedValue({ guest_auth: true, custom_oauth_providers: [] });
    const session = new PrivySession({ ...options([]), allowGuestLogin: true });

    await expect(session.getLoginMethods()).resolves.toEqual([
      expect.objectContaining({ id: 'guest', connectOptions: { loginMethod: 'guest' } }),
    ]);
    await expect(session.connect('guest', new AbortController().signal)).resolves.toEqual({
      id: walletId,
      address,
      publicKey,
      userId,
    });
    expect(mocks.guestCreate).toHaveBeenCalledOnce();
    await session.disconnect();
  });

  it('waits for email input and code verification outside the SDK request timeout', async () => {
    mocks.fetchPrivyRoute.mockResolvedValueOnce({
      email_auth: true,
      custom_oauth_providers: [],
      captcha_enabled: false,
    });
    const session = new PrivySession({
      appId: 'app-216',
      redirectUri: `${window.location.origin}/wallet/privy`,
      timeoutMs: 20,
    });
    const seen: unknown[] = [];
    session.onAuthPrompt((prompt) => {
      seen.push(prompt);
    });
    const connecting = session.connect('email', new AbortController().signal);
    await vi.waitFor(() => expect(seen.at(-1)).toMatchObject({ title: 'Sign in with email' }));
    const emailPrompt = seen.at(-1) as NonNullable<(typeof seen)[number]> & {
      submit(values: Record<string, string>): Promise<void>;
    };
    expect(emailPrompt).toMatchObject({
      icon: LOGIN_ICONS.email,
      fields: [expect.objectContaining({ type: 'email', autocomplete: 'email' })],
    });
    await emailPrompt.submit({ email: 'user@example.com' });
    await vi.waitFor(() => expect(seen.at(-1)).toMatchObject({ title: 'Enter confirmation code' }));
    const codePrompt = seen.at(-1) as typeof emailPrompt & {
      secondaryAction: { run(): Promise<void> };
    };
    await expect(emailPrompt.submit({ email: 'stale@example.com' })).rejects.toMatchObject({
      code: 'NOT_CONNECTED',
    });
    expect(codePrompt).toMatchObject({
      icon: LOGIN_ICONS.email,
      description: 'Check user@example.com for an email with your confirmation code.',
      fields: [
        expect.objectContaining({ name: 'code', codeLength: 6, autocomplete: 'one-time-code' }),
      ],
      secondaryAction: { label: 'Resend code', description: "Didn't get an email?" },
    });
    await expect(codePrompt.submit({ code: '1234' })).rejects.toThrow('6-digit');
    expect(mocks.emailLoginWithCode).not.toHaveBeenCalled();
    expect(mocks.emailSendCode).toHaveBeenCalledWith('user@example.com', undefined);
    await expect(codePrompt.submit({ code: '123456' })).resolves.toBeUndefined();
    await expect(connecting).resolves.toMatchObject({ id: walletId });
    expect(seen.at(-1)).toBeNull();
    await session.disconnect();
    expect(mocks.emailLoginWithCode).toHaveBeenCalledWith('user@example.com', '123456');
  });

  it('keeps an OTP prompt for retry and supports resend before cancellation', async () => {
    mocks.fetchPrivyRoute.mockResolvedValueOnce({ email_auth: true, custom_oauth_providers: [] });
    mocks.emailLoginWithCode.mockRejectedValueOnce(new Error('Invalid code'));
    const session = new PrivySession({
      appId: 'app-216',
      redirectUri: `${window.location.origin}/wallet/privy`,
    });
    let prompt: import('xrpl-connect').WalletAuthPrompt | null = null;
    session.onAuthPrompt((value) => {
      if (value) prompt = value;
    });
    const connecting = session.connect('email', new AbortController().signal);
    await vi.waitFor(() => expect(prompt).toMatchObject({ title: 'Sign in with email' }));
    await prompt!.submit!({ email: 'user@example.com' });
    await vi.waitFor(() => expect(prompt).toMatchObject({ title: 'Enter confirmation code' }));
    await expect(prompt!.submit!({ code: '000000' })).rejects.toThrow('Invalid code');
    expect(prompt).not.toBeNull();
    await prompt!.secondaryAction!.run();
    expect(mocks.emailSendCode).toHaveBeenCalledTimes(2);
    prompt!.cancel();
    await expect(connecting).rejects.toMatchObject({ code: 'CONNECTION_REJECTED' });
    await session.disconnect();
  });

  it('rejects prompt callbacks retained after cancellation', async () => {
    mocks.fetchPrivyRoute.mockResolvedValueOnce({ email_auth: true, custom_oauth_providers: [] });
    const session = new PrivySession({
      appId: 'app-216',
      redirectUri: `${window.location.origin}/wallet/privy`,
    });
    let prompt: import('xrpl-connect').WalletAuthPrompt | null = null;
    session.onAuthPrompt((value) => {
      if (value) prompt = value;
    });
    const connecting = session.connect('email', new AbortController().signal);
    await vi.waitFor(() => expect(prompt).toMatchObject({ title: 'Sign in with email' }));

    const staleSubmit = prompt!.submit!({ email: 'user@example.com' });
    prompt!.cancel();

    await expect(staleSubmit).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
    await expect(connecting).rejects.toMatchObject({ code: 'CONNECTION_REJECTED' });
    expect(mocks.emailSendCode).not.toHaveBeenCalled();
    await session.disconnect();
  });

  it('serializes OTP resend and verification so a stale verification cannot win', async () => {
    mocks.fetchPrivyRoute.mockResolvedValueOnce({ email_auth: true, custom_oauth_providers: [] });
    let releaseResend!: (value: { success: true }) => void;
    mocks.emailSendCode
      .mockResolvedValueOnce({ success: true })
      .mockReturnValueOnce(new Promise<{ success: true }>((resolve) => (releaseResend = resolve)));
    const session = new PrivySession({
      appId: 'app-216',
      redirectUri: `${window.location.origin}/wallet/privy`,
    });
    let prompt: import('xrpl-connect').WalletAuthPrompt | null = null;
    session.onAuthPrompt((value) => {
      if (value) prompt = value;
    });
    const connecting = session.connect('email', new AbortController().signal);
    await vi.waitFor(() => expect(prompt).toMatchObject({ title: 'Sign in with email' }));
    await prompt!.submit!({ email: 'user@example.com' });
    await vi.waitFor(() => expect(prompt).toMatchObject({ title: 'Enter confirmation code' }));

    const oldCodePrompt = prompt!;
    const resend = oldCodePrompt.secondaryAction!.run();
    await vi.waitFor(() => expect(mocks.emailSendCode).toHaveBeenCalledTimes(2));
    const verify = oldCodePrompt.submit!({ code: '123456' });
    releaseResend({ success: true });

    await resend;
    await expect(verify).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
    expect(mocks.emailLoginWithCode).not.toHaveBeenCalled();
    prompt!.cancel();
    await expect(connecting).rejects.toMatchObject({ code: 'CONNECTION_REJECTED' });
    await session.disconnect();
  });

  it.each([false, true])(
    'uses the phone OTP API with WhatsApp enabled: %s',
    async (whatsappEnabled) => {
      mocks.fetchPrivyRoute.mockResolvedValueOnce({
        sms_auth: true,
        whatsapp_enabled: whatsappEnabled,
        custom_oauth_providers: [],
      });
      const session = new PrivySession({
        appId: 'app-216',
        redirectUri: `${window.location.origin}/wallet/privy`,
      });
      let prompt: import('xrpl-connect').WalletAuthPrompt | null = null;
      session.onAuthPrompt((value) => {
        if (value) prompt = value;
      });
      const connecting = session.connect('phone', new AbortController().signal);
      await vi.waitFor(() =>
        expect(prompt).toMatchObject({
          title: `Sign in with ${whatsappEnabled ? 'WhatsApp' : 'phone'}`,
          icon: LOGIN_ICONS.phone,
        })
      );
      await prompt!.submit!({ phone: '+33123456789' });
      await vi.waitFor(() => expect(prompt).toMatchObject({ title: 'Enter confirmation code' }));
      expect(prompt).toMatchObject({
        description: `Enter the confirmation code sent to +33123456789${whatsappEnabled ? ' on WhatsApp' : ' by text message'}.`,
        fields: [expect.objectContaining({ name: 'code', codeLength: 6 })],
        secondaryAction: { description: "Didn't get a message?" },
      });
      await prompt!.submit!({ code: '012345' });
      await expect(connecting).resolves.toMatchObject({ id: walletId });
      expect(mocks.phoneSendCode).toHaveBeenCalledWith('+33123456789', undefined);
      expect(mocks.phoneLoginWithCode).toHaveBeenCalledWith('+33123456789', '012345');
      await session.disconnect();
    }
  );

  it('requests a fresh CAPTCHA token before resending an OTP', async () => {
    mocks.fetchPrivyRoute.mockResolvedValueOnce({
      email_auth: true,
      captcha_enabled: true,
      enabled_captcha_provider: 'turnstile',
      captcha_site_key: 'site-key',
      custom_oauth_providers: [],
    });
    const session = new PrivySession({
      appId: 'app-216',
      redirectUri: `${window.location.origin}/wallet/privy`,
    });
    let prompt: import('xrpl-connect').WalletAuthPrompt | null = null;
    session.onAuthPrompt((value) => {
      if (value) prompt = value;
    });
    const connecting = session.connect('email', new AbortController().signal);
    await vi.waitFor(() => expect(prompt).toMatchObject({ captcha: { siteKey: 'site-key' } }));
    await prompt!.submit!({ email: 'user@example.com', captchaToken: 'captcha-1' });
    await vi.waitFor(() => expect(prompt).toMatchObject({ title: 'Enter confirmation code' }));
    expect(prompt!.captcha).toBeUndefined();
    const oldCodePrompt = prompt!;
    await oldCodePrompt.secondaryAction!.run();
    await vi.waitFor(() => expect(prompt).toMatchObject({ title: 'Complete CAPTCHA to resend' }));
    const resendPrompt = prompt!;
    await expect(oldCodePrompt.secondaryAction!.run()).rejects.toMatchObject({
      code: 'NOT_CONNECTED',
    });
    expect(prompt).toBe(resendPrompt);
    await resendPrompt.submit!({ captchaToken: 'captcha-2' });
    expect(mocks.emailSendCode).toHaveBeenNthCalledWith(1, 'user@example.com', 'captcha-1');
    expect(mocks.emailSendCode).toHaveBeenNthCalledWith(2, 'user@example.com', 'captcha-2');
    const currentCodePrompt = prompt!;
    const verifying = currentCodePrompt.submit!({ code: '123456' });
    const staleResend = currentCodePrompt.secondaryAction!.run();
    await verifying;
    await expect(staleResend).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
    await expect(connecting).resolves.toMatchObject({ id: walletId });
    await session.disconnect();
  });

  it('runs the native passkey ceremony from an explicit prompt submit action', async () => {
    mocks.fetchPrivyRoute.mockResolvedValueOnce({
      passkey_auth: true,
      passkeys_for_signup_enabled: false,
      custom_oauth_providers: [],
    });
    mocks.passkeyGenerateAuthenticationOptions.mockResolvedValueOnce({
      options: {
        challenge: 'Y2hhbGxlbmdl',
        allow_credentials: [{ id: 'AQID', type: 'public-key', transports: ['internal'] }],
        extensions: {
          app_id: 'https://legacy.example',
          cred_props: true,
          hmac_create_secret: true,
        },
      },
    });
    const credential = {
      id: 'credential-id',
      rawId: new ArrayBuffer(2),
      type: 'public-key',
      response: {
        clientDataJSON: new ArrayBuffer(2),
        authenticatorData: new ArrayBuffer(2),
        signature: new ArrayBuffer(2),
        userHandle: null,
      },
      getClientExtensionResults: () => ({}),
    };
    let getOptions: CredentialRequestOptions | undefined;
    Object.defineProperty(navigator, 'credentials', {
      configurable: true,
      value: {
        get: vi.fn(async (options: CredentialRequestOptions) => {
          getOptions = options;
          return credential;
        }),
      },
    });
    const session = new PrivySession({
      appId: 'app-216',
      redirectUri: `${window.location.origin}/wallet/privy`,
    });
    let prompt: import('xrpl-connect').WalletAuthPrompt | null = null;
    session.onAuthPrompt((value) => {
      if (value) prompt = value;
    });
    const connecting = session.connect('passkey', new AbortController().signal);
    await vi.waitFor(() => expect(prompt).toMatchObject({ title: 'Sign in with a passkey' }));
    await prompt!.submit!({});
    await expect(connecting).resolves.toMatchObject({ id: walletId });
    expect(mocks.passkeyGenerateAuthenticationOptions).toHaveBeenCalledOnce();
    expect(mocks.passkeyLoginWithPasskey).toHaveBeenCalledOnce();
    expect(getOptions?.publicKey.extensions).toEqual({
      appid: 'https://legacy.example',
      credProps: true,
      hmacCreateSecret: true,
    });
    expect(getOptions?.publicKey.allowCredentials).toMatchObject([
      { type: 'public-key', transports: ['internal'] },
    ]);
    expect(Array.from(new Uint8Array(getOptions!.publicKey.allowCredentials![0].id))).toEqual([
      1, 2, 3,
    ]);
    expect(getOptions?.signal).toBeInstanceOf(AbortSignal);
    await session.disconnect();
  });

  it.each(['invalid_passkey_response', 'passkey_not_found'])(
    'does not turn a passkey login error into account creation (%s)',
    async (code) => {
      mocks.fetchPrivyRoute.mockResolvedValueOnce({
        passkey_auth: true,
        passkeys_for_signup_enabled: true,
        custom_oauth_providers: [],
      });
      const loginError = Object.assign(new Error('Passkey login failed'), { code });
      mocks.passkeyLoginWithPasskey.mockRejectedValueOnce(loginError);
      const create = vi.fn();
      Object.defineProperty(navigator, 'credentials', {
        configurable: true,
        value: {
          get: vi.fn().mockResolvedValue({
            id: 'credential-id',
            type: 'public-key',
            rawId: new ArrayBuffer(2),
            response: {
              clientDataJSON: new ArrayBuffer(2),
              authenticatorData: new ArrayBuffer(2),
              signature: new ArrayBuffer(2),
              userHandle: null,
            },
            getClientExtensionResults: () => ({}),
          }),
          create,
        },
      });
      const session = new PrivySession({
        appId: 'app-216',
        redirectUri: `${window.location.origin}/wallet/privy`,
      });
      let prompt: import('xrpl-connect').WalletAuthPrompt | null = null;
      session.onAuthPrompt((value) => {
        if (value) prompt = value;
      });
      const connecting = session.connect('passkey', new AbortController().signal);
      await vi.waitFor(() => expect(prompt?.secondaryAction?.label).toBe('Create a passkey'));
      await expect(prompt!.submit!({})).rejects.toBe(loginError);
      expect(mocks.passkeyGenerateSignupOptions).not.toHaveBeenCalled();
      expect(mocks.passkeySignupWithPasskey).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
      prompt!.cancel();
      await expect(connecting).rejects.toMatchObject({ code: 'CONNECTION_REJECTED' });
      await session.disconnect();
    }
  );

  it('does not open a passkey dialog after cancellation during option generation', async () => {
    mocks.fetchPrivyRoute.mockResolvedValueOnce({
      passkey_auth: true,
      passkeys_for_signup_enabled: false,
      custom_oauth_providers: [],
    });
    let releaseOptions!: (value: unknown) => void;
    mocks.passkeyGenerateAuthenticationOptions.mockReturnValueOnce(
      new Promise((resolve) => (releaseOptions = resolve))
    );
    const credentialsGet = vi.fn();
    Object.defineProperty(navigator, 'credentials', {
      configurable: true,
      value: { get: credentialsGet },
    });
    const session = new PrivySession({
      appId: 'app-216',
      redirectUri: `${window.location.origin}/wallet/privy`,
    });
    let prompt: import('xrpl-connect').WalletAuthPrompt | null = null;
    session.onAuthPrompt((value) => {
      if (value) prompt = value;
    });
    const connecting = session.connect('passkey', new AbortController().signal);
    await vi.waitFor(() => expect(prompt).toMatchObject({ title: 'Sign in with a passkey' }));
    const submit = prompt!.submit!({});
    await vi.waitFor(() => expect(mocks.passkeyGenerateAuthenticationOptions).toHaveBeenCalled());
    prompt!.cancel!();
    releaseOptions({ options: { challenge: 'Y2hhbGxlbmdl' } });

    await expect(submit).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
    await expect(connecting).rejects.toMatchObject({ code: 'CONNECTION_REJECTED' });
    expect(credentialsGet).not.toHaveBeenCalled();
    await session.disconnect();
  });

  it('does not open a signup dialog after cancellation during signup option generation', async () => {
    mocks.fetchPrivyRoute.mockResolvedValueOnce({
      passkey_auth: true,
      passkeys_for_signup_enabled: true,
      custom_oauth_providers: [],
    });
    let releaseOptions!: (value: unknown) => void;
    mocks.passkeyGenerateSignupOptions.mockReturnValueOnce(
      new Promise((resolve) => (releaseOptions = resolve))
    );
    const credentialsCreate = vi.fn();
    Object.defineProperty(navigator, 'credentials', {
      configurable: true,
      value: { create: credentialsCreate },
    });
    const session = new PrivySession({
      appId: 'app-216',
      redirectUri: `${window.location.origin}/wallet/privy`,
    });
    let prompt: import('xrpl-connect').WalletAuthPrompt | null = null;
    session.onAuthPrompt((value) => {
      if (value) prompt = value;
    });
    const connecting = session.connect('passkey', new AbortController().signal);
    await vi.waitFor(() => expect(prompt).toMatchObject({ title: 'Sign in with a passkey' }));
    const signup = prompt!.secondaryAction!.run();
    await vi.waitFor(() => expect(mocks.passkeyGenerateSignupOptions).toHaveBeenCalled());
    prompt!.cancel!();
    releaseOptions({
      options: {
        challenge: 'Y2hhbGxlbmdl',
        rp: { name: 'XRPL Connect' },
        user: { id: 'dXNlcg', name: 'user', display_name: 'User' },
        pub_key_cred_params: [{ type: 'public-key', alg: -7 }],
      },
    });

    await expect(signup).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
    await expect(connecting).rejects.toMatchObject({ code: 'CONNECTION_REJECTED' });
    expect(credentialsCreate).not.toHaveBeenCalled();
    await session.disconnect();
  });

  it('offers explicit passkey signup and maps registration exclusions and extensions', async () => {
    mocks.fetchPrivyRoute.mockResolvedValueOnce({
      passkey_auth: true,
      passkeys_for_signup_enabled: true,
      custom_oauth_providers: [],
    });
    mocks.passkeyGenerateSignupOptions.mockResolvedValueOnce({
      options: {
        challenge: 'Y2hhbGxlbmdl',
        rp: { name: 'XRPL Connect' },
        user: { id: 'dXNlcg', name: 'user', display_name: 'User' },
        pub_key_cred_params: [{ type: 'public-key', alg: -7 }],
        exclude_credentials: [{ id: 'BAUG', type: 'public-key', transports: ['usb'] }],
        extensions: {
          app_id: 'https://legacy.example',
          cred_props: { rk: true },
          hmac_create_secret: true,
        },
      },
    });
    const credential = {
      id: 'credential-id',
      rawId: new ArrayBuffer(2),
      type: 'public-key',
      response: {
        clientDataJSON: new ArrayBuffer(2),
        attestationObject: new ArrayBuffer(2),
        getTransports: () => ['internal'],
      },
      getClientExtensionResults: () => ({}),
    };
    let createOptions: CredentialCreationOptions | undefined;
    Object.defineProperty(navigator, 'credentials', {
      configurable: true,
      value: {
        create: vi.fn(async (options: CredentialCreationOptions) => {
          createOptions = options;
          return credential;
        }),
      },
    });
    const session = new PrivySession({
      appId: 'app-216',
      redirectUri: `${window.location.origin}/wallet/privy`,
    });
    let prompt: import('xrpl-connect').WalletAuthPrompt | null = null;
    session.onAuthPrompt((value) => {
      if (value) prompt = value;
    });
    const connecting = session.connect('passkey', new AbortController().signal);
    await vi.waitFor(() => expect(prompt).toMatchObject({ title: 'Sign in with a passkey' }));
    expect(prompt!.secondaryAction?.label).toBe('Create a passkey');
    await prompt!.secondaryAction!.run();
    await expect(connecting).resolves.toMatchObject({ id: walletId });

    expect(createOptions?.publicKey.extensions).toEqual({
      appid: 'https://legacy.example',
      credProps: true,
      hmacCreateSecret: true,
    });
    expect(createOptions?.publicKey.excludeCredentials).toMatchObject([
      { type: 'public-key', transports: ['usb'] },
    ]);
    expect(Array.from(new Uint8Array(createOptions!.publicKey.excludeCredentials![0].id))).toEqual([
      4, 5, 6,
    ]);
    await session.disconnect();
  });

  it('aborts a native passkey ceremony when its prompt is cancelled', async () => {
    mocks.fetchPrivyRoute.mockResolvedValueOnce({
      passkey_auth: true,
      passkeys_for_signup_enabled: false,
      custom_oauth_providers: [],
    });
    const credential = {
      id: 'credential-id',
      rawId: new ArrayBuffer(2),
      type: 'public-key',
      response: {
        clientDataJSON: new ArrayBuffer(2),
        authenticatorData: new ArrayBuffer(2),
        signature: new ArrayBuffer(2),
        userHandle: null,
      },
      getClientExtensionResults: () => ({}),
    };
    let releaseCredential!: (value: typeof credential) => void;
    const credentialPromise = new Promise<typeof credential>((resolve) => {
      releaseCredential = resolve;
    });
    let requestSignal: AbortSignal | undefined;
    Object.defineProperty(navigator, 'credentials', {
      configurable: true,
      value: {
        get: vi.fn(async (options: CredentialRequestOptions) => {
          requestSignal = options.signal;
          return credentialPromise;
        }),
      },
    });
    const session = new PrivySession({
      appId: 'app-216',
      redirectUri: `${window.location.origin}/wallet/privy`,
    });
    let prompt: import('xrpl-connect').WalletAuthPrompt | null = null;
    session.onAuthPrompt((value) => {
      if (value) prompt = value;
    });
    const connecting = session.connect('passkey', new AbortController().signal);
    await vi.waitFor(() => expect(prompt).toMatchObject({ title: 'Sign in with a passkey' }));
    const submit = prompt!.submit!({});
    await vi.waitFor(() => expect(requestSignal).toBeInstanceOf(AbortSignal));
    prompt!.cancel!();

    await expect(submit).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
    await expect(connecting).rejects.toMatchObject({ code: 'CONNECTION_REJECTED' });
    expect(requestSignal?.aborted).toBe(true);
    expect(mocks.passkeyLoginWithPasskey).not.toHaveBeenCalled();
    releaseCredential(credential);
    await session.disconnect();
  });

  it('rejects a human-input wait when the session is directly disconnected', async () => {
    mocks.fetchPrivyRoute.mockResolvedValueOnce({ email_auth: true, custom_oauth_providers: [] });
    const session = new PrivySession({
      appId: 'app-216',
      redirectUri: `${window.location.origin}/wallet/privy`,
    });
    const prompts: Array<unknown> = [];
    session.onAuthPrompt((prompt) => prompts.push(prompt));
    const connecting = session.connect('email', new AbortController().signal);
    await vi.waitFor(() => expect(prompts.at(-1)).toMatchObject({ title: 'Sign in with email' }));
    await session.disconnect();
    await expect(connecting).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
  });

  it('polls the low-level Farcaster channel and exposes only its connect URI', async () => {
    mocks.fetchPrivyRoute.mockResolvedValueOnce({
      farcaster_auth: true,
      custom_oauth_providers: [],
    });
    mocks.farcasterGetStatus.mockResolvedValueOnce({
      state: 'completed',
      fid: 123,
      message: 'Sign in with Farcaster',
      signature: '0xsignature',
      nonce: 'nonce',
    });
    const session = new PrivySession({
      appId: 'app-216',
      redirectUri: `${window.location.origin}/wallet/privy`,
    });
    let prompt: import('xrpl-connect').WalletAuthPrompt | null = null;
    session.onAuthPrompt((value) => {
      if (value) prompt = value;
    });
    const connecting = session.connect('farcaster', new AbortController().signal);
    await vi.waitFor(() =>
      expect(prompt).toMatchObject({
        title: 'Sign in with Farcaster',
        url: 'https://warpcast.com/~/sign-in?channelToken=channel-token',
        qrCode: 'https://warpcast.com/~/sign-in?channelToken=channel-token',
      })
    );
    await expect(connecting).resolves.toMatchObject({ id: walletId });
    expect(mocks.farcasterAuthenticate).toHaveBeenCalledWith({
      channel_token: 'channel-token',
      message: 'Sign in with Farcaster',
      signature: '0xsignature',
      fid: 123,
    });
    await session.disconnect();
  });

  it('does not authenticate Farcaster after cancellation during a pending status request', async () => {
    mocks.fetchPrivyRoute.mockResolvedValueOnce({
      farcaster_auth: true,
      custom_oauth_providers: [],
    });
    let releaseStatus!: (value: unknown) => void;
    mocks.farcasterGetStatus.mockReturnValueOnce(
      new Promise((resolve) => (releaseStatus = resolve))
    );
    const session = new PrivySession({
      appId: 'app-216',
      redirectUri: `${window.location.origin}/wallet/privy`,
    });
    let prompt: import('xrpl-connect').WalletAuthPrompt | null = null;
    session.onAuthPrompt((value) => {
      if (value) prompt = value;
    });
    const connecting = session.connect('farcaster', new AbortController().signal);
    await vi.waitFor(() => expect(prompt).toMatchObject({ title: 'Sign in with Farcaster' }));
    await vi.waitFor(() => expect(mocks.farcasterGetStatus).toHaveBeenCalled());
    prompt!.cancel!();
    releaseStatus({
      state: 'completed',
      fid: 123,
      message: 'Sign in with Farcaster',
      signature: '0xsignature',
    });

    await expect(connecting).rejects.toMatchObject({ code: 'CONNECTION_REJECTED' });
    expect(mocks.farcasterAuthenticate).not.toHaveBeenCalled();
    await session.disconnect();
  });

  it('remains constructible when login methods are omitted from runtime config', () => {
    const session = new PrivySession({
      appId: 'app-216',
      redirectUri: `${window.location.origin}/wallet/privy`,
      loginMethods: undefined as never,
    });

    expect(session.hasPendingConnection()).toBe(false);
  });

  it('performs a custom-token login and creates one user-owned native XRPL wallet', async () => {
    const accountlessUser = user([externalAccount()]);
    mocks.syncWithToken.mockImplementation(async () => {
      mocks.getAccessToken.mockResolvedValue('privy-access-token');
      mocks.userGet.mockResolvedValue({ user: accountlessUser });
      return { user: accountlessUser };
    });
    mocks.refreshUser.mockResolvedValue({ user: user([embeddedAccount(), externalAccount()]) });

    const session = makeSession();
    const wallet = await session.connect('custom', new AbortController().signal);

    expect(wallet).toEqual({ id: walletId, address, publicKey, userId });
    expect(mocks.syncWithToken).toHaveBeenCalledWith('application-jwt');
    expect(mocks.create).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        request: { chain_type: 'xrpl' },
        headers: { 'privy-idempotency-key': `xrpl-connect:app-216:${userId}:xrpl` },
      })
    );
    expect(mocks.getWallet).toHaveBeenCalledWith(expect.anything(), { wallet_id: walletId });
    expect(document.querySelectorAll('iframe')).toHaveLength(1);

    await session.disconnect();
    expect(mocks.logout).toHaveBeenCalledWith({ userId });
    expect(document.querySelectorAll('iframe')).toHaveLength(0);
  });

  it('keeps the iframe alive for logout acknowledgement, then discovers providers and logs in again', async () => {
    configureExistingUser();
    mocks.fetchPrivyRoute.mockResolvedValue({ google_oauth: true, custom_oauth_providers: [] });
    const session = makeSession();
    await session.connect(undefined, new AbortController().signal);
    const firstIframe = document.querySelector('iframe')!;
    let acknowledgeLogout!: () => void;
    mocks.logout.mockImplementationOnce(async () => {
      mocks.getAccessToken.mockResolvedValue(null);
      const acknowledged = new Promise<void>((resolve) => {
        acknowledgeLogout = resolve;
      });
      mocks.onMessage.mockImplementationOnce((message: { event: string }) => {
        if (message.event === 'logout-ack') acknowledgeLogout();
      });
      const poster = mocks.setMessagePoster.mock.calls.at(-1)![0] as { reload(): void };
      poster.reload();
      if (firstIframe.isConnected) {
        firstIframe.dispatchEvent(new Event('load'));
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: 'https://auth.privy.io',
            source: firstIframe.contentWindow,
            data: { id: 'logout-request', event: 'logout-ack' },
          })
        );
      }
      await acknowledged;
    });

    const disconnecting = session.disconnect();
    try {
      await expect(session.getLoginMethods()).resolves.toContainEqual(
        expect.objectContaining({ id: 'google' })
      );
      await disconnecting;
      expect(firstIframe.isConnected).toBe(false);
      expect(mocks.onMessage).toHaveBeenCalledWith({ id: 'logout-request', event: 'logout-ack' });
      mocks.syncWithToken.mockImplementationOnce(async () => {
        configureExistingUser();
        return { user: user() };
      });
      await expect(session.connect('custom', new AbortController().signal)).resolves.toMatchObject({
        id: walletId,
      });
      expect(mocks.syncWithToken).toHaveBeenCalledOnce();
      expect(document.querySelector('iframe')).not.toBe(firstIframe);
    } finally {
      acknowledgeLogout?.();
      await disconnecting;
      await session.disconnect();
    }
  });

  it('reuses only the existing embedded XRPL account and excludes external accounts', async () => {
    configureExistingUser();
    mocks.userGet.mockResolvedValue({ user: user([externalAccount(), embeddedAccount()]) });

    const session = makeSession([customMethod]);
    const wallet = await session.connect('custom', new AbortController().signal);

    expect(wallet.id).toBe(walletId);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.getWallet).toHaveBeenCalledWith(expect.anything(), { wallet_id: walletId });
    await session.disconnect();
  });

  it('restores the exact user and wallet without redirecting or creating', async () => {
    configureExistingUser();
    const session = makeSession([oauthMethod]);

    const wallet = await session.connect(undefined, new AbortController().signal, {
      walletId,
      userId,
    });

    expect(wallet.id).toBe(walletId);
    expect(mocks.generateURL).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    await session.disconnect();
  });

  it('does not switch identity when a restore request meets a pending OAuth callback', async () => {
    const first = makeSession([oauthMethod]);
    const firstConnect = first.connect('google', new AbortController().signal);
    await vi.waitFor(() => expect(mocks.generateURL).toHaveBeenCalled());
    resetURL(
      '/wallet/privy?privy_oauth_code=oauth-code&privy_oauth_state=oauth-state&privy_oauth_provider=google'
    );
    configureExistingUser();

    const second = makeSession([oauthMethod]);
    const wallet = await second.connect(undefined, new AbortController().signal, {
      walletId,
      userId,
    });

    expect(wallet.id).toBe(walletId);
    expect(mocks.loginWithCode).not.toHaveBeenCalled();
    expect(window.location.search).toBe('');
    await first.disconnect();
    await second.disconnect();
    await expect(firstConnect).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
  });

  it('marks an OAuth redirect as pending and never resolves it before callback return', async () => {
    const session = makeSession([oauthMethod]);
    const controller = new AbortController();
    const connecting = session.connect('google', controller.signal);

    await vi.waitFor(() => expect(mocks.generateURL).toHaveBeenCalled());
    expect(session.hasPendingConnection()).toBe(false);

    controller.abort();
    await session.disconnect();
    await expect(connecting).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
  });

  it('does not begin embedded-wallet ping until the iframe has loaded', async () => {
    mocks.setMessagePoster.mockImplementationOnce(() => undefined);
    const session = makeSession();
    const connecting = session.connect('custom', new AbortController().signal);

    await vi.waitFor(() => expect(mocks.setMessagePoster).toHaveBeenCalled());
    expect(mocks.ping).not.toHaveBeenCalled();
    document.querySelector('iframe')?.dispatchEvent(new Event('load'));

    await expect(connecting).resolves.toMatchObject({ id: walletId });
    expect(mocks.ping).toHaveBeenCalledTimes(1);
    await session.disconnect();
  });

  it('cleans up a cancelled slow iframe load and permits a later retry', async () => {
    mocks.setMessagePoster.mockImplementationOnce(() => undefined);
    const session = makeSession();
    const controller = new AbortController();
    const connecting = session.connect('custom', controller.signal);

    await vi.waitFor(() => expect(mocks.setMessagePoster).toHaveBeenCalled());
    controller.abort();
    await expect(connecting).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
    expect(document.querySelectorAll('iframe')).toHaveLength(0);

    await session.disconnect();
    const wallet = await session.connect('custom', new AbortController().signal);
    expect(wallet.id).toBe(walletId);
    expect(mocks.ping).toHaveBeenCalledTimes(1);
    await session.disconnect();
  });

  it('waits for a reloaded iframe before a later signing readiness check', async () => {
    configureExistingUser();
    const session = makeSession();
    const wallet = await session.connect('custom', new AbortController().signal);
    const poster = mocks.setMessagePoster.mock.calls[0]?.[0] as { reload: () => void };

    poster.reload();
    const signing = session.signHash(wallet, `0x${'12'.repeat(32)}`, new AbortController().signal);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.ping).toHaveBeenCalledTimes(1);
    expect(mocks.rawSign).not.toHaveBeenCalled();

    document.querySelector('iframe')?.dispatchEvent(new Event('load'));
    await expect(signing).resolves.toBe(`0x${'ab'.repeat(64)}`);
    expect(mocks.ping).toHaveBeenCalledTimes(2);
    await session.disconnect();
  });

  it('cleans the iframe and listeners when message-poster setup fails', async () => {
    const removeEventListener = vi.spyOn(window, 'removeEventListener');
    const removeIframeEventListener = vi.spyOn(HTMLIFrameElement.prototype, 'removeEventListener');
    mocks.setMessagePoster.mockImplementationOnce(() => {
      throw new Error('poster setup failed');
    });
    const session = makeSession();

    await expect(session.connect('custom', new AbortController().signal)).rejects.toThrow(
      'poster setup failed'
    );
    expect(document.querySelectorAll('iframe')).toHaveLength(0);
    expect(removeEventListener).toHaveBeenCalledWith('message', expect.any(Function));
    expect(removeIframeEventListener).toHaveBeenCalledWith('load', expect.any(Function));
    await session.disconnect();
  });

  it('does not persist an OAuth marker when cancelled immediately before OAuth setup', async () => {
    const controller = new AbortController();
    mocks.getAccessToken.mockImplementationOnce(async () => {
      controller.abort();
      return null;
    });
    const session = makeSession([oauthMethod]);

    await expect(session.connect('google', controller.signal)).rejects.toMatchObject({
      code: 'NOT_CONNECTED',
    });
    expect(mocks.generateURL).not.toHaveBeenCalled();
    expect(window.sessionStorage.length).toBe(0);
    await session.disconnect();
  });

  it('settles a direct disconnect while the OAuth redirect is being dispatched', async () => {
    const session = makeSession([oauthMethod]);
    let disconnecting: Promise<void> | undefined;
    vi.mocked(window.location.assign).mockImplementationOnce(() => {
      disconnecting = session.disconnect();
    });

    await expect(session.connect('google', new AbortController().signal)).rejects.toMatchObject({
      code: 'NOT_CONNECTED',
    });
    await disconnecting;
    expect(mocks.logout).toHaveBeenCalled();
  });

  it('completes only its own PKCE callback and cleans one-time URL parameters', async () => {
    const first = makeSession([oauthMethod]);
    const firstController = new AbortController();
    const firstConnect = first.connect('google', firstController.signal);
    await vi.waitFor(() => expect(mocks.generateURL).toHaveBeenCalled());

    resetURL(
      '/wallet/privy?privy_oauth_code=oauth-code&privy_oauth_state=oauth-state&privy_oauth_provider=google'
    );
    const second = makeSession([oauthMethod]);
    expect(second.hasPendingConnection()).toBe(true);
    configureExistingUser();
    const wallet = await second.connect(undefined, new AbortController().signal);

    expect(mocks.loginWithCode).toHaveBeenCalledWith('oauth-code', 'oauth-state', 'google');
    expect(mocks.userGet).not.toHaveBeenCalled();
    expect(window.location.search).toBe('');
    expect(wallet.id).toBe(walletId);

    await first.disconnect();
    await second.disconnect();
    await expect(firstConnect).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
  });

  it.each([
    { status: 403, code: 'invalid_origin', message: 'Origin not allowed' },
    { status: 403, code: 'oauth_account_suspended', message: 'OAuth account is suspended' },
    {
      status: 403,
      code: 'allowlist_rejected',
      message: 'Access is restricted to the app allowlist',
    },
    { status: 401, code: 'missing_or_invalid_privy_client_id', message: 'Invalid client ID' },
  ])('preserves OAuth initialization failures ($code)', async ({ message, ...details }) => {
    const failure = Object.assign(new Error(message), details);
    mocks.generateURL.mockRejectedValueOnce(failure);
    const session = makeSession([oauthMethod]);
    const lost = vi.fn();
    session.onSessionLost(lost);

    if (details.code === 'invalid_origin') {
      await expect(session.connect('google', new AbortController().signal)).rejects.toMatchObject({
        code: 'CONFIGURATION_REQUIRED',
        reason: 'origin_not_allowed',
        message: 'Origin not allowed. Add http://localhost:3000 to Allowed origins.',
        originalError: failure,
      });
    } else {
      await expect(session.connect('google', new AbortController().signal)).rejects.toBe(failure);
    }
    expect(lost).not.toHaveBeenCalled();
    expect(window.location.assign).not.toHaveBeenCalled();
    expect(window.sessionStorage.length).toBe(0);
    await session.disconnect();
  });

  it('preserves custom authentication failures before a wallet exists', async () => {
    const failure = Object.assign(new Error('The custom JWT has an invalid audience'), {
      status: 401,
      code: 'invalid_credentials',
    });
    mocks.syncWithToken.mockRejectedValueOnce(failure);
    const session = makeSession();
    await expect(session.connect('custom', new AbortController().signal)).rejects.toBe(failure);
    await session.disconnect();
  });

  it('preserves user lookup failures during connection without signalling a lost wallet', async () => {
    const failure = Object.assign(new Error('The authenticated session has expired'), {
      status: 401,
      code: 'missing_or_invalid_token',
    });
    mocks.userGet.mockRejectedValueOnce(failure);
    const session = makeSession();
    const lost = vi.fn();
    session.onSessionLost(lost);
    await expect(
      session.connect(undefined, new AbortController().signal, { walletId, userId })
    ).rejects.toBe(failure);
    expect(lost).not.toHaveBeenCalled();
    await session.disconnect();
  });

  it('reports an OAuth user cancellation as a connection rejection', async () => {
    const first = makeSession([oauthMethod]);
    const firstController = new AbortController();
    const firstConnect = first.connect('google', firstController.signal);
    await vi.waitFor(() => expect(mocks.generateURL).toHaveBeenCalled());

    resetURL(
      '/wallet/privy?privy_oauth_error=access_denied&privy_oauth_error_description=Cancelled'
    );
    const second = makeSession([oauthMethod]);
    expect(second.hasPendingConnection()).toBe(true);

    await expect(second.connect(undefined, new AbortController().signal)).rejects.toMatchObject({
      code: 'CONNECTION_REJECTED',
    });
    expect(mocks.loginWithCode).not.toHaveBeenCalled();
    expect(window.location.search).toBe('');

    await first.disconnect();
    await second.disconnect();
    await expect(firstConnect).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
  });

  it('rejects an expired callback marker without consuming its code', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(10_000);
    const first = makeSession([oauthMethod]);
    const firstController = new AbortController();
    const firstConnect = first.connect('google', firstController.signal);
    await vi.waitFor(() => expect(mocks.generateURL).toHaveBeenCalled());
    resetURL(
      '/wallet/privy?privy_oauth_code=oauth-code&privy_oauth_state=oauth-state&privy_oauth_provider=google'
    );
    now.mockReturnValue(10_001);

    // OAuth callback markers remain available for ten minutes, independently
    // of the short request timeout used by SDK operations.
    now.mockReturnValue(10_000 + 10 * 60_000 + 1);
    const second = makeSession([oauthMethod]);
    expect(second.hasPendingConnection()).toBe(false);
    await first.disconnect();
    await expect(firstConnect).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
    await second.disconnect();
  });

  it('revalidates ownership before raw hash signing', async () => {
    configureExistingUser();
    mocks.rawSign.mockImplementation(async (_client, sign, input) => {
      await sign({ message: 'wallet-api-request' });
      return {
        method: 'raw_sign',
        data: { encoding: 'hex', signature: `0x${'ab'.repeat(64)}` },
      };
    });
    const session = makeSession();
    const wallet = await session.connect('custom', new AbortController().signal);
    const signature = await session.signHash(
      wallet,
      `0x${'12'.repeat(32)}`,
      new AbortController().signal
    );

    expect(signature).toBe(`0x${'ab'.repeat(64)}`);
    expect(mocks.rawSign).toHaveBeenCalledWith(expect.anything(), expect.any(Function), {
      wallet_id: walletId,
      params: { hash: `0x${'12'.repeat(32)}` },
    });
    expect(mocks.signWithUserSigner).toHaveBeenCalledWith({ message: 'wallet-api-request' });
    await session.disconnect();
  });

  it('allows signing again after the wallet API times out and refuses its late signer request', async () => {
    configureExistingUser();
    let lateSign!: () => Promise<unknown>;
    mocks.rawSign.mockImplementationOnce(
      (_client, sign) =>
        new Promise(() => {
          lateSign = () => sign({ message: 'expired' });
        })
    );
    const session = new PrivySession({
      ...options(),
      requestTimeoutMs: STALLED_REQUEST_TIMEOUT_MS,
    });
    const wallet = await session.connect('custom', new AbortController().signal);
    const hash = `0x${'12'.repeat(32)}` as const;
    const first = session.signHash(wallet, hash, new AbortController().signal);
    const firstFailure = expect(first).rejects.toMatchObject({ code: 'OPERATION_TIMEOUT' });

    await vi.waitFor(() => expect(mocks.rawSign).toHaveBeenCalledOnce());
    await firstFailure;

    await expect(session.signHash(wallet, hash, new AbortController().signal)).resolves.toBe(
      `0x${'ab'.repeat(64)}`
    );
    await expect(lateSign()).rejects.toMatchObject({ code: 'OPERATION_TIMEOUT' });
    expect(mocks.signWithUserSigner).not.toHaveBeenCalled();
    expect(mocks.rawSign).toHaveBeenCalledTimes(2);
    await session.disconnect();
  });

  it('reports a disconnect during a pending MFA challenge as NOT_CONNECTED', async () => {
    configureExistingUser();
    mocks.mfaGenerateAuthenticationOptions.mockResolvedValue({
      options: { challenge: 'AQI', rp_id: 'localhost', user_verification: 'required' },
    });
    mocks.rawSign.mockImplementation(async (_client, sign) => {
      await sign({ message: 'wallet-api-request' });
      return { data: { encoding: 'hex', signature: `0x${'ab'.repeat(64)}` } };
    });
    // Nothing here may time out: the request timer runs until the MFA options
    // fetch resolves, so a short budget races it on a loaded runner.
    const session = new PrivySession({ ...options(), requestTimeoutMs: 60_000 });
    const prompts: unknown[] = [];
    session.onAuthPrompt((prompt) => prompts.push(prompt));
    const wallet = await session.connect('custom', new AbortController().signal);
    const client = mocks.clients.at(-1) as {
      mfaPromises: {
        rootPromise: { current: unknown };
        on: { mock: { calls: Array<[string, () => void]> } };
      };
    };
    mocks.signWithUserSigner.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          // Privy asks for MFA; rejecting its deferred fails the signer call.
          const [, emit] = client.mfaPromises.on.mock.calls.at(-1)!;
          emit();
          client.mfaPromises.rootPromise.current = { resolve: () => undefined, reject };
        })
    );

    const signing = session.signHash(wallet, `0x${'12'.repeat(32)}`, new AbortController().signal);
    await vi.waitFor(() => expect(prompts.some((prompt) => prompt !== null)).toBe(true));
    await session.disconnect();

    await expect(signing).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
  });

  it('retires a stalled embedded signer so the next signature gets a fresh client', async () => {
    configureExistingUser();
    mocks.rawSign.mockImplementation(async (_client, sign) => {
      await sign({ message: 'wallet-api-request' });
      return { data: { encoding: 'hex', signature: `0x${'ab'.repeat(64)}` } };
    });
    let release!: () => void;
    mocks.signWithUserSigner.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        })
    );
    const session = new PrivySession({
      ...options(),
      requestTimeoutMs: STALLED_REQUEST_TIMEOUT_MS,
      teardownTimeoutMs: 10,
    });
    const signal = new AbortController().signal;
    const hash = `0x${'12'.repeat(32)}` as const;
    const wallet = await session.connect('custom', signal);
    await expect(session.signHash(wallet, hash, signal)).rejects.toMatchObject({
      code: 'OPERATION_TIMEOUT',
    });
    // The stalled iframe call never settles; the next signature must not wait on it.
    await expect(session.signHash(wallet, hash, signal)).resolves.toBe(`0x${'ab'.repeat(64)}`);
    expect(mocks.Privy).toHaveBeenCalledTimes(2);
    expect(mocks.signWithUserSigner).toHaveBeenCalledTimes(2);
    mocks.getAccessToken.mockResolvedValue(accessToken(userId));
    await expect(session.getAccessToken()).resolves.toBe(accessToken(userId));
    release();
    await session.disconnect();
  });

  it('continues with a fresh client when a stalled signer is retired during client setup', async () => {
    configureExistingUser();
    mocks.getAccessToken.mockResolvedValue(accessToken(userId));
    const session = makeSession();
    await session.connect('custom', new AbortController().signal);
    const internals = session as unknown as {
      mfaController: { beginInvocation(): unknown };
      signingInvocation?: { promise: Promise<void>; mfa: unknown };
      retireStalledSigner(): void;
    };

    // ensureClient is awaiting initialization when the signer is retired.
    const token = session.getAccessToken();
    internals.signingInvocation = {
      promise: new Promise<void>(() => undefined),
      mfa: internals.mfaController.beginInvocation(),
    };
    internals.retireStalledSigner();

    await expect(token).resolves.toBe(accessToken(userId));
    expect(mocks.Privy).toHaveBeenCalledTimes(2);
    await session.disconnect();
  });

  it('does not count a prompt listener that throws as a delivered prompt', async () => {
    const session = makeSession();
    const emit = (prompt: null): boolean =>
      (session as unknown as { emitAuthPrompt(value: null): boolean }).emitAuthPrompt(prompt);
    const unsubscribe = session.onAuthPrompt(() => {
      throw new Error('render failed');
    });

    expect(emit(null)).toBe(false);
    session.onAuthPrompt(() => undefined);
    expect(emit(null)).toBe(true);
    unsubscribe();
    await session.disconnect();
  });

  it('verifies the signer once for a burst of signatures and again after a failure', async () => {
    configureExistingUser();
    const session = makeSession();
    const wallet = await session.connect('custom', new AbortController().signal);
    const hash = `0x${'12'.repeat(32)}` as const;
    const sign = (): Promise<string> =>
      session.signHash(wallet, hash, new AbortController().signal);
    mocks.userGet.mockClear();
    mocks.getWallet.mockClear();
    mocks.ping.mockClear();

    await sign();
    await sign();
    expect(mocks.userGet).toHaveBeenCalledTimes(1);
    expect(mocks.getWallet).toHaveBeenCalledTimes(1);
    expect(mocks.ping).toHaveBeenCalledTimes(1);

    mocks.rawSign.mockRejectedValueOnce(new Error('signing failed'));
    await expect(sign()).rejects.toThrow('signing failed');
    await sign();
    expect(mocks.userGet).toHaveBeenCalledTimes(2);
    expect(mocks.getWallet).toHaveBeenCalledTimes(2);
    await session.disconnect();
  });

  it('does not apply the SDK timeout to the application token callback', async () => {
    const slowMethod: PrivyLoginMethod = {
      id: 'slow',
      getCustomToken: () =>
        new Promise((resolve) => setTimeout(() => resolve('application-jwt'), 250)),
    };
    const session = makeSession([slowMethod]);

    await expect(session.connect('slow', new AbortController().signal)).resolves.toMatchObject({
      id: walletId,
    });
    await session.disconnect();
  });

  it('stops waiting for the application token callback on cancellation', async () => {
    const pendingMethod: PrivyLoginMethod = {
      id: 'pending',
      getCustomToken: () => new Promise<string>(() => {}),
    };
    const session = makeSession([pendingMethod]);
    const controller = new AbortController();
    const connecting = session.connect('pending', controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 0));

    controller.abort();
    await expect(connecting).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
    const started = Date.now();
    await session.disconnect();
    // The callback is not SDK work, so the teardown does not wait out the timeout for it.
    expect(Date.now() - started).toBeLessThan(90);
  });

  it('keeps monitoring the session after a stalled signer was retired', async () => {
    configureExistingUser();
    mocks.rawSign.mockImplementation(async (_client, sign) => {
      await sign({ message: 'wallet-api-request' });
      return { data: { encoding: 'hex', signature: `0x${'ab'.repeat(64)}` } };
    });
    mocks.signWithUserSigner.mockImplementationOnce(() => new Promise<void>(() => undefined));
    const session = new PrivySession({
      ...options(),
      requestTimeoutMs: STALLED_REQUEST_TIMEOUT_MS,
      teardownTimeoutMs: 10,
    });
    const signal = new AbortController().signal;
    const wallet = await session.connect('custom', signal);
    await expect(session.signHash(wallet, `0x${'12'.repeat(32)}`, signal)).rejects.toMatchObject({
      code: 'OPERATION_TIMEOUT',
    });
    const lost = vi.fn();
    session.onSessionLost(lost);

    // The Privy session is revoked elsewhere while no client exists.
    mocks.getAccessToken.mockResolvedValue(null);
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.waitFor(() => expect(lost).toHaveBeenCalledTimes(1));
    await session.disconnect();
  });

  it('does not report transient or configuration refresh errors as session loss, but reports token expiry', async () => {
    configureExistingUser();
    const session = makeSession();
    await session.connect('custom', new AbortController().signal);
    const lost = vi.fn();
    session.onSessionLost(lost);

    mocks.refreshUser.mockRejectedValueOnce(new Error('temporary network failure'));
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(lost).not.toHaveBeenCalled();

    mocks.refreshUser.mockRejectedValueOnce(
      Object.assign(new Error('Origin not allowed'), { status: 403, code: 'invalid_origin' })
    );
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(lost).not.toHaveBeenCalled();

    mocks.getAccessToken.mockResolvedValue(null);
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.waitFor(() => expect(lost).toHaveBeenCalledTimes(1));
    await session.disconnect();
  });

  it('stops a readiness failure before wallet creation', async () => {
    const accountlessUser = user([externalAccount()]);
    mocks.syncWithToken.mockImplementation(async () => {
      mocks.getAccessToken.mockResolvedValue('privy-access-token');
      mocks.userGet.mockResolvedValue({ user: accountlessUser });
      return { user: accountlessUser };
    });
    mocks.ping.mockResolvedValue(false);
    const session = makeSession();

    await expect(session.connect('custom', new AbortController().signal)).rejects.toMatchObject({
      code: 'OPERATION_TIMEOUT',
      reason: 'iframe_not_ready',
    });
    expect(mocks.create).not.toHaveBeenCalled();
    await session.disconnect();
  });

  it('bounds the wait for SDK work that never settles and lets the next login proceed', async () => {
    let releaseSync: (() => void) | undefined;
    mocks.syncWithToken.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseSync = resolve;
        })
    );
    const session = makeSession();
    const firstConnect = session.connect('custom', new AbortController().signal);
    await vi.waitFor(() => expect(mocks.syncWithToken).toHaveBeenCalled());
    await expect(firstConnect).rejects.toMatchObject({ code: 'OPERATION_TIMEOUT' });

    await session.disconnect();
    await vi.waitFor(() => expect(mocks.logout).toHaveBeenCalledTimes(1));

    // The hung call no longer blocks cleanup, so a new login completes.
    mocks.getWallet.mockResolvedValue(walletApi());
    await expect(session.connect('custom', new AbortController().signal)).resolves.toMatchObject({
      id: walletId,
    });
    await session.disconnect();
    await vi.waitFor(() => expect(mocks.logout).toHaveBeenCalledTimes(2));

    // If the abandoned login completes late it could sign the user back in,
    // so it is followed by another logout.
    releaseSync?.();
    await vi.waitFor(() => expect(mocks.logout).toHaveBeenCalledTimes(3));
  });

  it('does not log out again for abandoned SDK work while a newer session is active', async () => {
    let releaseSync: (() => void) | undefined;
    mocks.syncWithToken.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseSync = resolve;
        })
    );
    const session = makeSession();
    await expect(session.connect('custom', new AbortController().signal)).rejects.toMatchObject({
      code: 'OPERATION_TIMEOUT',
    });
    await session.disconnect();
    await vi.waitFor(() => expect(mocks.logout).toHaveBeenCalledTimes(1));

    await session.connect('custom', new AbortController().signal);
    releaseSync?.();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.logout).toHaveBeenCalledTimes(1);
    await session.disconnect();
  });

  it('ends a stale login that replaces a newer connection after it was abandoned', async () => {
    const active = modelActiveSession();
    const session = makeSession();
    const lost = vi.fn();
    session.onSessionLost(lost);
    const completeStaleLogin = await abandonLogin(session, active);
    await session.disconnect();
    // Provider logout runs after the bounded wait for the abandoned login, which
    // disconnect() itself does not outlast.
    await vi.waitFor(() => expect(mocks.logout).toHaveBeenCalledOnce());

    // The next person connects. The abandoned login then completes, and the SDK
    // makes its user active in place of theirs.
    mocks.syncWithToken.mockImplementationOnce(async () => active.signIn(user()));
    const wallet = await session.connect('custom', new AbortController().signal);
    completeStaleLogin();

    await vi.waitFor(() => expect(lost).toHaveBeenCalledOnce());
    expect(mocks.logout).toHaveBeenLastCalledWith({ userId: staleUser().id });
    expect(active.user).toBeNull();
    // The replaced connection cannot continue as the stale user.
    await expect(
      session.signHash(wallet, `0x${'12'.repeat(32)}`, new AbortController().signal)
    ).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
    // Resuming cannot hand the stale session to whoever uses the device next.
    await expect(session.connect(undefined, new AbortController().signal)).rejects.toThrow(
      'Privy login method is required when no session is available'
    );
    await session.disconnect();
  });

  it.each([
    ['in the same turn as the cleanup deadline', true],
    ['after the cleanup deadline', false],
  ])(
    'logs out a stale login that completes %s with no newer connection',
    async (_when, atDeadline) => {
      const active = modelActiveSession();
      const session = makeSession();
      const completeStaleLogin = await abandonLogin(session, active);
      if (atDeadline) {
        // The deadline ends the wait and starts the logout in one turn; the
        // abandoned login completes right after that logout.
        mocks.logout.mockImplementationOnce(async () => {
          active.user = null;
          completeStaleLogin();
        });
      }
      await session.disconnect();
      if (!atDeadline) {
        // disconnect() can resolve before the cleanup deadline; complete the
        // login only once the deadline has passed and the first logout ran.
        await vi.waitFor(() => expect(mocks.logout).toHaveBeenCalledOnce());
        completeStaleLogin();
      }

      await vi.waitFor(() => expect(mocks.logout).toHaveBeenCalledTimes(2));
      expect(active.user).toBeNull();
      await expect(session.connect(undefined, new AbortController().signal)).rejects.toThrow(
        'Privy login method is required when no session is available'
      );
    }
  );

  it('leaves a newer connection alone when its own user is active once abandoned work settles', async () => {
    const active = modelActiveSession();
    const session = makeSession();
    const lost = vi.fn();
    session.onSessionLost(lost);
    let completeDiscovery!: () => void;
    mocks.fetchPrivyRoute.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          completeDiscovery = () => resolve({ custom_oauth_providers: [] });
        })
    );
    const discovering = expect(session.getLoginMethods()).rejects.toMatchObject({
      code: 'OPERATION_TIMEOUT',
    });
    const completeStaleLogin = await abandonLogin(session, active);
    await session.disconnect();
    await discovering;
    // Let the disconnect's provider logout finish before the stale login lands.
    await vi.waitFor(() => expect(mocks.logout).toHaveBeenCalledOnce());

    // The abandoned login completes first. Choosing a method ends its session
    // before the next person signs in.
    completeStaleLogin();
    mocks.syncWithToken.mockImplementationOnce(async () => active.signIn(user()));
    const wallet = await session.connect('custom', new AbortController().signal);
    expect(mocks.logout).toHaveBeenLastCalledWith({ userId: staleUser().id });

    // The remaining abandoned work settles while the newer connection is active.
    completeDiscovery();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.logout).toHaveBeenCalledTimes(2);
    expect(lost).not.toHaveBeenCalled();
    expect(active.user).toEqual(user());
    await expect(
      session.signHash(wallet, `0x${'12'.repeat(32)}`, new AbortController().signal)
    ).resolves.toMatch(/^0x/);
    await session.disconnect();
  });

  it('ends a stale login that completes while a newer login is still in progress', async () => {
    const active = modelActiveSession();
    let provideToken: ((token: string) => void) | undefined;
    const session = makeSession([
      customMethod,
      {
        id: 'company',
        getCustomToken: () =>
          new Promise<string>((resolve) => {
            provideToken = resolve;
          }),
      },
    ]);
    const lost = vi.fn();
    session.onSessionLost(lost);
    const completeStaleLogin = await abandonLogin(session, active);
    await session.disconnect();

    const connecting = session.connect('company', new AbortController().signal);
    await vi.waitFor(() => expect(provideToken).toBeDefined());
    completeStaleLogin();
    await vi.waitFor(() =>
      expect(mocks.logout).toHaveBeenLastCalledWith({ userId: staleUser().id })
    );
    expect(active.user).toBeNull();

    // The newer login was not using the stale session, so it still completes.
    mocks.syncWithToken.mockImplementationOnce(async () => active.signIn(user()));
    provideToken?.('company-jwt');
    await expect(connecting).resolves.toMatchObject({ id: walletId, userId });
    expect(lost).not.toHaveBeenCalled();
    expect(active.user).toEqual(user());
    await session.disconnect();
  });

  it('retries SDK initialization after it timed out', async () => {
    mocks.initialize.mockImplementationOnce(() => new Promise<void>(() => undefined));
    const session = makeSession();
    await expect(session.connect('custom', new AbortController().signal)).rejects.toMatchObject({
      code: 'OPERATION_TIMEOUT',
    });
    await session.disconnect();

    await expect(session.connect('custom', new AbortController().signal)).resolves.toMatchObject({
      id: walletId,
    });
    expect(mocks.initialize).toHaveBeenCalledTimes(2);
    await session.disconnect();
  });

  it('retries SDK initialization after cancellation and disconnect', async () => {
    mocks.initialize.mockImplementationOnce(() => new Promise<void>(() => undefined));
    const session = makeSession();
    const controller = new AbortController();
    const firstConnect = session.connect('custom', controller.signal);
    await vi.waitFor(() => expect(mocks.initialize).toHaveBeenCalledTimes(1));

    controller.abort();
    await expect(firstConnect).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
    await session.disconnect();

    await expect(session.connect('custom', new AbortController().signal)).resolves.toMatchObject({
      id: walletId,
    });
    expect(mocks.initialize).toHaveBeenCalledTimes(2);
    await session.disconnect();
  });

  it('does not clear a newer initialization when an abandoned one rejects late', async () => {
    let rejectFirst: ((error: unknown) => void) | undefined;
    mocks.initialize
      .mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectFirst = reject;
          })
      )
      .mockImplementationOnce(async () => undefined);
    const session = makeSession();
    const controller = new AbortController();
    const firstConnect = session.connect('custom', controller.signal);
    await vi.waitFor(() => expect(mocks.initialize).toHaveBeenCalledTimes(1));

    controller.abort();
    await expect(firstConnect).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
    await session.disconnect();

    const secondConnect = session.connect('custom', new AbortController().signal);
    await vi.waitFor(() => expect(mocks.initialize).toHaveBeenCalledTimes(2));
    rejectFirst?.(new Error('abandoned initialization failed'));

    await expect(secondConnect).resolves.toMatchObject({ id: walletId });
    await session.getLoginMethods();
    expect(mocks.initialize).toHaveBeenCalledTimes(2);
    await session.disconnect();
  });

  it('retries SDK initialization after discovery cancellation', async () => {
    mocks.initialize.mockImplementationOnce(() => new Promise<void>(() => undefined));
    const session = makeSession();
    const controller = new AbortController();
    const discovery = session.getLoginMethods(controller.signal);
    await vi.waitFor(() => expect(mocks.initialize).toHaveBeenCalledTimes(1));

    controller.abort();
    await expect(discovery).rejects.toMatchObject({ code: 'NOT_CONNECTED' });

    await expect(session.getLoginMethods()).resolves.toHaveLength(1);
    expect(mocks.initialize).toHaveBeenCalledTimes(2);
    await session.disconnect();
  });

  it('ends a leftover session before authenticating with an explicitly chosen method', async () => {
    configureExistingUser();
    const order: string[] = [];
    mocks.logout.mockImplementationOnce(async () => {
      order.push('logout');
    });
    mocks.syncWithToken.mockImplementationOnce(async () => {
      order.push('login');
      return { user: user() };
    });
    const session = makeSession();

    await expect(session.connect('custom', new AbortController().signal)).resolves.toMatchObject({
      id: walletId,
    });
    expect(order).toEqual(['logout', 'login']);
    expect(mocks.logout).toHaveBeenCalledWith({ userId });
    await session.disconnect();
  });

  it('does not connect a leftover session when ending it fails', async () => {
    configureExistingUser();
    mocks.logout.mockRejectedValueOnce(new Error('logout failed'));
    const session = makeSession();

    await expect(session.connect('custom', new AbortController().signal)).rejects.toThrow(
      'logout failed'
    );
    expect(mocks.syncWithToken).not.toHaveBeenCalled();
    expect(mocks.getWallet).not.toHaveBeenCalled();
    await session.disconnect();
  });

  it('reuses an existing session only when no login method is requested', async () => {
    configureExistingUser();
    const session = makeSession();

    await expect(session.connect(undefined, new AbortController().signal)).resolves.toMatchObject({
      id: walletId,
      userId,
    });
    expect(mocks.logout).not.toHaveBeenCalled();
    expect(mocks.syncWithToken).not.toHaveBeenCalled();
    await session.disconnect();
  });

  it('keeps the Privy session when asked to preserve it on disconnect', async () => {
    configureExistingUser();
    const session = makeSession();
    await session.connect(undefined, new AbortController().signal);

    await session.disconnect({ preserveProviderSession: true });

    expect(mocks.logout).not.toHaveBeenCalled();
    expect(document.querySelector('iframe')).toBeNull();
    await expect(session.connect(undefined, new AbortController().signal)).resolves.toMatchObject({
      id: walletId,
    });
    await session.disconnect();
  });

  it('fails a prompt-based login immediately when nothing can show the prompt', async () => {
    mocks.fetchPrivyRoute.mockResolvedValue({ email_auth: true, custom_oauth_providers: [] });
    const session = new PrivySession({
      appId: 'app-216',
      redirectUri: `${window.location.origin}/wallet/privy`,
      timeoutMs: 100,
    });

    await expect(session.connect('email', new AbortController().signal)).rejects.toThrow(
      /needs an authentication prompt/
    );
    expect(mocks.emailSendCode).not.toHaveBeenCalled();
    await session.disconnect();
  });

  it('ignores generic OAuth parameters that belong to the application', async () => {
    const first = makeSession([oauthMethod]);
    const firstConnect = first.connect('google', new AbortController().signal);
    await vi.waitFor(() => expect(mocks.generateURL).toHaveBeenCalled());

    resetURL('/wallet/privy?error=access_denied&code=app-code&state=app-state&scope=openid');
    const second = makeSession([oauthMethod]);
    expect(second.hasPendingConnection()).toBe(false);

    // Connecting neither treats them as a Privy callback nor strips them.
    await expect(second.connect(undefined, new AbortController().signal)).rejects.toThrow(
      'Privy login method is required when no session is available'
    );
    expect(window.location.search).toBe(
      '?error=access_denied&code=app-code&state=app-state&scope=openid'
    );
    expect(mocks.loginWithCode).not.toHaveBeenCalled();

    await first.disconnect();
    await second.disconnect();
    await expect(firstConnect).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
  });

  it('keeps the provider message for an OAuth error that is not a user denial', async () => {
    const first = makeSession([oauthMethod]);
    const firstConnect = first.connect('google', new AbortController().signal);
    await vi.waitFor(() => expect(mocks.generateURL).toHaveBeenCalled());

    resetURL(
      '/wallet/privy?privy_oauth_error=invalid_origin&privy_oauth_error_description=Origin%20not%20allowed'
    );
    const second = makeSession([oauthMethod]);
    const failure = await second
      .connect(undefined, new AbortController().signal)
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe(
      'Origin not allowed. Add http://localhost:3000 to Allowed origins.'
    );
    expect((failure as { code?: string }).code).toBe('CONFIGURATION_REQUIRED');
    expect((failure as { reason?: string }).reason).toBe('origin_not_allowed');

    await first.disconnect();
    await second.disconnect();
    await expect(firstConnect).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
  });

  it('labels explicit methods from their label, the dashboard, or the provider name', async () => {
    mocks.fetchPrivyRoute.mockResolvedValue({
      github_oauth: true,
      custom_oauth_providers: [
        { enabled: true, provider: 'custom:acme', provider_display_name: 'Acme SSO' },
      ],
    });
    const session = makeSession([
      { id: 'google', oauthProvider: 'google' },
      { id: 'github', oauthProvider: 'github', label: 'Work GitHub' },
      { id: 'custom:acme', oauthProvider: 'custom:acme' },
      { id: 'company', label: 'Company account', getCustomToken: async () => 'jwt' },
      { id: 'legacy', getCustomToken: async () => 'jwt' },
    ]);

    const labels = Object.fromEntries(
      (await session.getLoginMethods()).map(({ id, label }) => [id, label])
    );
    expect(labels).toEqual({
      google: 'Google',
      github: 'Work GitHub',
      'custom:acme': 'Acme SSO',
      company: 'Company account',
      legacy: 'legacy',
    });
    await session.disconnect();
  });

  it('logs out when a disconnect joins a cleanup that preserves the session', async () => {
    configureExistingUser();
    mocks.userGet.mockImplementation(() => new Promise(() => {}));
    const session = makeSession();
    await expect(
      session.connect(undefined, new AbortController().signal, { walletId, userId })
    ).rejects.toMatchObject({ code: 'OPERATION_TIMEOUT' });

    // The preserving cleanup is still waiting for the abandoned request.
    const preserving = session.disconnect({ preserveProviderSession: true });
    const explicit = session.disconnect();
    await Promise.all([preserving, explicit]);

    await vi.waitFor(() => expect(mocks.logout).toHaveBeenCalledOnce());
  });

  it('keeps a Farcaster login alive across a failed status poll', async () => {
    mocks.fetchPrivyRoute.mockResolvedValueOnce({
      farcaster_auth: true,
      custom_oauth_providers: [],
    });
    mocks.farcasterGetStatus
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({
        state: 'completed',
        fid: 123,
        message: 'Sign in with Farcaster',
        signature: '0xsignature',
      });
    const session = new PrivySession({
      appId: 'app-216',
      redirectUri: `${window.location.origin}/wallet/privy`,
    });
    session.onAuthPrompt(() => undefined);

    await expect(session.connect('farcaster', new AbortController().signal)).resolves.toMatchObject(
      { id: walletId }
    );
    expect(mocks.farcasterGetStatus).toHaveBeenCalledTimes(2);
    await session.disconnect();
  });

  it('fails a Farcaster login once its status poll keeps failing', async () => {
    mocks.fetchPrivyRoute.mockResolvedValueOnce({
      farcaster_auth: true,
      custom_oauth_providers: [],
    });
    mocks.farcasterGetStatus.mockRejectedValue(new Error('channel expired'));
    const session = new PrivySession({
      appId: 'app-216',
      redirectUri: `${window.location.origin}/wallet/privy`,
    });
    session.onAuthPrompt(() => undefined);

    await expect(session.connect('farcaster', new AbortController().signal)).rejects.toThrow(
      'channel expired'
    );
    expect(mocks.farcasterGetStatus).toHaveBeenCalledTimes(3);
    expect(mocks.farcasterAuthenticate).not.toHaveBeenCalled();
    await session.disconnect();
  }, 10_000);
});

describe('PrivyAdapter OAuth return through WalletManager', () => {
  // The adapter validates the wallet as an XRPL secp256k1 key pair.
  const validPublicKey = Array.from(secp256k1.getPublicKey('1'.padStart(64, '0')), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
  const validAddress = deriveAddress(validPublicKey);

  function configureValidWallet(): void {
    const account = { ...embeddedAccount(), address: validAddress, public_key: validPublicKey };
    mocks.loginWithCode.mockResolvedValue({ user: user([account]) });
    mocks.userGet.mockResolvedValue({ user: user([account]) });
    mocks.refreshUser.mockResolvedValue({ user: user([account]) });
    mocks.getWallet.mockResolvedValue({
      ...walletApi(),
      address: validAddress,
      public_key: validPublicKey,
    });
  }

  it('completes a first login on the network it was requested on', async () => {
    // No manager network: the login alone asks for testnet.
    const storage = new MemoryStorageAdapter();
    const leaving = new WalletManager({
      adapters: [new PrivyAdapter(options([oauthMethod]))],
      storage,
      autoConnect: false,
    });
    const login = leaving.connect('privy', { network: 'testnet', loginMethod: 'google' });
    void login.catch(() => undefined);
    await vi.waitFor(() => expect(window.location.assign).toHaveBeenCalledOnce());

    // The OAuth provider redirects back to a fresh page with empty manager state.
    resetURL(
      '/wallet/privy?privy_oauth_code=oauth-code&privy_oauth_state=oauth-state&privy_oauth_provider=google'
    );
    configureExistingUser();
    configureValidWallet();
    const manager = new WalletManager({
      adapters: [new PrivyAdapter(options([oauthMethod]))],
      storage,
      autoConnect: false,
    });

    await expect(manager.reconnect()).resolves.toMatchObject({
      address: validAddress,
      network: { id: 'testnet' },
    });
    expect(mocks.loginWithCode).toHaveBeenCalledWith('oauth-code', 'oauth-state', 'google');
    expect((await new Storage(storage).loadState())?.requestedNetwork).toBe('testnet');

    await manager.disconnect();
    await leaving.disconnect();
    await expect(login).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
  });
});
