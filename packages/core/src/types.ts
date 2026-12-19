/**
 * Core types and interfaces for xrpl-connect
 */

import type { SubmittableTransaction as XRPLSubmittableTransaction } from 'xrpl';
import type { WalletError } from './errors';

/** Canonical runtime IDs for the adapters packaged by `xrpl-connect`. */
export const STANDARD_WALLET_IDS = [
  'xaman',
  'crossmark',
  'gemwallet',
  'walletconnect',
  'ledger',
  'xyra',
  'ghostsig',
  'ondex',
  'otsu',
  'metamask-snap',
] as const;

/** Runtime ID of an adapter packaged by `xrpl-connect`. */
export type WalletId = (typeof STANDARD_WALLET_IDS)[number];

/** A packaged wallet ID or an application-defined custom adapter ID. */
export type WalletIdentifier = WalletId | (string & Record<never, never>);

/**
 * Network information
 */
export interface NetworkInfo {
  id: string; // 'mainnet', 'testnet', 'devnet', or custom id
  name: string; // Display name
  wss: string; // WebSocket endpoint
  rpc?: string; // HTTP RPC endpoint (optional)
  walletConnectId?: string; // For WalletConnect (e.g., 'xrpl:0')
}

/**
 * Standard XRPL networks
 */
export type StandardNetworkId = 'mainnet' | 'testnet' | 'devnet';

export const STANDARD_NETWORKS: Record<StandardNetworkId, NetworkInfo> = {
  mainnet: {
    id: 'mainnet',
    name: 'Mainnet',
    wss: 'wss://xrplcluster.com',
    rpc: 'https://xrplcluster.com',
    walletConnectId: 'xrpl:0',
  },
  testnet: {
    id: 'testnet',
    name: 'Testnet',
    wss: 'wss://s.altnet.rippletest.net:51233/',
    rpc: 'https://testnet.xrpl-labs.com',
    walletConnectId: 'xrpl:1',
  },
  devnet: {
    id: 'devnet',
    name: 'Devnet',
    wss: 'wss://s.devnet.rippletest.net:51233/',
    rpc: 'https://s.devnet.rippletest.net:51234/',
    walletConnectId: 'xrpl:2',
  },
};

/**
 * Network configuration type - can be a standard network key or custom NetworkInfo
 */
export type NetworkConfig = StandardNetworkId | NetworkInfo;

export function isStandardNetworkId(networkId: string): networkId is StandardNetworkId {
  return Object.prototype.hasOwnProperty.call(STANDARD_NETWORKS, networkId);
}

/**
 * Account information returned after connection
 */
export interface AccountInfo {
  address: string; // XRPL address (r...)
  publicKey?: string; // Public key (optional)
  network: NetworkInfo; // Adapter's network context; may come from a saved session
}

/**
 * A transaction a wallet can sign and submit: xrpl.js's `SubmittableTransaction`.
 *
 * xrpl.js's broader `Transaction` type also includes the validator pseudo-transactions
 * `EnableAmendment`, `SetFee` and `UNLModify`, which no wallet can sign or submit.
 */
export type SubmittableTransaction = XRPLSubmittableTransaction;

/**
 * @deprecated Use {@link SubmittableTransaction}. Unlike xrpl.js's `Transaction`, this alias
 * excludes pseudo-transactions, so the two are not interchangeable.
 */
export type Transaction = SubmittableTransaction;

/**
 * Result of signing a transaction
 */
export interface SignedTransaction {
  hash: string; // Transaction hash when supplied; may be empty for a signer contribution
  tx_blob?: string; // Signed transaction or multisign-contribution blob
  signature?: string; // Top-level or signer-contribution signature
  signerAddress?: string; // Address of the account that produced the signature
  tx_json?: SubmittableTransaction; // Signed transaction or multisign contribution
  [key: string]: unknown; // Allow additional wallet-specific fields
}

/**
 * Result of signing a message
 */
export interface SignedMessage {
  message: string; // The requested message, exactly as signed
  signature: string; // Signature
  publicKey: string; // Public key used for signing
  signerAddress?: string; // Address of the account that produced the signature
}

/**
 * Transaction signature returned by WalletManager with a known signer.
 *
 * The manager rejects a result whose wallet-reported `signerAddress` differs from
 * the connected account. When the wallet does not report a signer,
 * `signerAddress` is the connected account as asserted by the wallet session when
 * the request started; it is not cryptographically verified against the signature.
 */
export type ManagedSignedTransaction = SignedTransaction & { signerAddress: string };

/**
 * Message signature returned by WalletManager with a known signer.
 *
 * The manager rejects a result whose wallet-reported `signerAddress` differs from
 * the connected account. When the wallet does not report a signer,
 * `signerAddress` is the connected account as asserted by the wallet session when
 * the request started; it is not cryptographically verified against the signature.
 */
export type ManagedSignedMessage = SignedMessage & { signerAddress: string };

/**
 * Result of submitting a transaction to the ledger
 */
export interface SubmittedTransaction {
  hash: string; // Transaction hash
  id?: string; // Request/submission ID (wallet-specific)
  tx_blob?: string; // Signed transaction blob
  signature?: string; // Signature
  tx_json?: SubmittableTransaction; // Complete signed transaction JSON
  [key: string]: unknown; // Allow additional wallet-specific fields
}

/**
 * Options for connecting to a wallet
 */
// oxlint-disable-next-line typescript/no-empty-object-type
export type ConnectOptions<WalletSpecificOptions extends object = {}> = {
  network?: NetworkConfig; // Preferred network
  autoReconnect?: boolean; // Auto-reconnect on page load
  /**
   * Ask the adapter to return the address without prompting for permission when
   * it already has access (mirrors SEP-43 `skipRequestAccess`). Adapters that
   * can't distinguish silent access may ignore this.
   */
  skipRequestAccess?: boolean;
} & WalletSpecificOptions;

/**
 * Adapter-specific connection options keyed by wallet ID. Third-party adapter
 * packages can extend this interface through module augmentation. Augment the
 * public module specifier being consumed: `@xrpl-connect/core` for the standalone
 * package or `xrpl-connect` for the rolled umbrella package. Custom IDs retain
 * an open options object without requiring augmentation.
 */
export interface WalletConnectionOptionsById {
  xaman: {
    apiKey?: string;
    onQRCode?: (uri: string) => void;
    onDeepLink?: (uri: string) => string;
    returnUrl?: {
      app?: string;
      web?: string;
    };
  };
  walletconnect: {
    projectId?: string;
    onQRCode?: (uri: string) => void;
  };
}

type WalletSpecificConnectOptions<Wallet extends WalletIdentifier> =
  Wallet extends keyof WalletConnectionOptionsById
    ? WalletConnectionOptionsById[Wallet] extends object
      ? WalletConnectionOptionsById[Wallet]
      : never
    : Record<string, unknown>;

/** Connection options narrowed to the selected packaged wallet. */
export type ConnectOptionsFor<Wallet extends WalletIdentifier> = ConnectOptions<
  WalletSpecificConnectOptions<Wallet>
>;

/**
 * Adapter-owned, JSON-safe options required to restore a wallet account.
 * Core-owned connection policy must not be overridden by persisted adapter data.
 */
export type ReconnectOptions = Record<string, unknown> & {
  network?: never;
  autoReconnect?: never;
};

/**
 * Events that adapters can emit
 */
export type WalletAdapterEvent =
  | 'connect'
  | 'disconnect'
  | 'accountChanged'
  | 'networkChanged'
  | 'error';

/**
 * Declarative feature support for an adapter. Lets consumers and the manager
 * know ahead of time which optional operations a wallet can actually perform,
 * instead of discovering it only when a call fails at runtime.
 *
 * Every flag is optional; an omitted flag falls back to {@link CAPABILITY_DEFAULTS}
 * (the three signing operations default to `true` for backwards compatibility,
 * so existing adapters keep working without declaring anything).
 */
export interface WalletCapabilities {
  /** Can sign a transaction without submitting it (`sign`). Default: `true`. */
  sign?: boolean;
  /** Can sign and submit a transaction (`signAndSubmit`). Default: `true`. */
  signAndSubmit?: boolean;
  /** Can sign an arbitrary message (`signMessage`). Default: `true`. */
  signMessage?: boolean;
}

/**
 * Default value for each capability when an adapter doesn't declare it.
 */
export const CAPABILITY_DEFAULTS: Readonly<Required<WalletCapabilities>> = Object.freeze({
  sign: true,
  signAndSubmit: true,
  signMessage: true,
});

/**
 * Resolve whether an adapter supports a capability, applying
 * {@link CAPABILITY_DEFAULTS} when the adapter doesn't declare it.
 */
export function adapterSupports(
  adapter: WalletAdapter,
  capability: keyof WalletCapabilities
): boolean {
  return adapter.capabilities?.[capability] ?? CAPABILITY_DEFAULTS[capability];
}

/** A sign-in choice returned by an adapter's authentication provider. */
export interface WalletLoginMethod {
  id: string;
  label: string;
  icon?: string;
  connectOptions?: ConnectOptions<Record<string, unknown>>;
}

export interface WalletAuthField {
  name: string;
  label: string;
  type: 'text' | 'email' | 'tel' | 'password';
  autocomplete?: string;
  inputMode?: 'text' | 'email' | 'tel' | 'numeric';
  placeholder?: string;
  /** Number of digits for a numeric one-time-code field (4–12). */
  codeLength?: number;
}

/** A pending authentication step. Input values stay between the UI and adapter. */
export interface WalletAuthPrompt {
  /** An additional authentication step requested while the wallet is connected. */
  kind?: 'mfa';
  title: string;
  /** Optional provider icon displayed by authentication prompt UIs. */
  icon?: string;
  description?: string;
  fields?: readonly WalletAuthField[];
  url?: string;
  /** Authentication payload to encode as a QR code, such as a sign-in URL. */
  qrCode?: string;
  /** The UI supplies the completed challenge token as `values.captchaToken`. */
  captcha?: { provider: 'turnstile' | 'hcaptcha'; siteKey: string };
  submitLabel?: string;
  submit?: (values: Record<string, string>) => Promise<void>;
  secondaryAction?: {
    label: string;
    description?: string;
    run: () => Promise<void>;
  };
  cancel: () => void;
  /**
   * A transaction waiting for the user's approval before the wallet signs it.
   * `submit` approves it and `cancel` rejects it. A UI shows every detail and
   * never answers on the user's behalf.
   */
  review?: WalletTransactionReview;
}

/** One line of a transaction review, formatted for display. */
export interface WalletTransactionReviewDetail {
  /** The XRPL field name, or `network` for the network the transaction is for. */
  name: string;
  label: string;
  value: string;
}

/** A transaction the wallet signs only once the user approves it. */
export interface WalletTransactionReview {
  /** `signAndSubmit` also submits the signed transaction to the network. */
  action: 'sign' | 'signAndSubmit';
  network: NetworkInfo;
  /** A copy of the exact transaction that is signed once approved. */
  transaction: SubmittableTransaction;
  /** Every transaction field and the network, key fields first. */
  details: readonly WalletTransactionReviewDetail[];
}

/** Core interface that all wallet adapters must implement. */
export interface WalletAdapter {
  // Metadata
  readonly id: WalletIdentifier; // packaged or application-defined adapter ID
  readonly name: string; // 'Xaman Wallet', 'Crossmark', etc.
  readonly icon?: string; // URL or base64 icon
  readonly url?: string; // Wallet website/download URL
  /** Attribution artwork and accessible label for this adapter's login flow. */
  readonly loginBranding?: { readonly label: string; readonly logo: string };

  /**
   * Declared feature support. Optional — omitted flags use
   * {@link CAPABILITY_DEFAULTS}. Declare a capability as `false` for operations
   * the wallet can't perform (e.g. Xaman/WalletConnect message signing).
   */
  readonly capabilities?: WalletCapabilities;

  /**
   * Declare `true` when restoring a session never waits on the user, so a
   * restore that times out says nothing about the session's validity. The
   * manager then keeps the stored session for a later `reconnect()` instead of
   * clearing it. Leave unset when a timeout can also mean an authorization the
   * user never answered.
   */
  readonly keepsSessionOnRestoreTimeout?: boolean;

  // Optional, minimal reconnect-state serialization (never called by adapters
  // that do not opt in).
  serializeReconnectOptions?(options: ConnectOptions): ReconnectOptions | undefined;

  // Availability
  getMissingConfiguration?(options?: ConnectOptions): readonly string[];
  isAvailable(): Promise<boolean>; // Check if wallet is installed/accessible

  /**
   * Discover the sign-in methods currently enabled by the authentication provider.
   * Callers abort `signal` when the result is no longer needed.
   */
  getLoginMethods?(options?: { signal?: AbortSignal }): Promise<readonly WalletLoginMethod[]>;
  /**
   * Subscribe to input or QR challenges during an active connection attempt,
   * and to transaction reviews (`prompt.review`) while connected.
   */
  onAuthPrompt?(callback: (prompt: WalletAuthPrompt | null) => void): () => void;

  // Connection lifecycle
  connect(options?: ConnectOptions): Promise<AccountInfo>;
  disconnect(): Promise<void>;

  // Account information
  getAccount(): Promise<AccountInfo | null>; // Return the adapter's cached account
  getNetwork(): Promise<NetworkInfo>;

  // Signing and submission operations
  sign(transaction: SubmittableTransaction): Promise<SignedTransaction>;
  signAndSubmit(transaction: SubmittableTransaction): Promise<SubmittedTransaction>;
  signMessage(message: string | Uint8Array): Promise<SignedMessage>;

  // Events (optional, for wallets that support event listening)
  on?(event: WalletAdapterEvent, callback: (data: unknown) => void): void;
  off?(event: WalletAdapterEvent, callback: (data: unknown) => void): void;
}

/** Return the configuration fields an adapter still needs before connecting. */
export function getMissingAdapterConfiguration(
  adapter: WalletAdapter,
  options?: ConnectOptions
): readonly string[] {
  return adapter.getMissingConfiguration?.(options) ?? [];
}

/** Whether an adapter has enough configuration to begin a connection. */
export function isAdapterConfigured(adapter: WalletAdapter, options?: ConnectOptions): boolean {
  return getMissingAdapterConfiguration(adapter, options).length === 0;
}

/**
 * Capability: adapter can pre-initialize its connection session before the
 * user picks the wallet, so the QR code / handshake is ready by the time the
 * UI opens its panel. Implemented by WalletConnect.
 */
export interface SupportsPreInitialize {
  preInitialize(network?: NetworkConfig, onQRCode?: (uri: string) => void): Promise<void>;
}

/**
 * Capability: adapter can transform a generic connection URI into a
 * wallet-specific deep link (e.g. mobile app handoff).
 */
export interface SupportsDeepLink {
  getDeepLinkURI(uri: string): string;
}

/**
 * Capability: adapter can query its wallet, provider, device, or authenticated
 * session for account information without opening a new connection flow.
 * This does not guarantee a live network query. Xaman refreshes its OAuth subject
 * and retains session network context, not the mobile app's current selection.
 */
export interface SupportsFetchAccount {
  fetchAccount(): Promise<AccountInfo | null>;
}

/**
 * Capability: adapter can select the small, JSON-safe subset of connection
 * options required to restore the same wallet account after a reload.
 */
export interface SupportsReconnectOptions {
  serializeReconnectOptions(options: ConnectOptions): ReconnectOptions | undefined;
}

/**
 * Capability: a wallet authorization has returned to this page before the manager
 * could persist its session. Detection must be synchronous and side-effect free;
 * connect() must complete the returned authorization without starting a new one.
 */
export interface SupportsPendingConnection {
  hasPendingConnection(): boolean;
}

export function supportsPreInitialize(
  adapter: WalletAdapter
): adapter is WalletAdapter & SupportsPreInitialize {
  return typeof (adapter as Partial<SupportsPreInitialize>).preInitialize === 'function';
}

export function supportsDeepLink(
  adapter: WalletAdapter
): adapter is WalletAdapter & SupportsDeepLink {
  return typeof (adapter as Partial<SupportsDeepLink>).getDeepLinkURI === 'function';
}

export function supportsFetchAccount(
  adapter: WalletAdapter
): adapter is WalletAdapter & SupportsFetchAccount {
  return typeof (adapter as Partial<SupportsFetchAccount>).fetchAccount === 'function';
}

export function supportsReconnectOptions(
  adapter: WalletAdapter
): adapter is WalletAdapter & SupportsReconnectOptions {
  return (
    typeof (adapter as Partial<SupportsReconnectOptions>).serializeReconnectOptions === 'function'
  );
}

export function supportsPendingConnection(
  adapter: WalletAdapter
): adapter is WalletAdapter & SupportsPendingConnection {
  return typeof (adapter as Partial<SupportsPendingConnection>).hasPendingConnection === 'function';
}

/**
 * Events emitted by WalletManager
 */
export interface WalletEventMap {
  connect: [account: AccountInfo];
  disconnecting: [];
  disconnect: [];
  accountChanged: [account: AccountInfo];
  networkChanged: [network: NetworkInfo];
  error: [error: WalletError];
}

export type WalletEvent = keyof WalletEventMap;

/**
 * Wallet manager configuration options
 */
export interface WalletManagerOptions {
  adapters: WalletAdapter[]; // Available wallet adapters
  network?: NetworkConfig; // Default network
  autoConnect?: boolean; // Auto-reconnect on initialization
  storage?: StorageAdapter; // Custom storage (default: localStorage)
  logger?: LoggerOptions | LoggerInstance; // Logging configuration (level options or a custom logger instance)
}

/**
 * Storage adapter interface for persisting connection state
 */
export interface StorageAdapter {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
  clear(): Promise<void>;
}

/**
 * Stored connection state
 */
export interface StoredState {
  walletId: WalletIdentifier;
  account: AccountInfo;
  /** Network the wallet last reported. Informational: restores never request it. */
  network: NetworkInfo;
  timestamp: number;
  /**
   * Network the session was requested on: the manager's `network` option or the
   * `network` passed to `connect()`. Omitted when none was requested. Restores
   * request the manager's configured network first, then this one.
   */
  requestedNetwork?: NetworkConfig;
  /**
   * Adapter-selected, JSON-safe options required to restore the same account.
   * Arbitrary caller-provided connection options are never stored.
   */
  connectOptions?: ReconnectOptions;
  /**
   * Wallet whose login was started while this session could not be restored.
   * If that login returns from a redirect, it replaces this session.
   */
  pendingAuthorization?: WalletIdentifier;
}

/**
 * A login started on a wallet whose authorization can return to a later page
 * load through a redirect (see `SupportsPendingConnection`). Completing that
 * authorization requests the network the login was requested on.
 */
export interface PendingConnection {
  walletId: WalletIdentifier;
  /** Network the login was requested on. Omitted when none was requested. */
  requestedNetwork?: NetworkConfig;
  /** When the login started, in milliseconds since the epoch. */
  timestamp: number;
}

/**
 * Supported log levels.
 * `'silent'` disables all output; `'none'` is a deprecated alias kept for backwards compatibility.
 */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent' | 'none';

/**
 * Logger configuration options
 * Level is optional - defaults to 'debug' when `NODE_ENV` is 'development', 'warn' otherwise
 */
export interface LoggerOptions {
  level?: LogLevel;
  prefix?: string;
}

/**
 * A custom logger object the application can supply to route log output
 * (e.g. into Sentry, Datadog, or any structured logging stack).
 *
 * Method signatures match `console.debug/info/warn/error`.
 */
export interface LoggerInstance {
  /**
   * Minimum level forwarded to this logger. Defaults like `LoggerOptions.level`:
   * 'debug' when `NODE_ENV` is 'development', 'warn' otherwise.
   */
  level?: LogLevel;
  debug(message: string, ...args: unknown[]): void;
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
}

/**
 * Error codes for wallet operations
 */
export enum WalletErrorCode {
  // Connection errors
  WALLET_NOT_FOUND = 'WALLET_NOT_FOUND',
  WALLET_NOT_INSTALLED = 'WALLET_NOT_INSTALLED',
  WALLET_NOT_AVAILABLE = 'WALLET_NOT_AVAILABLE',
  CONNECTION_FAILED = 'CONNECTION_FAILED',
  CONNECTION_REJECTED = 'CONNECTION_REJECTED',
  CONFIGURATION_REQUIRED = 'CONFIGURATION_REQUIRED',

  // Signing errors
  SIGN_FAILED = 'SIGN_FAILED',
  SIGN_REJECTED = 'SIGN_REJECTED',
  OPERATION_TIMEOUT = 'OPERATION_TIMEOUT',
  INVALID_MESSAGE = 'INVALID_MESSAGE',

  // Network errors
  NETWORK_NOT_SUPPORTED = 'NETWORK_NOT_SUPPORTED',
  NETWORK_MISMATCH = 'NETWORK_MISMATCH',

  // State errors
  NOT_CONNECTED = 'NOT_CONNECTED',
  ALREADY_CONNECTED = 'ALREADY_CONNECTED',

  // Method errors
  UNSUPPORTED_METHOD = 'UNSUPPORTED_METHOD',

  // General errors
  UNKNOWN_ERROR = 'UNKNOWN_ERROR',
}

/**
 * High-level categories for wallet errors.
 *
 * Each `WalletErrorCode` belongs to exactly one category, letting consumer apps
 * branch UX on the *kind* of failure without enumerating every code:
 *
 * - `USER_ACTION` — user explicitly rejected or cancelled. Usually no error toast.
 * - `WALLET_UNAVAILABLE` — provider missing, locked, or on the wrong network.
 *   Surface install / unlock / switch-network instructions.
 * - `NETWORK` — RPC or transport failure. Retry-friendly.
 * - `INVALID_INPUT` — programmer error (bad call, missing state). Bubble up.
 * - `INTERNAL` — unexpected failure that should be reported.
 */
export enum WalletErrorCategory {
  USER_ACTION = 'USER_ACTION',
  WALLET_UNAVAILABLE = 'WALLET_UNAVAILABLE',
  NETWORK = 'NETWORK',
  INVALID_INPUT = 'INVALID_INPUT',
  INTERNAL = 'INTERNAL',
}
