import Privy, { create, getWallet, LocalStorage, rawSign } from '@privy-io/js-sdk-core';
import { AppConfig } from '@privy-io/routes';
import {
  createWalletError,
  isWalletError,
  WalletError,
  WalletErrorCode,
  type WalletAuthPrompt,
  type WalletLoginMethod,
  type WalletErrorReason,
} from 'xrpl-connect/core';
import { resolveLoginIcon } from './login-icons';
import type {
  PrivyLoginMethod,
  PrivyOAuthProvider,
  PrivySessionOptions,
  PrivyWallet,
} from './session-types';
import { PrivyMfaController, type PrivyMfaApi, type PrivyMfaInvocation } from './mfa';
import {
  asPasskeyCredential,
  base64UrlToBytes,
  passkeyAuthenticationOptions,
  passkeyChallenge,
  passkeyRegistrationOptions,
  passkeyRelyingParty,
  toAuthenticationResponse,
  toRegistrationResponse,
} from './webauthn';

const DEFAULT_TIMEOUT_MS = 15_000;
const SESSION_CHECK_INTERVAL_MS = 60_000;
/** How long a verified signer is trusted, so a burst of signatures verifies once. */
const SIGNER_VERIFICATION_TTL_MS = 30_000;
const OAUTH_MARKER_TTL_MS = 10 * 60_000;
const PENDING_MARKER_VERSION = 1;
const FARCASTER_POLL_INTERVAL_MS = 1_000;
const FARCASTER_POLL_TIMEOUT_MS = 10 * 60_000;
const FARCASTER_MAX_POLL_FAILURES = 3;

type PrivyClient = InstanceType<typeof Privy>;

interface PendingConnectionMarker {
  version: typeof PENDING_MARKER_VERSION;
  appId: string;
  clientId: string | null;
  methodId: string;
  attemptId: string;
  expiresAt: number;
}

interface OAuthCallback {
  code?: string;
  state?: string;
  provider?: string;
  error?: string;
  errorDescription?: string;
}

interface EmbeddedXrplAccount {
  id: string;
  address: string;
  chain_type: 'xrpl';
  connector_type: 'embedded';
  type: 'wallet';
  wallet_client: 'privy';
  wallet_client_type: 'privy';
  user_can_sign: true;
  public_key?: string;
}

interface PrivyUser {
  id: string;
  linked_accounts: readonly unknown[];
}

interface IframeState {
  element: HTMLIFrameElement;
  onMessage: (event: MessageEvent) => void;
  onLoad: () => void;
  loaded: boolean;
  loadPromise: Promise<void>;
  resolveLoad: () => void;
  rejectLoad: (error: unknown) => void;
}

interface ConnectionAttempt {
  id: string;
  redirectReject?: (error: unknown) => void;
}

interface DashboardCustomOAuthProvider {
  enabled?: boolean;
  provider?: string;
  provider_display_name?: string;
  provider_icon_url?: string;
}

/** Public fields returned by the typed Privy AppConfig route. */
interface DashboardConfig {
  apple_oauth?: boolean;
  captcha_enabled?: boolean;
  captcha_site_key?: string;
  custom_oauth_providers?: readonly DashboardCustomOAuthProvider[];
  discord_oauth?: boolean;
  email_auth?: boolean;
  enabled_captcha_provider?: 'turnstile' | 'hcaptcha' | null;
  farcaster_auth?: boolean;
  github_oauth?: boolean;
  google_oauth?: boolean;
  guest_auth?: boolean;
  instagram_oauth?: boolean;
  line_oauth?: boolean;
  linkedin_oauth?: boolean;
  passkey_auth?: boolean;
  passkeys_for_signup_enabled?: boolean;
  sms_auth?: boolean;
  spotify_oauth?: boolean;
  telegram_auth?: boolean;
  telegram_auth_config?: { seamless_auth_enabled?: boolean };
  telegram_seamless_auth_enabled?: boolean;
  telegram_oauth?: boolean;
  tiktok_oauth?: boolean;
  twitch_oauth?: boolean;
  twitter_oauth?: boolean;
  wallet_auth?: boolean;
  external_wallets_for_signup_enabled?: boolean;
  whatsapp_enabled?: boolean;
}

type DashboardMethodKind =
  | 'email'
  | 'phone'
  | 'oauth'
  | 'passkey'
  | 'farcaster'
  | 'guest'
  | 'telegram-native'
  | 'custom-token';

interface ResolvedLoginMethod {
  id: string;
  label: string;
  icon?: string;
  kind: DashboardMethodKind;
  oauthProvider?: string;
  explicit?: PrivyLoginMethod;
}

interface PromptControls<T> {
  step(): PromptStep;
  show(prompt: WalletAuthPrompt, step: PromptStep): void;
  run<R>(step: PromptStep, operation: () => Promise<R>): Promise<R>;
  complete(value: T): void;
  fail(error: unknown): void;
  cancel(step: PromptStep): void;
  isActive(step?: PromptStep): boolean;
}

interface PromptStep {
  active: boolean;
  signal: AbortSignal;
  controller: AbortController;
}

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
  return typeof value === 'object' && value !== null ? (value as UnknownRecord) : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function operationTimeout(label: string, reason: WalletErrorReason): WalletError {
  return createWalletError.operationTimeout(label, undefined, reason);
}

function originNotAllowed(error: unknown): boolean {
  const record = asRecord(error);
  const code = record?.code ?? record?.privyErrorCode;
  return code === 'invalid_origin' || /origin\s+not\s+allowed/i.test(errorMessage(error));
}

function originConfigurationError(origin: string, originalError?: unknown): WalletError {
  return new WalletError(
    WalletErrorCode.CONFIGURATION_REQUIRED,
    `Origin not allowed. Add ${origin} to Allowed origins.`,
    originalError instanceof Error ? originalError : undefined,
    'origin_not_allowed'
  );
}

function isAuthenticationLoss(error: unknown): boolean {
  const record = asRecord(error);
  const status = record?.status;
  if (status === 401) return true;

  const code = record?.code ?? record?.privyErrorCode;
  if (typeof code === 'string') {
    return code === 'missing_or_invalid_token' || code === 'must_be_authenticated';
  }

  const message = errorMessage(error);
  return /not authenticated|not logged in|missing access token|session (?:has )?expired|unauthorized/i.test(
    message
  );
}

function normalizePublicKey(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const publicKey = value.replace(/^0x/i, '');
  return /^(?:02|03)[a-f0-9]{64}$/i.test(publicKey) ? publicKey.toUpperCase() : null;
}

function createAttemptId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID();
  if (cryptoApi) {
    const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function hasOwnString(record: UnknownRecord, key: string): boolean {
  return typeof record[key] === 'string' && record[key] !== '';
}

function isEmbeddedXrplAccount(value: unknown): value is EmbeddedXrplAccount {
  const account = asRecord(value);
  return (
    account !== null &&
    hasOwnString(account, 'id') &&
    hasOwnString(account, 'address') &&
    account.type === 'wallet' &&
    account.chain_type === 'xrpl' &&
    account.connector_type === 'embedded' &&
    account.wallet_client === 'privy' &&
    account.wallet_client_type === 'privy' &&
    account.user_can_sign === true
  );
}

function isOAuthRejection(error: unknown): boolean {
  const record = asRecord(error);
  const code = record?.code ?? record?.privyErrorCode;
  if (typeof code === 'string') {
    return ['oauth_user_denied', 'access_denied', 'exited_auth_flow'].includes(code);
  }
  return /access_denied|user(?:_| )?(?:cancel|reject)|oauth.*(?:cancel|denied)|(?:cancel|denied).*oauth/i.test(
    errorMessage(error)
  );
}

function connectionRejected(
  error: unknown
): ReturnType<typeof createWalletError.connectionRejected> {
  return createWalletError.connectionRejected(
    'Privy',
    error instanceof Error ? error : new Error(errorMessage(error))
  );
}

const DASHBOARD_OAUTH_METHODS: ReadonlyArray<{
  provider: PrivyOAuthProvider;
  label: string;
  enabled: keyof DashboardConfig;
}> = [
  { provider: 'google', label: 'Google', enabled: 'google_oauth' },
  { provider: 'github', label: 'GitHub', enabled: 'github_oauth' },
  { provider: 'discord', label: 'Discord', enabled: 'discord_oauth' },
  { provider: 'twitter', label: 'X', enabled: 'twitter_oauth' },
  { provider: 'spotify', label: 'Spotify', enabled: 'spotify_oauth' },
  { provider: 'instagram', label: 'Instagram', enabled: 'instagram_oauth' },
  { provider: 'tiktok', label: 'TikTok', enabled: 'tiktok_oauth' },
  { provider: 'linkedin', label: 'LinkedIn', enabled: 'linkedin_oauth' },
  { provider: 'apple', label: 'Apple', enabled: 'apple_oauth' },
  { provider: 'line', label: 'LINE', enabled: 'line_oauth' },
  { provider: 'twitch', label: 'Twitch', enabled: 'twitch_oauth' },
  { provider: 'telegram', label: 'Telegram', enabled: 'telegram_oauth' },
];

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function dashboardMethodToPublic(method: ResolvedLoginMethod): WalletLoginMethod {
  return {
    id: method.id,
    label: method.label,
    connectOptions: { loginMethod: method.id },
    icon: resolveLoginIcon(method),
  };
}

function userFromResponse(value: unknown): PrivyUser {
  const response = asRecord(value);
  const candidate = asRecord(response?.user) ?? response;
  if (
    candidate === null ||
    typeof candidate.id !== 'string' ||
    candidate.id.length === 0 ||
    !Array.isArray(candidate.linked_accounts)
  ) {
    throw new Error('Privy did not return a valid authenticated user');
  }
  return { id: candidate.id, linked_accounts: candidate.linked_accounts };
}

/**
 * The user a Privy access token was issued to, from its documented `sub`
 * claim. It is read locally, without verification, only to tell whose stored
 * session the SDK holds; it never authenticates anyone.
 */
function accessTokenUserId(token: string): string | undefined {
  try {
    const payload = new TextDecoder().decode(base64UrlToBytes(token.split('.')[1] ?? ''));
    const claims = asRecord(JSON.parse(payload));
    return isNonEmptyString(claims?.sub) ? claims.sub : undefined;
  } catch {
    return undefined;
  }
}

const OAUTH_CALLBACK_PARAMS = [
  'privy_oauth_code',
  'privy_oauth_state',
  'privy_oauth_provider',
  'privy_oauth_error',
  'privy_oauth_error_description',
] as const;

/**
 * Read Privy's callback from the redirect URL. Only Privy-namespaced
 * parameters are recognized: generic OAuth names such as `code`, `state` and
 * `error` belong to the host application and its other integrations.
 */
function extractOAuthCallback(location: Location, redirectUri: URL): OAuthCallback | null {
  if (
    location.origin !== redirectUri.origin ||
    location.pathname !== redirectUri.pathname ||
    (redirectUri.hash !== '' && location.hash !== redirectUri.hash)
  ) {
    return null;
  }

  const locationURL = new URL(location.href);
  for (const [key, value] of redirectUri.searchParams) {
    if (locationURL.searchParams.get(key) !== value) return null;
  }

  const params = locationURL.searchParams;
  const code = params.get('privy_oauth_code') ?? undefined;
  const state = params.get('privy_oauth_state') ?? undefined;
  const provider = params.get('privy_oauth_provider') ?? undefined;
  const error = params.get('privy_oauth_error') ?? undefined;
  const errorDescription = params.get('privy_oauth_error_description') ?? undefined;
  return code || state || provider || error || errorDescription
    ? { code, state, provider, error, errorDescription }
    : null;
}

function clearOAuthCallback(location: Location): void {
  const url = new URL(location.href);
  for (const key of OAUTH_CALLBACK_PARAMS) url.searchParams.delete(key);
  if (url.href === location.href || typeof history === 'undefined') return;
  history.replaceState(history.state, '', url.href);
}

/**
 * Framework-independent browser session lifecycle for Privy's user-owned XRPL
 * embedded wallets.
 *
 * The client is deliberately created only when `connect` or `signHash` is
 * called. This keeps importing the package safe during SSR and leaves adapter
 * availability/configuration checks to the adapter.
 */
export class PrivySession {
  private readonly requestTimeoutMs: number;
  private readonly userActionTimeoutMs: number;
  private readonly teardownTimeoutMs: number;
  private readonly markerKey: string;
  private readonly loginMethods: readonly PrivyLoginMethod[];
  private readonly sessionLostCallbacks = new Set<() => void>();
  private readonly authPromptCallbacks = new Set<(prompt: WalletAuthPrompt | null) => void>();
  readonly mfa: PrivyMfaApi;
  private readonly mfaController: PrivyMfaController;

  private client: PrivyClient | undefined;
  private initializePromise: Promise<void> | undefined;
  private iframe: IframeState | undefined;
  private activeAttempt: ConnectionAttempt | undefined;
  private lifecycleGeneration = 0;
  private currentUserId: string | undefined;
  private currentWallet: PrivyWallet | undefined;
  private verifiedSigner: { wallet: PrivyWallet; expiresAt: number } | undefined;
  private sessionLost = false;
  private sessionCheckTimer: ReturnType<typeof setInterval> | undefined;
  private visibilityListener: (() => void) | undefined;
  private pendingOAuthOperation: Promise<unknown> | undefined;
  private readonly pendingOperations = new Set<Promise<unknown>>();
  private readonly mfaOperations = new Set<AbortController>();
  private disconnectPromise: Promise<void> | undefined;
  private disconnectLogsOut = false;
  private activePromptReject: (() => void) | undefined;
  private signingInvocation: { promise: Promise<unknown>; mfa: PrivyMfaInvocation } | undefined;

  constructor(private readonly options: PrivySessionOptions) {
    this.requestTimeoutMs = Math.max(
      1,
      options.requestTimeoutMs ?? options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    );
    this.userActionTimeoutMs = Math.max(
      1,
      options.userActionTimeoutMs ?? Math.max(options.timeoutMs ?? 0, 60_000)
    );
    this.teardownTimeoutMs = Math.max(
      1,
      options.teardownTimeoutMs ?? options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    );
    this.loginMethods = (options.loginMethods ?? []).slice();
    this.markerKey = `xrpl-connect:privy:pending:${options.appId}:${options.clientId ?? 'default'}`;
    this.mfaController = new PrivyMfaController(
      options.mfa ?? 'prompt',
      (prompt) => this.emitAuthPrompt(prompt),
      () => this.browserWindow()?.location.origin ?? '',
      this.userActionTimeoutMs
    );
    this.mfa = {
      status: (options = {}) =>
        this.runMfaOperation('Privy MFA status', options.signal, (signal) =>
          this.mfaController.status({ signal })
        ),
      linkPasskey: (options = {}) =>
        this.runMfaOperation(
          'Privy passkey linking',
          options.signal,
          (signal) => this.mfaController.linkPasskey({ credentials: options.credentials, signal }),
          true
        ),
      enrollPasskey: (options = {}) =>
        this.runMfaOperation(
          'Privy MFA enrollment',
          options.signal,
          (signal) =>
            this.mfaController.enrollPasskey({ credentialIds: options.credentialIds, signal }),
          true
        ),
    };
  }

  /**
   * Detect a callback that belongs to this configured Privy session.
   *
   * This method only reads the URL and marker; in particular it does not
   * remove expired markers or clean callback parameters.
   */
  hasPendingConnection(): boolean {
    const location = this.browserWindow()?.location;
    const redirectUri = this.redirectURL();
    if (!location || !redirectUri) return false;

    const marker = this.readPendingMarker();
    if (!marker || marker.expiresAt <= Date.now()) return false;
    const callback = extractOAuthCallback(location, redirectUri);
    return (
      callback !== null &&
      (typeof callback.error === 'string' ||
        (typeof callback.code === 'string' &&
          typeof callback.state === 'string' &&
          typeof callback.provider === 'string'))
    );
  }

  /**
   * Read the public dashboard configuration on every call. `app.getConfig()` is
   * intentionally not used here: the SDK caches that value for its own
   * internal consumers, while a picker must reflect a dashboard change made
   * after this client was initialized.
   */
  async getLoginMethods(
    signal: AbortSignal = new AbortController().signal
  ): Promise<readonly WalletLoginMethod[]> {
    const generation = this.lifecycleGeneration;
    await this.waitForDisconnect(signal);
    this.assertGeneration(generation, signal);
    const client = await this.ensureClient(signal, generation);
    const config = await this.fetchDashboardConfig(client, signal, generation);
    this.assertGeneration(generation, signal);
    return this.resolveLoginMethods(config).map(dashboardMethodToPublic);
  }

  async connect(
    loginMethod: string | undefined,
    signal: AbortSignal,
    restore?: { walletId: string; userId: string }
  ): Promise<PrivyWallet> {
    await this.waitForDisconnect(signal);
    if (signal.aborted) throw createWalletError.notConnected();
    if (this.activeAttempt) throw createWalletError.alreadyConnected('Privy');
    if (restore && (!restore.walletId || !restore.userId)) {
      throw new Error('Restoring Privy requires both the wallet and user identity');
    }

    const attempt: ConnectionAttempt = {
      id: createAttemptId(),
    };
    const generation = this.lifecycleGeneration;
    this.activeAttempt = attempt;
    const onAbort = (): void => {
      this.lifecycleGeneration += 1;
      this.clearPendingMarker(attempt.id);
      attempt.redirectReject?.(createWalletError.notConnected());
    };
    signal.addEventListener('abort', onAbort, { once: true });

    try {
      const client = await this.ensureClient(signal, generation);
      const redirectUri = this.redirectURL();
      const callback =
        redirectUri && this.browserWindow()
          ? extractOAuthCallback(this.browserWindow()!.location, redirectUri)
          : null;
      const marker = this.readPendingMarker();
      const validMarker = marker && marker.expiresAt > Date.now() ? marker : null;

      if (!restore && callback && validMarker) {
        if (loginMethod !== undefined && loginMethod !== validMarker.methodId) {
          throw new Error('Privy OAuth callback belongs to a different login method');
        }
        let method = this.resolveExplicitLoginMethod(validMarker.methodId);
        if (!method) {
          const config = await this.fetchDashboardConfig(client, signal, generation);
          method = this.resolveLoginMethod(validMarker.methodId, config);
        }
        if (!method || method.kind !== 'oauth' || !method.oauthProvider) {
          throw new Error('Privy OAuth callback uses an unknown or non-OAuth login method');
        }
        clearOAuthCallback(this.browserWindow()!.location);
        this.clearPendingMarker(validMarker.attemptId);
        if (callback.error || callback.errorDescription || !callback.code || !callback.state) {
          const failure =
            callback.error === 'invalid_origin'
              ? originConfigurationError(this.browserWindow()?.location.origin ?? 'this origin')
              : new Error(
                  callback.errorDescription ??
                    callback.error ??
                    'Privy OAuth login did not complete'
                );
          // Only a denial is the user's choice; any other provider error keeps
          // its own message so the application can act on it.
          throw isOAuthRejection(callback.error ?? failure) ? connectionRejected(failure) : failure;
        }
        if (callback.provider !== method.oauthProvider) {
          throw new Error('Privy OAuth callback provider does not match the login method');
        }
        let authenticated: unknown;
        try {
          authenticated = await this.runTrackedOAuth(
            () =>
              client.auth.oauth.loginWithCode(
                callback.code!,
                callback.state!,
                method.oauthProvider as PrivyOAuthProvider
              ),
            signal,
            generation,
            'Privy OAuth callback'
          );
        } catch (error) {
          if (isOAuthRejection(error)) throw connectionRejected(error);
          throw error;
        }
        const user = userFromResponse(authenticated);
        return await this.establishWallet(user, signal, generation, restore);
      }

      if (callback) {
        // A returning session never switches identity from a callback. Also,
        // a callback without our non-secret marker must never be consumed as a
        // login response. Remove its one-time parameters before continuing.
        clearOAuthCallback(this.browserWindow()!.location);
        if (validMarker) this.clearPendingMarker(validMarker.attemptId);
      }

      if (restore) {
        const user = await this.requireAuthenticatedUser(client, signal, generation);
        this.assertUserIdentity(user, restore.userId);
        return await this.establishWallet(user, signal, generation, restore);
      }

      const existingUser = await this.tryGetAuthenticatedUser(client, signal, generation);
      if (existingUser) {
        if (loginMethod === undefined) {
          return await this.establishWallet(existingUser, signal, generation);
        }
        // Choosing a method is a request to authenticate with it. A session
        // left behind by an incomplete logout may belong to someone else, so
        // it is ended instead of being handed to whoever clicks next.
        await this.runOperation(
          () => client.auth.logout({ userId: existingUser.id }),
          signal,
          generation,
          'Privy previous session logout'
        );
      }

      if (loginMethod === undefined) {
        throw new Error('Privy login method is required when no session is available');
      }
      let dashboardConfig: DashboardConfig | undefined;
      let method = this.resolveExplicitLoginMethod(loginMethod);
      if (!method) {
        dashboardConfig = await this.fetchDashboardConfig(client, signal, generation);
        method = this.resolveLoginMethod(loginMethod, dashboardConfig);
      }
      if (!method) throw new Error(`Privy login method "${loginMethod}" is not configured`);

      let user: PrivyUser;
      const explicit = method.explicit;
      if (method.kind === 'custom-token' && explicit && 'getCustomToken' in explicit) {
        // The application's callback may wait on its own backend or on the
        // user, so only cancellation bounds it, and no teardown waits for it.
        const token = await this.untilAborted(
          () => explicit.getCustomToken(signal),
          signal,
          generation
        );
        if (typeof token !== 'string' || token.trim() === '') {
          throw new Error('Privy custom-token login returned an empty token');
        }
        user = userFromResponse(
          await this.runTrackedOAuth(
            () => client.auth.customProvider.syncWithToken(token),
            signal,
            generation,
            'Privy custom-token login'
          )
        );
      } else if (method.kind === 'oauth' && method.oauthProvider) {
        await this.beginOAuthRedirect(
          client,
          method.oauthProvider as PrivyOAuthProvider,
          method.id,
          attempt,
          signal,
          generation
        );
        this.assertGeneration(generation, signal);
        return await new Promise<PrivyWallet>((_resolve, reject) => {
          attempt.redirectReject = reject;
          if (signal.aborted) reject(createWalletError.notConnected());
        });
      } else {
        if (!dashboardConfig) {
          dashboardConfig = await this.fetchDashboardConfig(client, signal, generation);
        }
        user = await this.authenticateMethod(client, method, dashboardConfig, signal, generation);
      }

      return await this.establishWallet(user, signal, generation);
    } finally {
      signal.removeEventListener('abort', onAbort);
      if (this.activeAttempt === attempt) this.activeAttempt = undefined;
    }
  }

  async signHash(wallet: PrivyWallet, hash: `0x${string}`, signal: AbortSignal): Promise<string> {
    if (signal.aborted) throw createWalletError.notConnected();
    const expectedGeneration = this.lifecycleGeneration;
    const client = await this.ensureClient(signal, expectedGeneration);
    const connected = this.currentWallet;
    if (
      !connected ||
      connected.id !== wallet.id ||
      connected.userId !== wallet.userId ||
      connected.address !== wallet.address
    ) {
      throw createWalletError.notConnected();
    }

    // Signatures come in bursts. One verification covers the burst; the session
    // monitor and Privy's own authorization of each signature cover the rest.
    const verified =
      this.verifiedSigner?.wallet === connected && Date.now() < this.verifiedSigner.expiresAt;
    if (!verified) {
      const user = await this.requireAuthenticatedUser(client, signal, expectedGeneration);
      this.assertUserIdentity(user, wallet.userId);
      const account = this.findOwnedXrplAccount(user, wallet.id);
      if (!account || account.address !== wallet.address) {
        throw new Error('Privy wallet is no longer owned by the authenticated user');
      }
      const current = await this.fetchWallet(client, account.id, signal, expectedGeneration);
      if (
        current.address !== wallet.address ||
        current.publicKey.toLowerCase() !== wallet.publicKey.toLowerCase()
      ) {
        throw new Error('Privy wallet identity changed while signing');
      }
    }
    if (!verified || !this.iframe?.loaded) {
      await this.ensureIframeReady(client, signal, expectedGeneration);
    }
    if (!verified) {
      this.verifiedSigner = {
        wallet: connected,
        expiresAt: Date.now() + SIGNER_VERIFICATION_TTL_MS,
      };
    }

    await this.waitForSigningInvocation(signal, expectedGeneration);
    const userActionScope = {};
    let acceptingSignerRequests = true;
    let mfaInvocation: PrivyMfaInvocation | undefined;
    let mfaReason: 'mfa_required' | 'mfa_cancelled' | 'mfa_timeout' | undefined;
    let result: Awaited<ReturnType<typeof rawSign>>;
    try {
      result = await this.runOperation(
        () =>
          rawSign(
            client,
            async (request) => {
              this.assertGeneration(expectedGeneration, signal);
              if (!acceptingSignerRequests)
                throw operationTimeout('Privy hash signing', 'request_timeout');
              // Only the embedded signer uses Privy's shared MFA deferred. The
              // subsequent wallet API request may outlive its network deadline.
              const invocation = this.mfaController.beginInvocation(userActionScope);
              mfaInvocation = invocation;
              const finish = () => {
                if (this.signingInvocation?.mfa === invocation) this.signingInvocation = undefined;
                return this.mfaController.finishInvocation(invocation);
              };
              try {
                const promise = client.embeddedWallet.signWithUserSigner(request);
                this.signingInvocation = { promise, mfa: invocation };
                const signedRequest = await promise;
                finish();
                return signedRequest;
              } catch (error) {
                mfaReason = finish();
                throw error;
              }
            },
            { wallet_id: wallet.id, params: { hash } }
          ),
        signal,
        expectedGeneration,
        'Privy hash signing',
        this.requestTimeoutMs,
        true,
        'request_timeout',
        userActionScope
      );
    } catch (error) {
      // Whatever failed may be what the verification covers; check again next time.
      this.verifiedSigner = undefined;
      // A still-pending challenge ends with this operation: as a timeout only
      // when the operation timed out, otherwise as a cancellation.
      const reason =
        !signal.aborted && isWalletError(error) && error.code === WalletErrorCode.OPERATION_TIMEOUT
          ? 'mfa_timeout'
          : 'mfa_cancelled';
      if (mfaInvocation) {
        this.mfaController.abandonInvocation(mfaInvocation, reason);
        // The iframe call outlived its operation and may never settle. Later
        // signatures must not wait on it, so it gets a fresh client instead.
        if (this.signingInvocation?.mfa === mfaInvocation) this.retireStalledSigner();
      }
      // A disconnect rejects the pending MFA challenge before this operation
      // sees its own cancellation; the signature failed because the session
      // ended, not because the user cancelled MFA.
      if (expectedGeneration !== this.lifecycleGeneration) throw createWalletError.notConnected();
      // A WalletError (NOT_CONNECTED after a disconnect, a timeout) already
      // states why the signature failed; only a raw SDK failure takes the MFA reason.
      if (!isWalletError(error) && !(error as { reason?: unknown })?.reason && mfaReason) {
        const original = error instanceof Error ? error : new Error(String(error));
        const wrapped = new Error(original.message);
        Object.defineProperty(wrapped, 'cause', { value: original, configurable: true });
        Object.defineProperty(wrapped, 'reason', { value: mfaReason, enumerable: true });
        throw wrapped;
      }
      throw error;
    } finally {
      acceptingSignerRequests = false;
    }
    if (result.data.encoding !== 'hex' || !/^0x[0-9a-f]+$/i.test(result.data.signature)) {
      throw new Error('Privy returned an invalid raw signature');
    }
    return result.data.signature;
  }

  private async waitForSigningInvocation(signal: AbortSignal, generation: number): Promise<void> {
    while (this.signingInvocation) {
      const previous = this.signingInvocation;
      await this.runOperation(
        () => previous.promise.catch(() => undefined),
        signal,
        generation,
        'Privy previous hash signing'
      );
    }
  }

  private retireStalledSigner(): void {
    if (!this.signingInvocation) return;
    // An iframe call can outlive its operation or teardown. Later signatures
    // must own a fresh client, iframe and MFA deferred even if that old call
    // never settles.
    this.mfaController.finishInvocation(this.signingInvocation.mfa);
    this.mfaController.detach();
    this.signingInvocation = undefined;
    this.cleanupIframe();
    this.client = undefined;
    this.initializePromise = undefined;
  }

  /**
   * End the local session. `preserveProviderSession` skips the Privy logout,
   * for a failed restore that never signed anyone in and so must not sign
   * anyone out.
   */
  async disconnect(options?: { preserveProviderSession?: boolean }): Promise<void> {
    const logout = options?.preserveProviderSession !== true;
    if (this.disconnectPromise) {
      // A logout request joining a cleanup that preserves the session upgrades it.
      if (logout) this.disconnectLogsOut = true;
      await this.settleWithin(this.disconnectPromise, this.teardownTimeoutMs);
      return;
    }
    this.lifecycleGeneration += 1;
    this.abortMfaOperations();
    this.mfaController.detach();
    this.activePromptReject?.();
    this.activePromptReject = undefined;
    const attempt = this.activeAttempt;
    this.activeAttempt = undefined;
    if (attempt) {
      attempt.redirectReject?.(createWalletError.notConnected());
      attempt.redirectReject = undefined;
    }
    this.clearPendingMarker(attempt?.id);
    this.stopSessionMonitor();
    this.currentWallet = undefined;
    const userId = this.currentUserId;
    this.currentUserId = undefined;
    this.sessionLost = false;

    this.disconnectLogsOut = logout;
    const cleanup = this.finishDisconnect(userId);
    this.disconnectPromise = cleanup;
    await this.settleWithin(cleanup, this.teardownTimeoutMs);
  }

  onSessionLost(callback: () => void): () => void {
    this.sessionLostCallbacks.add(callback);
    return () => this.sessionLostCallbacks.delete(callback);
  }

  onAuthPrompt(callback: (prompt: WalletAuthPrompt | null) => void): () => void {
    this.authPromptCallbacks.add(callback);
    return () => this.authPromptCallbacks.delete(callback);
  }

  async getAccessToken(signal: AbortSignal = new AbortController().signal): Promise<string | null> {
    const wallet = this.currentWallet;
    if (!wallet || this.sessionLost) return null;
    const generation = this.lifecycleGeneration;
    // A retired stalled signer leaves the session without a client until next use.
    const client = await this.ensureClient(signal, generation);
    const token = await this.runOperation(
      () => client.getAccessToken(),
      signal,
      generation,
      'Privy access token'
    );
    if (wallet !== this.currentWallet || !token || accessTokenUserId(token) !== wallet.userId)
      return null;
    return token;
  }

  private async runMfaOperation<T>(
    label: string,
    callerSignal: AbortSignal | undefined,
    operation: (signal: AbortSignal) => Promise<T>,
    pauseForUserAction = false
  ): Promise<T> {
    const generation = this.lifecycleGeneration;
    const wallet = this.currentWallet;
    const userId = this.currentUserId;
    if (!wallet || !userId || this.sessionLost) throw createWalletError.notConnected();

    const controller = new AbortController();
    const onCallerAbort = (): void => controller.abort();
    callerSignal?.addEventListener('abort', onCallerAbort, { once: true });
    if (callerSignal?.aborted) controller.abort();
    this.mfaOperations.add(controller);
    try {
      this.assertMfaContext(generation, controller.signal, wallet, userId);
      const client = await this.ensureClient(controller.signal, generation);
      this.assertMfaContext(generation, controller.signal, wallet, userId);
      const user = await this.requireAuthenticatedUser(client, controller.signal, generation);
      this.assertMfaContext(generation, controller.signal, wallet, userId);
      this.assertUserIdentity(user, userId);
      const account = this.findOwnedXrplAccount(user, wallet.id);
      if (!account || account.address !== wallet.address) {
        throw new Error('Privy wallet is no longer owned by the authenticated user');
      }

      const result = await this.runOperation(
        () => operation(controller.signal),
        controller.signal,
        generation,
        label,
        this.requestTimeoutMs,
        false,
        'request_timeout',
        // The MFA controller reports this operation's passkey sheet under its signal.
        pauseForUserAction ? controller.signal : undefined
      );
      this.assertMfaContext(generation, controller.signal, wallet, userId);
      return result;
    } finally {
      controller.abort();
      callerSignal?.removeEventListener('abort', onCallerAbort);
      this.mfaOperations.delete(controller);
    }
  }

  private assertMfaContext(
    generation: number,
    signal: AbortSignal,
    wallet: PrivyWallet,
    userId: string
  ): void {
    this.assertGeneration(generation, signal);
    const current = this.currentWallet;
    if (
      this.currentUserId !== userId ||
      !current ||
      current.id !== wallet.id ||
      current.userId !== wallet.userId ||
      current.address !== wallet.address
    ) {
      throw createWalletError.notConnected();
    }
  }

  private abortMfaOperations(): void {
    for (const controller of [...this.mfaOperations]) controller.abort();
  }

  private browserWindow(): Window | undefined {
    return typeof window === 'undefined' ? undefined : window;
  }

  private telegramWebAppData(): Record<string, unknown> | undefined {
    const browser = this.browserWindow();
    const telegram = asRecord((browser as unknown as UnknownRecord | undefined)?.Telegram);
    const webApp = asRecord(telegram?.WebApp);
    const initData = webApp?.initData;
    if (!isNonEmptyString(initData)) return undefined;
    const params = new URLSearchParams(initData);
    const result: Record<string, unknown> = {};
    for (const [key, value] of params) result[key] = key === 'auth_date' ? Number(value) : value;
    return isNonEmptyString(result.hash) &&
      typeof result.auth_date === 'number' &&
      isNonEmptyString(result.user)
      ? result
      : undefined;
  }

  private redirectURL(): URL | null {
    if (!this.options.redirectUri) return null;
    try {
      return new URL(this.options.redirectUri);
    } catch {
      return null;
    }
  }

  /**
   * `dashboard` is the dashboard entry this explicit method replaces, if any.
   * The explicit entry decides how to authenticate; presentation falls back to
   * the dashboard's, then to the provider's name.
   */
  private resolveExplicitLoginMethod(
    id: string,
    dashboard?: ResolvedLoginMethod
  ): ResolvedLoginMethod | undefined {
    if (this.options.allowedLoginMethods && !this.options.allowedLoginMethods.includes(id)) return;
    const method = this.loginMethods.find((candidate) => candidate.id === id);
    if (!method) return undefined;
    const label = isNonEmptyString(method.label) ? method.label.trim() : undefined;
    const icon = dashboard?.icon;
    if ('getCustomToken' in method) {
      return {
        id: method.id,
        label: label ?? dashboard?.label ?? method.id,
        ...(icon ? { icon } : {}),
        kind: 'custom-token',
        explicit: method,
      };
    }
    const providerLabel = DASHBOARD_OAUTH_METHODS.find(
      (oauth) => oauth.provider === method.oauthProvider
    )?.label;
    return {
      id: method.id,
      label: label ?? dashboard?.label ?? providerLabel ?? method.id,
      ...(icon ? { icon } : {}),
      kind: 'oauth',
      oauthProvider: method.oauthProvider,
      explicit: method,
    };
  }

  private resolveLoginMethods(config: DashboardConfig): ResolvedLoginMethod[] {
    const methods = new Map<string, ResolvedLoginMethod>();
    const add = (method: ResolvedLoginMethod): void => {
      if (!methods.has(method.id)) methods.set(method.id, method);
    };

    if (config.email_auth) add({ id: 'email', label: 'Email', kind: 'email' });
    if (config.sms_auth || config.whatsapp_enabled) {
      add({
        id: 'phone',
        label: config.whatsapp_enabled ? 'WhatsApp' : 'Phone',
        icon: config.whatsapp_enabled
          ? resolveLoginIcon({ kind: 'oauth', oauthProvider: 'whatsapp' })
          : undefined,
        kind: 'phone',
      });
    }
    for (const oauth of DASHBOARD_OAUTH_METHODS) {
      if (config[oauth.enabled] === true) {
        add({
          id: oauth.provider,
          label: oauth.label,
          kind: 'oauth',
          oauthProvider: oauth.provider,
        });
      }
    }
    if (config.passkey_auth || config.passkeys_for_signup_enabled) {
      add({ id: 'passkey', label: 'Passkey', kind: 'passkey' });
    }
    if (config.farcaster_auth) add({ id: 'farcaster', label: 'Farcaster', kind: 'farcaster' });
    // A guest wallet is lost for good with its browser-held credential, so the
    // dashboard switch alone does not offer it: the application must opt in.
    if (config.guest_auth && this.options.allowGuestLogin === true) {
      add({ id: 'guest', label: 'Guest', kind: 'guest' });
    }

    // Native Telegram authentication is only exposed when the page is hosted
    // by Telegram and has its signed launch data. The ordinary dashboard OAuth
    // method remains available independently.
    const telegramSeamless =
      config.telegram_auth_config?.seamless_auth_enabled ??
      config.telegram_seamless_auth_enabled ??
      false;
    if (config.telegram_auth && telegramSeamless && this.telegramWebAppData()) {
      add({ id: 'telegram-native', label: 'Telegram', kind: 'telegram-native' });
    }

    for (const provider of config.custom_oauth_providers ?? []) {
      if (!provider.enabled || !isNonEmptyString(provider.provider)) continue;
      if (!provider.provider.startsWith('custom:')) continue;
      methods.set(provider.provider, {
        id: provider.provider,
        label: isNonEmptyString(provider.provider_display_name)
          ? provider.provider_display_name
          : provider.provider,
        icon: isNonEmptyString(provider.provider_icon_url) ? provider.provider_icon_url : undefined,
        kind: 'oauth',
        oauthProvider: provider.provider,
      });
    }

    for (const method of this.loginMethods) {
      const explicit = this.resolveExplicitLoginMethod(method.id, methods.get(method.id));
      if (explicit) methods.set(method.id, explicit);
    }
    const allowed = this.options.allowedLoginMethods;
    // OAuth and Farcaster return through redirectUri, so without one they cannot complete.
    const redirects = this.redirectURL() !== null;
    return [...methods.values()].filter(
      (method) =>
        (!allowed || allowed.includes(method.id)) &&
        (redirects || (method.kind !== 'oauth' && method.kind !== 'farcaster'))
    );
  }

  private resolveLoginMethod(id: string, config: DashboardConfig): ResolvedLoginMethod | undefined {
    return this.resolveLoginMethods(config).find((method) => method.id === id);
  }

  private async fetchDashboardConfig(
    client: PrivyClient,
    signal: AbortSignal,
    generation: number
  ): Promise<DashboardConfig> {
    const response = await this.runOperation(
      () =>
        client.fetchPrivyRoute(AppConfig, {
          params: { app_id: this.options.appId },
          // The public endpoint is browser-cacheable for five minutes and the
          // SDK exposes no RequestInit cache option, so ask for revalidation
          // with the standard request directive.
          headers: { 'Cache-Control': 'no-cache' },
          signal,
        }),
      signal,
      generation,
      'Privy dashboard configuration'
    );
    const config = asRecord(response);
    if (!config) throw new Error('Privy did not return a valid public app configuration');
    return config as DashboardConfig;
  }

  private emitAuthPrompt(prompt: WalletAuthPrompt | null): boolean {
    let delivered = false;
    for (const callback of this.authPromptCallbacks) {
      try {
        callback(prompt);
        delivered = true;
      } catch {
        // UI observers are isolated from the authentication operation.
      }
    }
    return delivered;
  }

  private async waitForPrompt<T>(
    factory: (controls: PromptControls<T>) => WalletAuthPrompt,
    signal: AbortSignal,
    generation: number
  ): Promise<T> {
    this.assertGeneration(generation, signal);
    if (this.authPromptCallbacks.size === 0) {
      // Nothing can show the prompt or answer it, so the login could never settle.
      throw new Error(
        'This Privy login method needs an authentication prompt. Connect through the wallet connector UI or subscribe with onAuthPrompt() first.'
      );
    }
    let settled = false;
    let currentStep: PromptStep | undefined;
    let actionQueue = Promise.resolve();
    let resolveResult!: (value: T) => void;
    let rejectResult!: (error: unknown) => void;
    const result = new Promise<T>((resolve, reject) => {
      resolveResult = resolve;
      rejectResult = reject;
    });
    const staleStep = (): ReturnType<typeof createWalletError.notConnected> =>
      createWalletError.notConnected();
    const isActiveStep = (step: PromptStep): boolean =>
      !settled &&
      step.active &&
      !step.signal.aborted &&
      currentStep === step &&
      !signal.aborted &&
      generation === this.lifecycleGeneration;
    const controls: PromptControls<T> = {
      step: () => {
        if (currentStep) {
          currentStep.active = false;
          currentStep.controller.abort();
        }
        const controller = new AbortController();
        const step: PromptStep = { active: !settled, signal: controller.signal, controller };
        currentStep = step;
        return step;
      },
      show: (prompt, step) => {
        if (!isActiveStep(step)) return;
        this.assertGeneration(generation, signal);
        this.emitAuthPrompt(prompt);
      },
      run: async <R>(step: PromptStep, operation: () => Promise<R>): Promise<R> => {
        if (!isActiveStep(step)) throw staleStep();
        const request = actionQueue.then(async () => {
          if (!isActiveStep(step)) throw staleStep();
          return await operation();
        });
        actionQueue = request.then(
          () => undefined,
          () => undefined
        );
        return await request;
      },
      complete: (value) => {
        if (settled) return;
        settled = true;
        if (currentStep) {
          currentStep.active = false;
          currentStep.controller.abort();
        }
        resolveResult(value);
      },
      fail: (error) => {
        if (settled) return;
        settled = true;
        if (currentStep) {
          currentStep.active = false;
          currentStep.controller.abort();
        }
        rejectResult(error);
      },
      cancel: (step) => {
        if (!isActiveStep(step)) return;
        settled = true;
        step.active = false;
        step.controller.abort();
        rejectResult(connectionRejected(new Error('Privy authentication was cancelled')));
      },
      isActive: (step) =>
        step
          ? isActiveStep(step)
          : !settled && !signal.aborted && generation === this.lifecycleGeneration,
    };
    const rejectForDisconnect = (): void => controls.fail(createWalletError.notConnected());
    this.activePromptReject = rejectForDisconnect;
    const onAbort = (): void => controls.fail(createWalletError.notConnected());
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const prompt = factory(controls);
      if (currentStep && isActiveStep(currentStep)) this.emitAuthPrompt(prompt);
      if (signal.aborted) controls.fail(createWalletError.notConnected());
      return await result;
    } finally {
      signal.removeEventListener('abort', onAbort);
      if (this.activePromptReject === rejectForDisconnect) this.activePromptReject = undefined;
      this.emitAuthPrompt(null);
    }
  }

  private captchaForConfig(config: DashboardConfig): WalletAuthPrompt['captcha'] {
    if (!config.captcha_enabled) return undefined;
    const provider = config.enabled_captcha_provider;
    const siteKey = config.captcha_site_key;
    if ((provider !== 'turnstile' && provider !== 'hcaptcha') || !isNonEmptyString(siteKey)) {
      throw new Error(
        'Privy requires CAPTCHA, but the public dashboard configuration is incomplete'
      );
    }
    return { provider, siteKey };
  }

  private async authenticateMethod(
    client: PrivyClient,
    method: ResolvedLoginMethod,
    config: DashboardConfig,
    configSignal: AbortSignal,
    generation: number
  ): Promise<PrivyUser> {
    switch (method.kind) {
      case 'email':
        return await this.authenticatePasswordless(
          client,
          'email',
          config,
          configSignal,
          generation
        );
      case 'phone':
        return await this.authenticatePasswordless(
          client,
          'phone',
          config,
          configSignal,
          generation
        );
      case 'passkey':
        return await this.authenticatePasskey(client, config, configSignal, generation);
      case 'farcaster':
        return await this.authenticateFarcaster(client, configSignal, generation);
      case 'guest':
        return userFromResponse(
          await this.runOperation(
            () => client.auth.guest.create(),
            configSignal,
            generation,
            'Privy guest login'
          )
        );
      case 'telegram-native': {
        const telegramWebAppData = this.telegramWebAppData();
        if (!telegramWebAppData) {
          throw new Error('Privy native Telegram login requires signed Telegram launch data');
        }
        return userFromResponse(
          await this.runOperation(
            () =>
              client.auth.telegram.authenticate({
                telegramWebAppData: telegramWebAppData as never,
              }),
            configSignal,
            generation,
            'Privy Telegram login'
          )
        );
      }
      case 'oauth':
        throw new Error('Privy OAuth login must be started with its redirect flow');
      case 'custom-token':
        throw new Error('Privy custom-token login must be supplied by the application');
    }
  }

  private async authenticatePasswordless(
    client: PrivyClient,
    kind: 'email' | 'phone',
    config: DashboardConfig,
    signal: AbortSignal,
    generation: number
  ): Promise<PrivyUser> {
    const captcha = this.captchaForConfig(config);
    const isEmail = kind === 'email';
    const icon = resolveLoginIcon({ kind });
    let destination = '';
    let captchaToken = '';
    let codePrompt: WalletAuthPrompt | undefined;
    let resendPrompt: WalletAuthPrompt | undefined;
    let controls!: PromptControls<PrivyUser>;

    const sendCode = async (
      values: Record<string, string>,
      resend: boolean,
      step: PromptStep
    ): Promise<void> => {
      this.assertGeneration(generation, signal);
      if (!controls.isActive(step)) throw createWalletError.notConnected();
      if (!resend) {
        destination = (values[isEmail ? 'email' : 'phone'] ?? '').trim();
        if (isEmail) {
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(destination)) {
            throw new Error('Enter a valid email address');
          }
        } else if (!/^\+?[0-9][0-9 ()-]{5,}$/.test(destination)) {
          throw new Error('Enter a valid phone number');
        }
        captchaToken = (values.captchaToken ?? '').trim();
        if (captcha && !captchaToken)
          throw new Error('Complete the CAPTCHA before requesting a code');
      } else if (captcha) {
        captchaToken = (values.captchaToken ?? '').trim();
        if (!captchaToken) throw new Error('Complete the CAPTCHA before requesting a code');
      }
      const response = await this.runOperation(
        () =>
          isEmail
            ? client.auth.email.sendCode(destination, captchaToken || undefined)
            : client.auth.phone.sendCode(destination, captchaToken || undefined),
        signal,
        generation,
        `Privy ${kind} code delivery`
      );
      if (!response?.success) throw new Error(`Privy did not send the ${kind} code`);
      if (!controls.isActive(step)) throw createWalletError.notConnected();

      const codeStep = controls.step();
      codePrompt = {
        title: 'Enter confirmation code',
        icon,
        description: isEmail
          ? `Check ${destination} for an email with your confirmation code.`
          : `Enter the confirmation code sent to ${destination}${config.whatsapp_enabled ? ' on WhatsApp' : ' by text message'}.`,
        fields: [
          {
            name: 'code',
            label: 'Verification code',
            type: 'text',
            inputMode: 'numeric',
            autocomplete: 'one-time-code',
            codeLength: 6,
          },
        ],
        submitLabel: 'Verify code',
        submit: async (values: Record<string, string>) => {
          await controls.run(codeStep, async () => {
            const code = (values.code ?? '').trim();
            if (!/^\d{6}$/.test(code)) throw new Error('Enter the 6-digit confirmation code');
            const authenticated = await this.runOperation(
              () =>
                isEmail
                  ? client.auth.email.loginWithCode(destination, code)
                  : client.auth.phone.loginWithCode(destination, code),
              signal,
              generation,
              `Privy ${kind} code verification`
            );
            controls.complete(userFromResponse(authenticated));
          });
        },
        secondaryAction: {
          label: 'Resend code',
          description: isEmail ? "Didn't get an email?" : "Didn't get a message?",
          run: async () => {
            await controls.run(codeStep, async () => {
              if (captcha) {
                const resendStep = controls.step();
                resendPrompt = {
                  title: 'Complete CAPTCHA to resend',
                  icon,
                  description: 'Verify that you are human before requesting another code.',
                  captcha,
                  submitLabel: 'Resend code',
                  submit: async (values: Record<string, string>) => {
                    await controls.run(resendStep, () => sendCode(values, true, resendStep));
                  },
                  cancel: () => controls.cancel(resendStep),
                };
                controls.show(resendPrompt, resendStep);
                return;
              }
              await sendCode({}, true, codeStep);
            });
          },
        },
        cancel: () => controls.cancel(codeStep),
      };
      controls.show(codePrompt, codeStep);
    };

    const result = await this.waitForPrompt<PrivyUser>(
      (promptControls) => {
        controls = promptControls;
        const initialStep = controls.step();
        return {
          title: isEmail
            ? 'Sign in with email'
            : `Sign in with ${config.whatsapp_enabled ? 'WhatsApp' : 'phone'}`,
          icon,
          description: isEmail
            ? 'Enter your email address to receive a confirmation code.'
            : `Enter your phone number, including the country code, to receive a confirmation code${config.whatsapp_enabled ? ' on WhatsApp' : ' by text message'}.`,
          fields: [
            {
              name: isEmail ? 'email' : 'phone',
              label: isEmail ? 'Email address' : 'Phone number',
              type: isEmail ? 'email' : 'tel',
              autocomplete: isEmail ? 'email' : 'tel',
              inputMode: isEmail ? 'email' : 'tel',
              placeholder: isEmail ? 'you@example.com' : '+1 555 123 4567',
            },
          ],
          ...(captcha ? { captcha } : {}),
          submitLabel: 'Send code',
          submit: async (values: Record<string, string>) => {
            await controls.run(initialStep, () => sendCode(values, false, initialStep));
          },
          cancel: () => controls.cancel(initialStep),
        };
      },
      signal,
      generation
    );
    return result;
  }

  private async authenticatePasskey(
    client: PrivyClient,
    config: DashboardConfig,
    signal: AbortSignal,
    generation: number
  ): Promise<PrivyUser> {
    if (typeof navigator === 'undefined' || !navigator.credentials) {
      throw new Error('Privy passkey login requires browser credential support');
    }
    return await this.waitForPrompt(
      (controls) => {
        const step = controls.step();
        const submitLogin = async (): Promise<void> => {
          if (!config.passkey_auth) {
            controls.complete(
              await this.signupWithPasskey(client, signal, generation, step.signal)
            );
            return;
          }
          const authentication = await this.runOperation(
            () => client.auth.passkey.generateAuthenticationOptions(),
            signal,
            generation,
            'Privy passkey initialization'
          );
          const authenticationOptions = passkeyAuthenticationOptions(authentication);
          const credential = asPasskeyCredential(
            await this.waitForBrowserCredential(
              (credentialSignal) =>
                navigator.credentials!.get({
                  publicKey: authenticationOptions,
                  signal: credentialSignal,
                }),
              signal,
              generation,
              step.signal
            )
          );
          const authenticated = await this.runOperation(
            () =>
              client.auth.passkey.loginWithPasskey(
                toAuthenticationResponse(credential) as never,
                passkeyChallenge(authentication),
                passkeyRelyingParty(authentication)
              ),
            signal,
            generation,
            'Privy passkey login'
          );
          controls.complete(userFromResponse(authenticated));
        };
        const prompt: WalletAuthPrompt = {
          title: 'Sign in with a passkey',
          description: 'Use the passkey saved on this device or in your password manager.',
          submitLabel: 'Use passkey',
          submit: async () => {
            await controls.run(step, submitLogin);
          },
          ...(config.passkeys_for_signup_enabled
            ? {
                secondaryAction: {
                  label: 'Create a passkey',
                  run: async () => {
                    await controls.run(step, async () => {
                      controls.complete(
                        await this.signupWithPasskey(client, signal, generation, step.signal)
                      );
                    });
                  },
                },
              }
            : {}),
          cancel: () => controls.cancel(step),
        };
        return prompt;
      },
      signal,
      generation
    );
  }

  private async signupWithPasskey(
    client: PrivyClient,
    signal: AbortSignal,
    generation: number,
    promptSignal: AbortSignal
  ): Promise<PrivyUser> {
    const registration = await this.runOperation(
      () => client.auth.passkey.generateSignupOptions(),
      signal,
      generation,
      'Privy passkey signup initialization'
    );
    const registrationOptions = passkeyRegistrationOptions(registration);
    const registrationCredential = asPasskeyCredential(
      await this.waitForBrowserCredential(
        (credentialSignal) =>
          navigator.credentials!.create({
            publicKey: registrationOptions,
            signal: credentialSignal,
          }),
        signal,
        generation,
        promptSignal
      )
    );
    const signedUp = await this.runOperation(
      () =>
        client.auth.passkey.signupWithPasskey(
          toRegistrationResponse(registrationCredential) as never,
          passkeyRelyingParty(registration)
        ),
      signal,
      generation,
      'Privy passkey signup'
    );
    return userFromResponse(signedUp);
  }

  private async waitForBrowserCredential<T>(
    operation: (signal: AbortSignal) => Promise<T>,
    signal: AbortSignal,
    generation: number,
    promptSignal: AbortSignal
  ): Promise<T> {
    this.assertGeneration(generation, signal);
    if (promptSignal.aborted) throw createWalletError.notConnected();
    const controller = new AbortController();
    const abortHandler = (): void => controller.abort();
    signal.addEventListener('abort', abortHandler, { once: true });
    promptSignal.addEventListener('abort', abortHandler, { once: true });
    const aborted = new Promise<never>((_, reject) => {
      const rejectAbort = (): void => reject(createWalletError.notConnected());
      controller.signal.addEventListener('abort', rejectAbort, { once: true });
      if (controller.signal.aborted) rejectAbort();
    });
    try {
      if (promptSignal.aborted || signal.aborted) {
        controller.abort();
        throw createWalletError.notConnected();
      }
      const value = await Promise.race([operation(controller.signal), aborted]);
      this.assertGeneration(generation, signal);
      if (promptSignal.aborted) throw createWalletError.notConnected();
      return value;
    } finally {
      signal.removeEventListener('abort', abortHandler);
      promptSignal.removeEventListener('abort', abortHandler);
    }
  }

  private async authenticateFarcaster(
    client: PrivyClient,
    signal: AbortSignal,
    generation: number
  ): Promise<PrivyUser> {
    const redirectUri = this.redirectURL();
    if (!redirectUri) {
      throw new Error('Privy Farcaster login requires redirectUri');
    }
    const initialized = await this.runOperation(
      () => client.auth.farcaster.initializeAuth({ redirectUrl: redirectUri.toString() }),
      signal,
      generation,
      'Privy Farcaster initialization'
    );
    if (
      !isNonEmptyString(initialized.channel_token) ||
      !isNonEmptyString(initialized.connect_uri)
    ) {
      throw new Error('Privy Farcaster initialization did not return a connection URI');
    }
    return await this.waitForPrompt(
      (controls) => {
        const step = controls.step();
        void this.pollFarcaster(
          client,
          initialized.channel_token,
          controls,
          step,
          signal,
          generation
        );
        return {
          title: 'Sign in with Farcaster',
          description: 'Scan this QR code with Farcaster to approve sign-in.',
          url: initialized.connect_uri,
          qrCode: initialized.connect_uri,
          cancel: () => controls.cancel(step),
        };
      },
      signal,
      generation
    );
  }

  private async pollFarcaster(
    client: PrivyClient,
    channelToken: string,
    controls: PromptControls<PrivyUser>,
    step: PromptStep,
    signal: AbortSignal,
    generation: number
  ): Promise<void> {
    const deadline = Date.now() + FARCASTER_POLL_TIMEOUT_MS;
    let failures = 0;
    try {
      while (controls.isActive(step) && Date.now() < deadline) {
        let status: UnknownRecord | null = null;
        try {
          status = asRecord(
            await controls.run(step, () =>
              this.runOperation(
                () => client.auth.farcaster.getFarcasterStatus({ channel_token: channelToken }),
                signal,
                generation,
                'Privy Farcaster status'
              )
            )
          );
          failures = 0;
        } catch (error) {
          // The user is mid-scan: one dropped poll must not cost them the
          // channel. Only a poll that keeps failing ends the login.
          if (!controls.isActive(step)) return;
          failures += 1;
          if (failures >= FARCASTER_MAX_POLL_FAILURES) throw error;
        }
        if (!controls.isActive(step)) return;
        if (status?.state === 'completed') {
          const { message, signature, fid } = status;
          if (
            typeof message !== 'string' ||
            typeof signature !== 'string' ||
            typeof fid !== 'number'
          ) {
            throw new Error('Privy Farcaster status response is incomplete');
          }
          const authenticated = await controls.run(step, () =>
            this.runOperation(
              () =>
                client.auth.farcaster.authenticate({
                  channel_token: channelToken,
                  message,
                  signature,
                  fid,
                }),
              signal,
              generation,
              'Privy Farcaster authentication'
            )
          );
          if (!controls.isActive(step)) return;
          controls.complete(userFromResponse(authenticated));
          return;
        }
        await this.delayWithAbort(FARCASTER_POLL_INTERVAL_MS, signal, generation);
      }
      if (controls.isActive(step))
        throw operationTimeout('Privy Farcaster authentication', 'request_timeout');
    } catch (error) {
      if (controls.isActive(step)) controls.fail(error);
    }
  }

  private async delayWithAbort(ms: number, signal: AbortSignal, generation: number): Promise<void> {
    this.assertGeneration(generation, signal);
    await new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout>;
      const finish = (): void => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        resolve();
      };
      const abort = (): void => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        reject(createWalletError.notConnected());
      };
      timer = setTimeout(finish, ms);
      signal.addEventListener('abort', abort, { once: true });
      void Promise.resolve().then(() => {
        if (generation !== this.lifecycleGeneration) abort();
      });
      if (signal.aborted) abort();
    });
  }

  private readPendingMarker(): PendingConnectionMarker | null {
    const browser = this.browserWindow();
    if (!browser) return null;
    try {
      const value = browser.sessionStorage.getItem(this.markerKey);
      if (!value) return null;
      const parsed = JSON.parse(value) as UnknownRecord;
      if (
        parsed.version !== PENDING_MARKER_VERSION ||
        parsed.appId !== this.options.appId ||
        parsed.clientId !== (this.options.clientId ?? null) ||
        typeof parsed.methodId !== 'string' ||
        typeof parsed.attemptId !== 'string' ||
        typeof parsed.expiresAt !== 'number'
      ) {
        return null;
      }
      return parsed as unknown as PendingConnectionMarker;
    } catch {
      return null;
    }
  }

  private clearPendingMarker(attemptId?: string): void {
    const browser = this.browserWindow();
    if (!browser) return;
    try {
      const marker = this.readPendingMarker();
      if (attemptId !== undefined && marker && marker.attemptId !== attemptId) return;
      browser.sessionStorage.removeItem(this.markerKey);
    } catch {
      // Storage may be unavailable in a privacy-restricted browser context.
    }
  }

  private writePendingMarker(methodId: string, attemptId: string): void {
    const browser = this.browserWindow();
    if (!browser) throw new Error('Privy OAuth requires a browser window');
    const marker: PendingConnectionMarker = {
      version: PENDING_MARKER_VERSION,
      appId: this.options.appId,
      clientId: this.options.clientId ?? null,
      methodId,
      attemptId,
      expiresAt: Date.now() + Math.max(this.requestTimeoutMs * 4, OAUTH_MARKER_TTL_MS),
    };
    try {
      browser.sessionStorage.setItem(this.markerKey, JSON.stringify(marker));
    } catch (error) {
      throw new Error(`Privy could not persist its OAuth callback marker: ${errorMessage(error)}`);
    }
  }

  private async ensureClient(signal: AbortSignal, generation: number): Promise<PrivyClient> {
    this.assertGeneration(generation, signal);
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      throw createWalletError.notAvailable('Privy');
    }
    if (!this.client) {
      this.client = new Privy({
        storage: new LocalStorage(),
        appId: this.options.appId,
        ...(this.options.clientId ? { clientId: this.options.clientId } : {}),
      });
    }
    const client = this.client;
    if (!this.initializePromise) {
      const initialize = this.trackOperation(
        () => client.initialize(),
        () => this.assertGeneration(generation, signal)
      );
      const initialization: Promise<void> = initialize.catch((error: unknown) => {
        if (this.initializePromise === initialization) this.initializePromise = undefined;
        throw error;
      });
      this.initializePromise = initialization;
    }
    const initialize = this.initializePromise;
    try {
      await this.runOperation(() => initialize, signal, generation, 'Privy SDK initialization');
    } catch (error) {
      // An initialization that never settles must not be awaited by every later call.
      if (
        isWalletError(error) &&
        (error.code === WalletErrorCode.OPERATION_TIMEOUT ||
          (error.code === WalletErrorCode.NOT_CONNECTED &&
            (signal.aborted || generation !== this.lifecycleGeneration))) &&
        this.initializePromise === initialize
      ) {
        this.initializePromise = undefined;
      }
      throw error;
    }
    // A stalled signer retired while this call waited took its client with it;
    // continue with the replacement instead of the retired instance.
    if (this.client !== client) return this.ensureClient(signal, generation);
    this.mfaController.attach(client);
    return client;
  }

  private async tryGetAuthenticatedUser(
    client: PrivyClient,
    signal: AbortSignal,
    generation: number
  ): Promise<PrivyUser | undefined> {
    const token = await this.runOperation(
      () => client.getAccessToken(),
      signal,
      generation,
      'Privy session check'
    );
    if (!token) return undefined;
    try {
      return userFromResponse(
        await this.runOperation(() => client.user.get(), signal, generation, 'Privy user restore')
      );
    } catch (error) {
      if (isAuthenticationLoss(error)) return undefined;
      throw error;
    }
  }

  private async requireAuthenticatedUser(
    client: PrivyClient,
    signal: AbortSignal,
    generation: number
  ): Promise<PrivyUser> {
    try {
      return userFromResponse(
        await this.runOperation(() => client.user.get(), signal, generation, 'Privy user restore')
      );
    } catch (error) {
      if (this.currentWallet && isAuthenticationLoss(error)) {
        await this.notifySessionLost();
        throw createWalletError.notConnected();
      }
      throw error;
    }
  }

  private assertUserIdentity(user: PrivyUser, expectedUserId: string): void {
    if (user.id !== expectedUserId) {
      throw new Error(`Privy authenticated user mismatch: expected "${expectedUserId}"`);
    }
  }

  private findOwnedXrplAccount(
    user: PrivyUser,
    expectedWalletId?: string
  ): EmbeddedXrplAccount | undefined {
    const accounts = user.linked_accounts.filter(isEmbeddedXrplAccount);
    return expectedWalletId
      ? accounts.find((account) => account.id === expectedWalletId)
      : accounts[0];
  }

  private async establishWallet(
    user: PrivyUser,
    signal: AbortSignal,
    generation: number,
    restore?: { walletId: string; userId: string }
  ): Promise<PrivyWallet> {
    if (restore) this.assertUserIdentity(user, restore.userId);
    this.assertGeneration(generation, signal);

    let account = this.findOwnedXrplAccount(user, restore?.walletId);
    await this.ensureIframeReady(this.client!, signal, generation);
    this.assertGeneration(generation, signal);
    if (restore && !account) {
      throw new Error(`Privy wallet "${restore.walletId}" is not owned by the authenticated user`);
    }

    if (!account) {
      if (restore) throw new Error(`Privy wallet "${restore.walletId}" was not found`);
      const created = await this.runOperation(
        () =>
          create(this.client!, {
            request: { chain_type: 'xrpl' },
            headers: {
              'privy-idempotency-key': `xrpl-connect:${this.options.appId}:${user.id}:xrpl`,
            },
          }),
        signal,
        generation,
        'Privy XRPL wallet creation'
      );
      if (typeof created.id !== 'string' || created.id.length === 0) {
        throw new Error('Privy did not return an XRPL wallet id');
      }
      const refreshed = userFromResponse(
        await this.runOperation(
          () => this.client!.user.refreshUser(),
          signal,
          generation,
          'Privy user refresh after wallet creation'
        )
      );
      this.assertUserIdentity(refreshed, user.id);
      account = this.findOwnedXrplAccount(refreshed, created.id);
      if (!account) {
        throw new Error(
          'Privy created an XRPL wallet that is not linked to the authenticated user'
        );
      }
      user = refreshed;
    }

    const wallet = await this.fetchWallet(this.client!, account.id, signal, generation);
    this.assertGeneration(generation, signal);
    if (wallet.address !== account.address) {
      throw new Error('Privy wallet address does not match the authenticated user account');
    }
    const accountPublicKey = normalizePublicKey(account.public_key);
    if (
      accountPublicKey !== null &&
      accountPublicKey.toLowerCase() !== wallet.publicKey.toLowerCase()
    ) {
      throw new Error('Privy wallet public key does not match the authenticated user account');
    }
    const result: PrivyWallet = {
      id: wallet.id,
      address: wallet.address,
      publicKey: wallet.publicKey,
      userId: user.id,
    };
    this.currentUserId = user.id;
    this.currentWallet = result;
    this.sessionLost = false;
    this.startSessionMonitor(result);
    return result;
  }

  private async fetchWallet(
    client: PrivyClient,
    walletId: string,
    signal: AbortSignal,
    generation: number
  ): Promise<{ id: string; address: string; publicKey: string }> {
    const wallet = await this.runOperation(
      () => getWallet(client, { wallet_id: walletId }),
      signal,
      generation,
      'Privy XRPL wallet lookup'
    );
    const response = asRecord(wallet);
    const publicKey = normalizePublicKey(response?.public_key);
    if (
      response === null ||
      response.id !== walletId ||
      response.chain_type !== 'xrpl' ||
      typeof response.address !== 'string' ||
      response.address.length === 0 ||
      publicKey === null
    ) {
      throw new Error('Privy did not return a valid embedded XRPL wallet');
    }
    return { id: walletId, address: response.address, publicKey };
  }

  private async beginOAuthRedirect(
    client: PrivyClient,
    provider: PrivyOAuthProvider,
    methodId: string,
    attempt: ConnectionAttempt,
    signal: AbortSignal,
    generation: number
  ): Promise<void> {
    const browser = this.browserWindow();
    if (!browser) throw createWalletError.notAvailable('Privy');
    const redirectUri = this.redirectURL();
    if (!redirectUri) {
      throw new Error(`Privy login method "${methodId}" requires redirectUri`);
    }

    await this.waitForPreviousOAuthOperation(signal, generation);
    this.assertGeneration(generation, signal);
    this.writePendingMarker(methodId, attempt.id);
    try {
      const response = await this.runTrackedOAuth(
        () => client.auth.oauth.generateURL(provider, redirectUri.toString()),
        signal,
        generation,
        'Privy OAuth initialization'
      );
      const loginUrl = response.url;
      if (typeof loginUrl !== 'string' || !/^https?:\/\//i.test(loginUrl)) {
        throw new Error('Privy OAuth initialization did not return a login URL');
      }
      this.assertGeneration(generation, signal);
      browser.location.assign(loginUrl);
    } catch (error) {
      this.clearPendingMarker(attempt.id);
      if (isOAuthRejection(error)) throw connectionRejected(error);
      throw error;
    }
  }

  private async runTrackedOAuth<T>(
    operation: () => Promise<T>,
    signal: AbortSignal,
    generation: number,
    label: string
  ): Promise<T> {
    await this.waitForPreviousOAuthOperation(signal, generation);
    this.assertGeneration(generation, signal);
    const promise = this.trackOperation(operation, () => this.assertGeneration(generation, signal));
    this.pendingOAuthOperation = promise;
    promise.catch(() => undefined);
    promise
      .finally(() => {
        if (this.pendingOAuthOperation === promise) this.pendingOAuthOperation = undefined;
      })
      .catch(() => undefined);
    return await this.runOperation(() => promise, signal, generation, label);
  }

  private async waitForPreviousOAuthOperation(
    signal: AbortSignal,
    generation: number
  ): Promise<void> {
    const pending = this.pendingOAuthOperation;
    if (!pending) return;
    await this.runOperation(
      () => pending.then(() => undefined),
      signal,
      generation,
      'Privy OAuth cleanup'
    );
  }

  private async ensureIframeReady(
    client: PrivyClient,
    signal: AbortSignal,
    generation: number
  ): Promise<void> {
    const browser = this.browserWindow();
    if (!browser || typeof document === 'undefined') {
      throw createWalletError.notAvailable('Privy');
    }

    if (!this.iframe) {
      this.assertGeneration(generation, signal);
      const iframe = document.createElement('iframe');
      const iframeURL = client.embeddedWallet.getURL();
      this.assertGeneration(generation, signal);
      const parsed = new URL(iframeURL);
      if (!/^https?:$/.test(parsed.protocol))
        throw new Error('Privy embedded wallet URL is invalid');
      iframe.src = parsed.toString();
      iframe.title = 'Privy secure embedded wallet';
      iframe.setAttribute('aria-hidden', 'true');
      iframe.hidden = true;

      const onMessage = (event: MessageEvent): void => {
        if (event.origin !== parsed.origin || event.source !== iframe.contentWindow) return;
        let message: unknown = event.data;
        if (typeof message === 'string') {
          try {
            message = JSON.parse(message) as unknown;
          } catch {
            return;
          }
        }
        const data = asRecord(message);
        if (!data || typeof data.id !== 'string' || typeof data.event !== 'string') return;
        try {
          client.embeddedWallet.onMessage(
            message as Parameters<typeof client.embeddedWallet.onMessage>[0]
          );
        } catch {
          // The SDK owns response correlation and rejects the matching request.
          // Invalid unsolicited messages are ignored by this boundary.
        }
      };
      const parent = document.body ?? document.documentElement;
      if (!parent) {
        throw new Error('Privy requires a document root for its secure iframe');
      }
      let iframeState!: IframeState;
      const resetLoadWaiter = (): void => {
        iframeState.loaded = false;
        iframeState.loadPromise = new Promise<void>((resolve, reject) => {
          iframeState.resolveLoad = resolve;
          iframeState.rejectLoad = reject;
        });
        iframeState.loadPromise.catch(() => undefined);
      };
      const onLoad = (): void => {
        iframeState.loaded = true;
        iframeState.resolveLoad();
      };
      iframeState = {
        element: iframe,
        onMessage,
        onLoad,
        loaded: false,
        loadPromise: Promise.resolve(),
        resolveLoad: () => undefined,
        rejectLoad: () => undefined,
      };
      resetLoadWaiter();
      this.assertGeneration(generation, signal);
      this.iframe = iframeState;
      try {
        browser.addEventListener('message', onMessage);
        iframe.addEventListener('load', onLoad);
        this.assertGeneration(generation, signal);
        parent.appendChild(iframe);
        client.setMessagePoster({
          postMessage: (
            message: unknown,
            targetOrigin: string,
            transfer?: Transferable | Transferable[]
          ) => {
            if (!iframe.contentWindow)
              throw new Error('Privy embedded wallet iframe is unavailable');
            if (targetOrigin !== '*' && targetOrigin !== parsed.origin) {
              throw new Error('Privy embedded wallet message origin is invalid');
            }
            const transferList = transfer
              ? Array.isArray(transfer)
                ? transfer
                : [transfer]
              : undefined;
            iframe.contentWindow.postMessage(message, parsed.origin, transferList);
          },
          reload: () => {
            if (this.iframe !== iframeState) return;
            try {
              resetLoadWaiter();
              iframe.src = parsed.toString();
            } catch (error) {
              this.cleanupIframe();
              throw error;
            }
          },
        });
      } catch (error) {
        this.cleanupIframe();
        throw error;
      }
    }

    const iframe = this.iframe;
    if (!iframe) throw createWalletError.notConnected();
    try {
      if (!iframe.loaded) {
        await this.runOperation(
          () => iframe.loadPromise,
          signal,
          generation,
          'Privy embedded wallet iframe load'
        );
      }
      this.assertGeneration(generation, signal);
      const deadline = Date.now() + this.requestTimeoutMs;
      let ready = false;
      let lastError: unknown;
      while (!ready && Date.now() < deadline) {
        const remaining = deadline - Date.now();
        try {
          ready = await this.runOperation(
            () => client.embeddedWallet.ping(Math.min(500, remaining)),
            signal,
            generation,
            'Privy embedded wallet readiness',
            remaining
          );
          lastError = undefined;
        } catch (error) {
          // A cold iframe fails its first pings in SDK-specific ways, so other
          // errors are retried; cancellation and configuration errors are final.
          if (
            isWalletError(error) &&
            (error.code === WalletErrorCode.NOT_CONNECTED ||
              error.code === WalletErrorCode.CONFIGURATION_REQUIRED)
          ) {
            throw error;
          }
          lastError = error;
          ready = false;
        }
        if (!ready && Date.now() < deadline) {
          await this.delayWithAbort(Math.min(400, deadline - Date.now()), signal, generation);
        }
      }
      if (!ready) {
        // Keep the last ping failure so a persistent cause stays visible.
        throw createWalletError.operationTimeout(
          'Privy embedded wallet readiness',
          lastError instanceof Error ? lastError : undefined,
          'iframe_not_ready'
        );
      }
    } catch (error) {
      if (this.iframe === iframe) this.cleanupIframe();
      throw error;
    }
  }

  private cleanupIframe(): void {
    const browser = this.browserWindow();
    const iframe = this.iframe;
    this.iframe = undefined;
    if (!iframe) return;
    browser?.removeEventListener('message', iframe.onMessage);
    iframe.element.removeEventListener('load', iframe.onLoad);
    iframe.rejectLoad(createWalletError.notConnected());
    iframe.element.remove();
  }

  private startSessionMonitor(wallet: PrivyWallet): void {
    this.stopSessionMonitor();
    const browser = this.browserWindow();
    if (!browser || typeof document === 'undefined') return;
    const check = (): void => {
      if (document.visibilityState === 'hidden') return;
      void this.checkSession(wallet);
    };
    this.visibilityListener = check;
    document.addEventListener('visibilitychange', check);
    this.sessionCheckTimer = setInterval(check, SESSION_CHECK_INTERVAL_MS);
  }

  private stopSessionMonitor(): void {
    if (this.sessionCheckTimer !== undefined) clearInterval(this.sessionCheckTimer);
    this.sessionCheckTimer = undefined;
    if (this.visibilityListener && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.visibilityListener);
    }
    this.visibilityListener = undefined;
  }

  private async checkSession(wallet: PrivyWallet): Promise<void> {
    if (this.currentWallet?.id !== wallet.id || this.sessionLost) return;
    const generation = this.lifecycleGeneration;
    try {
      // A retired stalled signer leaves no client until the next call creates
      // one; monitoring must not lapse in the meantime.
      const client = await this.ensureClient(new AbortController().signal, generation);
      if (generation !== this.lifecycleGeneration || this.currentWallet?.id !== wallet.id) return;
      const token = await this.trackOperation(
        () => client.getAccessToken(),
        () => {
          if (generation !== this.lifecycleGeneration) throw createWalletError.notConnected();
        }
      );
      if (generation !== this.lifecycleGeneration || this.currentWallet?.id !== wallet.id) return;
      if (!token) {
        await this.notifySessionLost();
        return;
      }
      const user = userFromResponse(
        await this.trackOperation(
          () => client.user.refreshUser(),
          () => {
            if (generation !== this.lifecycleGeneration) throw createWalletError.notConnected();
          }
        )
      );
      if (generation !== this.lifecycleGeneration || this.currentWallet?.id !== wallet.id) return;
      if (
        user.id !== wallet.userId ||
        !this.findOwnedXrplAccount(user, wallet.id) ||
        !this.currentWallet ||
        this.currentWallet.address !== wallet.address
      ) {
        await this.notifySessionLost();
      }
    } catch (error) {
      if (
        generation === this.lifecycleGeneration &&
        this.currentWallet?.id === wallet.id &&
        isAuthenticationLoss(error)
      ) {
        await this.notifySessionLost();
      }
      // Network and transient iframe errors do not invalidate a user session.
    }
  }

  private async notifySessionLost(): Promise<void> {
    if (this.sessionLost) return;
    this.sessionLost = true;
    this.lifecycleGeneration += 1;
    this.abortMfaOperations();
    this.mfaController.detach();
    this.retireStalledSigner();
    this.activePromptReject?.();
    this.activePromptReject = undefined;
    this.currentWallet = undefined;
    this.currentUserId = undefined;
    this.stopSessionMonitor();
    this.cleanupIframe();
    for (const callback of this.sessionLostCallbacks) {
      try {
        callback();
      } catch {
        // A consumer callback must not break session-loss monitoring.
      }
    }
  }

  private assertGeneration(generation: number, signal: AbortSignal): void {
    if (signal.aborted || generation !== this.lifecycleGeneration) {
      throw createWalletError.notConnected();
    }
  }

  private async runOperation<T>(
    operation: () => Promise<T>,
    signal: AbortSignal,
    generation: number,
    label: string,
    timeoutMs = this.requestTimeoutMs,
    pauseForMfa = false,
    timeoutReason: WalletErrorReason = 'request_timeout',
    userActionScope?: object
  ): Promise<T> {
    this.assertGeneration(generation, signal);
    let abortHandler: (() => void) | undefined;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribeMfa: (() => void) | undefined;
    let timeoutBudget = timeoutMs;
    let timeoutSettled = false;
    let rejectTimeout!: (error: Error) => void;
    const timeout = new Promise<never>((_, reject) => {
      rejectTimeout = reject;
    });
    const armTimeout = (): void => {
      if (timeoutSettled) return;
      if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
      timeoutTimer = setTimeout(
        () => {
          timeoutSettled = true;
          // Only this operation's own challenge ends with its timeout.
          if (pauseForMfa && userActionScope) this.mfaController.cancelActiveFor(userActionScope);
          rejectTimeout(operationTimeout(label, timeoutReason));
        },
        Math.max(1, timeoutBudget)
      );
    };
    if (userActionScope) {
      unsubscribeMfa = this.mfaController.onUserAction(userActionScope, (active) => {
        if (active) {
          if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
          timeoutTimer = undefined;
        } else {
          // A fresh request budget applies after each user answer.  Time spent
          // waiting for Face ID is governed only by userActionTimeoutMs.
          timeoutBudget = timeoutMs;
          armTimeout();
        }
      });
    }
    armTimeout();
    const request = this.trackOperation(operation, () => this.assertGeneration(generation, signal));
    const aborted = new Promise<never>((_, reject) => {
      abortHandler = () => reject(createWalletError.notConnected());
      signal.addEventListener('abort', abortHandler, { once: true });
      if (signal.aborted) abortHandler();
    });
    try {
      const value = await Promise.race([request, aborted, timeout]);
      this.assertGeneration(generation, signal);
      return value;
    } catch (error) {
      if (originNotAllowed(error)) {
        throw originConfigurationError(
          this.browserWindow()?.location.origin ?? 'this origin',
          error
        );
      }
      throw error;
    } finally {
      if (abortHandler) signal.removeEventListener('abort', abortHandler);
      if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
      unsubscribeMfa?.();
    }
  }

  /** Wait for application work that only cancellation may interrupt. */
  private async untilAborted<T>(
    operation: () => Promise<T>,
    signal: AbortSignal,
    generation: number
  ): Promise<T> {
    this.assertGeneration(generation, signal);
    let abortHandler: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      abortHandler = () => reject(createWalletError.notConnected());
      signal.addEventListener('abort', abortHandler, { once: true });
    });
    try {
      const value = await Promise.race([Promise.resolve().then(operation), aborted]);
      this.assertGeneration(generation, signal);
      return value;
    } finally {
      if (abortHandler) signal.removeEventListener('abort', abortHandler);
    }
  }

  private async settleWithin(promise: Promise<unknown>, timeoutMs: number): Promise<void> {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      promise.then(
        () => {
          clearTimeout(timer);
          resolve();
        },
        () => {
          clearTimeout(timer);
          resolve();
        }
      );
    });
  }

  /**
   * Every wait here is bounded: an SDK call or application callback that never
   * settles must not keep `disconnectPromise` set and block each later
   * connection.
   */
  private async finishDisconnect(userId: string | undefined): Promise<void> {
    try {
      const abandoned = await this.waitForPendingOperations();
      const client = this.client;
      // Read and release in the same tick, so a logout request either upgrades
      // this cleanup before the check or starts a cleanup of its own after it.
      const logout = this.disconnectLogsOut;
      if (!logout || !client) {
        this.disconnectPromise = undefined;
        return;
      }
      // SDK logout reloads the iframe and awaits its MFA-clear acknowledgement.
      // Local session state is already cleared; provider failures must not block teardown.
      const providerLogout = (): Promise<unknown> =>
        client.auth.logout(userId ? { userId } : undefined);
      await this.settleWithin(Promise.resolve().then(providerLogout), this.teardownTimeoutMs);
      if (abandoned.length > 0) {
        // A login that outlived the wait can still complete and sign its user
        // in after the logout above, so log out again once it settles. A newer
        // connection by then only loses a stale user that replaced it.
        void Promise.allSettled(abandoned)
          .then((results) =>
            this.activeAttempt || this.currentWallet
              ? this.endStaleSession(client, results, userId)
              : providerLogout()
          )
          .catch(() => undefined);
      }
    } finally {
      this.disconnectPromise = undefined;
      this.cleanupIframe();
      this.retireStalledSigner();
    }
  }

  /**
   * A newer connection exists, but abandoned work may still have signed in a
   * stale user: the one it authenticated, or the disconnected user through a
   * token refresh. The SDK holds one active session, so that user replaced the
   * newer connection's. Log the stale user out and end the replaced connection
   * rather than let it continue as someone else. A newer connection whose own
   * user is active is left alone.
   */
  private async endStaleSession(
    client: PrivyClient,
    results: readonly PromiseSettledResult<unknown>[],
    disconnectedUserId: string | undefined
  ): Promise<void> {
    const staleUserIds = new Set<string>(disconnectedUserId ? [disconnectedUserId] : []);
    for (const result of results) {
      if (result.status !== 'fulfilled') continue;
      try {
        staleUserIds.add(userFromResponse(result.value).id);
      } catch {
        // Only an authentication result names the user it signed in.
      }
    }
    if (staleUserIds.size === 0) return;
    const token = await client.getAccessToken();
    const activeUserId = token ? accessTokenUserId(token) : undefined;
    if (
      activeUserId === undefined ||
      !staleUserIds.has(activeUserId) ||
      activeUserId === this.currentWallet?.userId
    ) {
      return;
    }
    await client.auth.logout({ userId: activeUserId });
    // A connection still in progress signs its own user in afterwards, or
    // fails at its next SDK request if it had picked up the stale session.
    if (this.currentWallet) await this.notifySessionLost();
  }

  /** Wait for in-flight SDK work, returning whatever is still pending at the deadline. */
  private async waitForPendingOperations(): Promise<Promise<unknown>[]> {
    const deadline = Date.now() + this.teardownTimeoutMs;
    while (this.pendingOperations.size > 0) {
      const pending = [...this.pendingOperations];
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        // Stop tracking them, or the next teardown and login would wait again.
        this.pendingOperations.clear();
        this.pendingOAuthOperation = undefined;
        return pending;
      }
      await this.settleWithin(Promise.allSettled(pending), remaining);
    }
    return [];
  }

  private async waitForDisconnect(signal: AbortSignal): Promise<void> {
    const cleanup = this.disconnectPromise;
    if (!cleanup) return;

    let abortHandler: (() => void) | undefined;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    const aborted = new Promise<never>((_, reject) => {
      abortHandler = () => reject(createWalletError.notConnected());
      signal.addEventListener('abort', abortHandler, { once: true });
      if (signal.aborted) abortHandler();
    });
    const timedOut = new Promise<never>((_, reject) => {
      timeoutTimer = setTimeout(
        () => reject(operationTimeout('Privy disconnect cleanup', 'teardown_timeout')),
        // Cleanup waits for pending work, then for logout, each within `timeoutMs`.
        this.teardownTimeoutMs * 2
      );
    });
    try {
      await Promise.race([cleanup, aborted, timedOut]);
    } finally {
      if (abortHandler) signal.removeEventListener('abort', abortHandler);
      if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
    }
  }

  private trackOperation<T>(operation: () => Promise<T>, beforeStart?: () => void): Promise<T> {
    const request = Promise.resolve().then(() => {
      beforeStart?.();
      return operation();
    });
    this.pendingOperations.add(request);
    request.finally(() => this.pendingOperations.delete(request)).catch(() => undefined);
    request.catch(() => undefined);
    return request;
  }
}
