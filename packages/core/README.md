# @xrpl-connect/core - Code Documentation

## Overview

`@xrpl-connect/core` is the foundational framework-agnostic SDK for managing wallet connections across multiple XRPL wallet providers. It provides a centralized `WalletManager` class that orchestrates wallet operations, manages connection state, handles signing/submission, and emits events for wallet lifecycle changes.

**Key Responsibility**: Act as the single source of truth for wallet state and provide a unified interface to interact with any connected XRPL wallet.

`@xrpl-connect/core` is a workspace package and is not published to npm. Applications install `xrpl-connect`, which re-exports everything documented here together with the UI and the packaged adapters:

```bash
npm install xrpl-connect xrpl@^5
```

---

## Architecture

### Core Classes

#### `WalletManager` (Main Class)

The `WalletManager` is an event emitter that manages all wallet interactions and maintains connection state.

**Extends**: `EventEmitter<WalletEvent>` (from `eventemitter3`)

**Location**: `src/wallet-manager.ts`

---

### Initialization

```typescript
import { CrossmarkAdapter, LocalStorageAdapter, WalletManager, XamanAdapter } from 'xrpl-connect';

const walletManager = new WalletManager({
  adapters: [new XamanAdapter({ apiKey: 'YOUR_API_KEY' }), new CrossmarkAdapter()],
  network: 'mainnet',
  autoConnect: true,
  storage: new LocalStorageAdapter(),
  logger: { level: 'debug' },
});
```

**Constructor Options**:

```typescript
interface WalletManagerOptions {
  adapters: WalletAdapter[]; // Array of wallet adapters to register
  network?: NetworkConfig; // Default network ('mainnet', 'testnet', 'devnet', or custom NetworkInfo)
  autoConnect?: boolean; // Attempt to reconnect from stored state
  storage?: StorageAdapter; // Custom storage implementation (defaults to LocalStorageAdapter)
  logger?: LoggerOptions | LoggerInstance; // Logging configuration — pass options or a custom logger
}

interface LoggerOptions {
  level?: 'debug' | 'info' | 'warn' | 'error' | 'silent' | 'none'; // 'none' is a deprecated alias for 'silent'
  prefix?: string;
}

interface LoggerInstance {
  level?: 'debug' | 'info' | 'warn' | 'error' | 'silent' | 'none'; // Same default as LoggerOptions.level
  debug(message: string, ...args: unknown[]): void;
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
}
```

---

## Public API

### Connection Methods

#### `connect(walletId: string, options?: ConnectOptions): Promise<AccountInfo>`

Initiates connection to a specific wallet adapter. The availability preflight is bounded by `TIME.AVAILABILITY_TIMEOUT` (one second), so an unresponsive adapter fails with `WALLET_NOT_AVAILABLE` instead of blocking indefinitely.

**Parameters**:

- `walletId` (string): The ID of the wallet to connect (e.g., 'xaman', 'crossmark', 'gemwallet', 'walletconnect')
- `options` (optional): Network and wallet-specific connection options. Set
  `skipRequestAccess: true` to ask a supporting wallet to reuse existing access
  without prompting; adapters that cannot distinguish silent access may ignore
  this hint. Packaged adapter imports augment this type by wallet ID, so Xaman
  accepts `apiKey`, WalletConnect accepts `projectId`, and cross-wallet options
  are rejected by TypeScript.

An explicit per-call network, or the manager's configured default, is a requirement: the
manager rejects an adapter response with a different network identity using
`NETWORK_MISMATCH` before it commits or persists the session. Matching
`walletConnectId` values identify the same CAIP chain when an adapter canonicalizes a custom
network's display ID; conflicting CAIP identifiers are always rejected. If neither network
is supplied, the adapter-reported network is authoritative and is stored without assigning
a default label. See the adapter support matrix for each bundled wallet's omitted-network
behavior.

Xaman and WalletConnect should normally receive their credential in the adapter
constructor. This makes them eligible for `getAvailableWallets()` and wallet
picker discovery. A direct call can defer the credential for one connection:

```typescript
await walletManager.connect('xaman', { apiKey: process.env.XUMM_API_KEY });
await walletManager.connect('walletconnect', { projectId: process.env.WALLETCONNECT_ID });
```

Deferred credentials are not stored. Configure the constructor when using
automatic reconnection; otherwise reconnecting reports `CONFIGURATION_REQUIRED`.

**Returns**: `AccountInfo` containing the connected account details

**Throws**: `WalletError` with specific error codes on failure

**Example**:

```typescript
try {
  const account = await walletManager.connect('xaman');
  console.log('Connected to:', account.address);
} catch (error) {
  console.error('Connection failed:', error.code);
}
```

**Events Triggered**: `connect` event with AccountInfo

---

#### `disconnect(): Promise<void>`

Disconnects from the currently connected wallet and clears stored connection state.
Local manager state is cleared before the wallet provider is asked to tear down its
session. If provider teardown fails, the promise rejects with that error while the
manager remains locally disconnected and safe to reconnect with another adapter.
The synchronous `disconnecting` event is emitted whenever a disconnect is requested,
including while the manager is idle. The `disconnect` event is emitted once the active
session and stored connection state are cleared, so consumers update while provider
logout finishes. The promise still waits for provider teardown, and reconnecting the
same adapter waits for that teardown too.

**Example**:

```typescript
await walletManager.disconnect();
console.log('Disconnected');
```

**Events Triggered**: `disconnecting`, then `disconnect` when an active session is cleared

---

#### `reconnect(): Promise<AccountInfo | null>`

Reconnects to the previously connected wallet using stored state. When there is no
stored session, configured adapters implementing `SupportsPendingConnection` can
complete an authorization returned to the current page, such as Xaman's first
mobile OAuth login. This uses the normal connection validation and persistence
path. It does not start a new authorization on pages without a returned result.
If several adapters report a pending authorization, only the first configured
candidate in registration order is attempted. Expired stored state is cleared
without falling back to pending authorization recovery in that attempt.

**Returns**: `AccountInfo` of the reconnected account, or `null` when no valid
stored session or pending authorization can be restored.

Failed reconnection attempts clear invalid stored state and resolve to `null`.

The network is connection policy, not restored data: a restore requests the
manager's configured `network`, or else the network the session was requested
on (`StoredState.requestedNetwork`), and applies the same `NETWORK_MISMATCH`
check as `connect()`. The wallet's last-reported network and endpoint
(`StoredState.network`) are never requested again. A session connected without
any requested network restores on whatever network the wallet reports, except a
session saved by an earlier release (stored state version 1): it did not record
whether a network was requested, so the migration makes its stored network the
requested one, and it restores only there, as before.

A login on an adapter implementing `SupportsPendingConnection` (Privy OAuth,
Xaman's mobile sign-in) can return through a redirect, so the manager records it
(`PendingConnection`) with the network it was requested on, for up to
`TIME.PENDING_CONNECTION_MAX_AGE` (one hour). Completing the returned
authorization requests the manager's configured `network`, or else that recorded
network, including on a first login with empty storage. Without one (none was
requested, or the record expired) it completes on whatever network the wallet
reports. A committed session or `disconnect()` removes the record.

#### Network policy

A requested network stays the session's network. When the wallet later reports
another network (adapter event or `fetchAccount()`), the manager updates
`account.network`, emits `networkChanged`, and then emits `error` with a
`NETWORK_MISMATCH` `WalletError`. Until the wallet is back on the requested
network, `sign()`, `signAndSubmit()`, and `signMessage()` reject with
`NETWORK_MISMATCH`, and `networkMismatch` returns that error. Without a requested
network, reported networks are adopted.

**Example**:

```typescript
const account = await walletManager.reconnect();
```

**Events Triggered**: `connect` event with AccountInfo

---

### Signing Methods

#### `sign(transaction: SubmittableTransaction): Promise<ManagedSignedTransaction>`

Signs a transaction without submitting it to the network.

**Parameters**:

- `transaction` (`SubmittableTransaction`): An XRPL transaction a wallet can sign

**Returns**: A `SignedTransaction` with a required `signerAddress` identifying
the account that produced the signature. The result may also contain `tx_blob`,
`tx_json`, `signature`, and wallet-specific fields.

`signerAddress` is bound to the account connected when the request started. A
wallet-reported signer that differs from it rejects with `SIGN_FAILED`. When the
wallet does not report a signer, the manager fills in the connected account as
asserted by the wallet session; it is not cryptographically verified against the
signature.

These artifacts are not always ready for direct submission. A multisign-capable
adapter can return one signer contribution whose `tx_json`/`tx_blob` contains a
`Signers` entry. Combine all contributions according to that adapter's contract
before submitting the final transaction.

**Throws**: `WalletError` with `SIGN_FAILED`, `SIGN_REJECTED`,
`NOT_CONNECTED`, or `UNSUPPORTED_METHOD` error codes

**Requires**: Active connection (`walletManager.connected === true`)

**Example**:

```typescript
import type { SubmittableTransaction } from 'xrpl-connect';

if (!walletManager.account) throw new Error('Connect a wallet before signing.');

const txn: SubmittableTransaction = {
  TransactionType: 'Payment',
  Account: walletManager.account.address,
  Destination: 'rN7n7otQDd6FczFgLdkqsL...',
  Amount: '1000000',
  Fee: '12',
  Sequence: 1,
};

const signed = await walletManager.sign(txn);
console.log('Signature:', signed.signature);
console.log('Signed by:', signed.signerAddress);
```

---

#### `signAndSubmit(transaction: SubmittableTransaction): Promise<SubmittedTransaction>`

Signs a transaction and submits it to the network.

**Parameters**:

- `transaction` (`SubmittableTransaction`): An XRPL transaction a wallet can sign

**Returns**: `SubmittedTransaction` (may contain `hash`, `id`, `tx_blob`, `tx_json`, etc.)

**Throws**: `WalletError` with `SIGN_FAILED`, `SIGN_REJECTED`,
`NOT_CONNECTED`, or `UNSUPPORTED_METHOD` error codes

**Requires**: Active connection (`walletManager.connected === true`)

**Example**:

```typescript
import type { SubmittableTransaction } from 'xrpl-connect';

if (!walletManager.account) throw new Error('Connect a wallet before signing.');

const txn: SubmittableTransaction = {
  TransactionType: 'Payment',
  Account: walletManager.account.address,
  Destination: 'rN7n7otQDd6FczFgLdkqsL...',
  Amount: '1000000',
  Fee: '12',
  Sequence: 1,
};

const submitted = await walletManager.signAndSubmit(txn);
console.log('Transaction hash:', submitted.hash);
```

**Event Triggered**: None (wallet adapter may emit internal events)

---

#### `signMessage(message: string | Uint8Array): Promise<ManagedSignedMessage>`

Signs an arbitrary message (not a transaction).

**Parameters**:

- `message` (string | Uint8Array): The message to sign. Bytes must be valid
  UTF-8; they are never decoded lossily.

**Returns**: A `SignedMessage` containing the signature, the requested message,
public key, and required `signerAddress` (bound to the connected account as for
`sign()`)

**Throws**: `WalletError` with `SIGN_FAILED`, `SIGN_REJECTED`,
`NOT_CONNECTED`, `UNSUPPORTED_METHOD`, or `INVALID_MESSAGE` (invalid UTF-8
bytes) error codes

**Example**:

```typescript
const message = 'Sign this message to authenticate';
const signed = await walletManager.signMessage(message);
console.log('Signature:', signed.signature);
console.log('Public Key:', signed.publicKey);
console.log('Signed by:', signed.signerAddress);
```

---

### Query Methods

#### `supports(capability: keyof WalletCapabilities, adapter?: WalletAdapter | null): boolean`

Reports whether the connected wallet supports `sign`, `signAndSubmit`, or
`signMessage`. Pass an adapter to inspect it before connecting. With neither a
connected wallet nor an explicit adapter, the method returns `false`.

Capabilities omitted by an adapter use `CAPABILITY_DEFAULTS`, where all three
signing operations default to `true` for backward compatibility. If an adapter
explicitly declares an operation unsupported, the corresponding manager method
throws `WalletErrorCode.UNSUPPORTED_METHOD` before invoking the adapter.

```typescript
if (walletManager.supports('signMessage')) {
  const signed = await walletManager.signMessage('Authenticate me');
}
```

---

#### `fetchAccount(): Promise<AccountInfo | null>`

Queries account information through the connected adapter, updates the
manager cache and persisted session, and emits `accountChanged` and/or
`networkChanged` when those values differ. This is distinct from the `account`
getter, which only returns cached state.

Account refresh is currently implemented by the Crossmark, GemWallet, Ledger,
Otsu, and Xaman adapters. Freshness is adapter-specific: Xaman checks its OAuth
session subject and retains the session network, not the mobile app's current
account or network selection. A successful refresh is not proof of the wallet's
current network. GHOSTSIG, MetaMask Snap, Privy, WalletConnect, Xyra, and
custom adapters without `SupportsFetchAccount` reject with
`WalletErrorCode.UNSUPPORTED_METHOD`; an
unsupported adapter is never queried through its cached `getAccount()` method.
Calling `fetchAccount()` without an active connection rejects with
`WalletErrorCode.NOT_CONNECTED`. If the wallet reports no active account, the
manager clears the session, emits `disconnect`, and returns `null`.

```typescript
const account = await walletManager.fetchAccount();
if (account) {
  console.log('Authorized account:', account.address);
}
```

Use the type guard when UI needs to decide whether to offer an explicit refresh
action:

```typescript
const wallet = walletManager.wallet;
const canRefresh = wallet !== null && supportsFetchAccount(wallet);
```

---

#### `getAvailableWallets(): Promise<WalletAdapter[]>`

Checks registered wallets in parallel and returns those that report available within one second.

**Returns**: Array of `WalletAdapter` objects whose `isAvailable()` method resolves to `true` before `TIME.AVAILABILITY_TIMEOUT`

**Example**:

```typescript
const available = await walletManager.getAvailableWallets();
available.forEach((wallet) => {
  console.log(`${wallet.name} (${wallet.id})`);
});
```

---

### State Properties

These are read-only properties representing the current connection state.

#### `connected: boolean`

Indicates if a wallet is currently connected.

```typescript
if (walletManager.connected) {
  console.log('Address:', walletManager.account.address);
} else {
  console.log('No wallet connected');
}
```

---

#### `account: AccountInfo | null`

The current connected account, or `null` if disconnected.

**Type**:

```typescript
interface AccountInfo {
  address: string; // XRPL address (format: rXXXXXXXXXXXXXXXXXXXXXXX)
  publicKey?: string; // Optional: account public key
  network: NetworkInfo; // Connected network details
}
```

**Example**:

```typescript
if (walletManager.account) {
  console.log('Connected to:', walletManager.account.address);
  console.log('Network:', walletManager.account.network.name);
}
```

---

#### `wallet: WalletAdapter | null`

The currently active wallet adapter, or `null` if disconnected.

```typescript
if (walletManager.wallet) {
  console.log('Using:', walletManager.wallet.name);
}
```

---

#### `connectingWallet: WalletAdapter | null`

The adapter currently attempting to connect, or `null` when no connection attempt owns the
manager. This is distinct from `wallet`, which only exposes a committed session.

---

#### `defaultNetwork: NetworkConfig | undefined`

The `network` passed to the `WalletManager` constructor, or `undefined` when none was
configured.

---

#### `networkMismatch: WalletError | null`

The `NETWORK_MISMATCH` error that `sign()`, `signAndSubmit()`, and `signMessage()`
currently reject with, because the connected wallet reports a network other than
the one the session was requested on. `null` once the wallet is back on that
network, and when no wallet is connected. See [Network policy](#network-policy).

```typescript
walletManager.on('networkChanged', () => {
  if (!walletManager.networkMismatch) hideSwitchNetworkPrompt();
});
```

---

#### `wallets: WalletAdapter[]`

All registered adapters (both available and unavailable).

```typescript
for (const adapter of walletManager.wallets) {
  console.log(`${adapter.name} - Available: ${await adapter.isAvailable()}`);
}
```

---

## Events

`WalletManager` extends `EventEmitter` and emits the following events:

### `connect` Event

Emitted when a wallet successfully connects.

```typescript
walletManager.on('connect', (account: AccountInfo) => {
  console.log('Connected to:', account.address);
  console.log('Network:', account.network.name);
});
```

**Event Data**: `AccountInfo`

---

### `disconnect` Event

Emitted when a wallet disconnects.

```typescript
walletManager.on('disconnect', () => {
  console.log('Wallet disconnected');
});
```

**Event Data**: None

### `disconnecting` Event

Emitted synchronously whenever `disconnect()` is requested, before connection cancellation,
local cleanup, or provider teardown. Unlike `disconnect`, it is also emitted when no session is
currently committed, allowing consumers to invalidate pending restoration work.

```typescript
walletManager.on('disconnecting', () => {
  cancelPendingSessionRestoration();
});
```

**Event Data**: None

---

### `accountChanged` Event

Emitted when the user switches accounts in the wallet (if supported).

```typescript
walletManager.on('accountChanged', (account: AccountInfo) => {
  console.log('Account changed to:', account.address);
});
```

**Event Data**: `AccountInfo`

---

### `networkChanged` Event

Emitted when the connected network changes.

```typescript
walletManager.on('networkChanged', (network: NetworkInfo) => {
  console.log('Network changed to:', network.name);
});
```

**Event Data**: `NetworkInfo`

---

### `error` Event

Emitted with a `NETWORK_MISMATCH` `WalletError` after a `networkChanged` (or a
network carried by `accountChanged`) leaves the network the session was
requested on. It fires once per change of the reported network, even when the
wallet reports one switch through both events. Signing stays blocked until the
wallet returns to it; see [Network policy](#network-policy).

```typescript
walletManager.on('error', (error: WalletError) => {
  if (error.code === WalletErrorCode.NETWORK_MISMATCH) promptNetworkSwitch();
});
```

**Event Data**: `WalletError`

---

Connection, signing, refresh, and disconnection errors reject their operation
promises with `WalletError` where applicable. The `error` event is reserved for
the network policy above.

---

## Type Definitions

### Wallet Capabilities

Adapters can declare unsupported signing operations without making those
methods optional on the base `WalletAdapter` contract:

```typescript
interface WalletCapabilities {
  sign?: boolean;
  signAndSubmit?: boolean;
  signMessage?: boolean;
}

const CAPABILITY_DEFAULTS = {
  sign: true,
  signAndSubmit: true,
  signMessage: true,
};

function adapterSupports(adapter: WalletAdapter, capability: keyof WalletCapabilities): boolean;
```

An omitted `capabilities` object or omitted flag resolves through
`CAPABILITY_DEFAULTS`. Declare a flag as `false` only when the operation cannot
succeed. Crossmark, GHOSTSIG, Ledger, Ondex, Privy, WalletConnect, and Xaman declare
`signMessage: false`.

`adapterSupports()` applies the same defaulting independently of connection
state. `WalletManager.supports()` uses it for the connected or explicitly
provided adapter and returns `false` when neither exists.

### Live Account Refresh

Live refresh is an optional adapter contract so cached account getters are not
mistaken for wallet queries:

```typescript
interface SupportsFetchAccount {
  fetchAccount(): Promise<AccountInfo | null>;
}

function supportsFetchAccount(
  adapter: WalletAdapter
): adapter is WalletAdapter & SupportsFetchAccount;
```

Crossmark, GemWallet, Ledger, Otsu, and Xaman implement this interface.
GHOSTSIG, MetaMask Snap, Privy, WalletConnect, and Xyra do not currently expose
a live account query.

### Login Methods and Authentication Prompts

Adapters that sign users in through an authentication provider (the Privy
adapter) implement two optional `WalletAdapter` methods that the wallet
connector UI consumes:

```typescript
interface WalletAdapter {
  // ...
  getLoginMethods?(options?: { signal?: AbortSignal }): Promise<readonly WalletLoginMethod[]>;
  onAuthPrompt?(callback: (prompt: WalletAuthPrompt | null) => void): () => void;
}

interface WalletLoginMethod {
  id: string;
  label: string;
  icon?: string;
  connectOptions?: ConnectOptions<Record<string, unknown>>; // Passed to connect() for this method
}

interface WalletAuthPrompt {
  title: string;
  icon?: string;
  description?: string;
  fields?: readonly WalletAuthField[]; // Inputs such as an email or a one-time code
  url?: string;
  qrCode?: string; // Payload to render as a QR code
  captcha?: { provider: 'turnstile' | 'hcaptcha'; siteKey: string }; // Token goes in values.captchaToken
  submitLabel?: string;
  submit?: (values: Record<string, string>) => Promise<void>;
  secondaryAction?: { label: string; description?: string; run: () => Promise<void> };
  cancel: () => void;
  review?: WalletTransactionReview; // Set while a transaction waits for approval
}

interface WalletTransactionReview {
  action: 'sign' | 'signAndSubmit';
  network: NetworkInfo;
  transaction: SubmittableTransaction; // Copy of the exact transaction signed once approved
  details: readonly WalletTransactionReviewDetail[]; // { name, label, value }, key fields first
}
```

`getLoginMethods()` returns the sign-in methods the provider currently enables.
`onAuthPrompt()` reports input, QR, or CAPTCHA steps during a connection attempt
and, while connected, transaction reviews (`prompt.review`): `submit` approves
the transaction and `cancel` rejects it. The callback receives `null` when the
prompt closes; the returned function unsubscribes.

### ConnectOptions

```typescript
type ConnectOptions<WalletSpecificOptions extends Record<string, unknown> = {}> = {
  network?: NetworkConfig;
  autoReconnect?: boolean;
  skipRequestAccess?: boolean;
} & WalletSpecificOptions;
```

`skipRequestAccess` is a best-effort hint to reuse access already granted to the
wallet without showing another permission prompt. Adapters may ignore it when
their provider API does not expose a silent-access mode.

### NetworkInfo

```typescript
interface NetworkInfo {
  id: string; // Unique network identifier ('mainnet', 'testnet', 'devnet', custom ID)
  name: string; // Display name (e.g., 'Mainnet')
  wss: string; // WebSocket endpoint URL
  rpc?: string; // Optional HTTP RPC endpoint
  walletConnectId?: string; // Optional WalletConnect network ID (e.g., 'xrpl:0')
}
```

---

### Transaction Types

#### SignedTransaction

Result from `sign(transaction)`:

```typescript
interface SignedTransaction {
  hash: string; // Transaction hash
  tx_blob?: string; // Signed transaction or multisign-contribution blob
  signature?: string; // Top-level or signer-contribution signature
  signerAddress?: string; // Optional on direct adapter results
  tx_json?: SubmittableTransaction; // Signed transaction or multisign contribution
  [key: string]: unknown; // Additional wallet-specific fields
}
```

The base adapter result keeps `signerAddress` optional for compatibility with
custom adapters. `WalletManager.sign()` strengthens it to a required `string`,
using the account that started the signing request when the adapter omits it.
For multisign results, the serialized artifacts describe a signer contribution
until the caller combines all required signatures; `hash` may be empty or
non-final at that stage.

```typescript
type ManagedSignedTransaction = SignedTransaction & { signerAddress: string };
```

---

#### SubmittedTransaction

Result from `signAndSubmit(transaction)`:

```typescript
interface SubmittedTransaction {
  hash: string; // Transaction hash
  id?: string; // Optional transaction ID
  tx_blob?: string; // Signed transaction blob
  signature?: string; // Transaction signature
  tx_json?: SubmittableTransaction; // Complete signed transaction JSON
  [key: string]: unknown; // Additional submission response data
}
```

---

#### SignedMessage

Result from `signMessage()`:

```typescript
interface SignedMessage {
  message: string; // Original message
  signature: string; // Signature hex string
  publicKey: string; // Public key of signing account
  signerAddress?: string; // Optional on direct adapter results
}
```

`WalletManager.signMessage()` likewise returns `signerAddress` as required and
preserves a value explicitly supplied by the adapter.

```typescript
type ManagedSignedMessage = SignedMessage & { signerAddress: string };
```

---

### Error Handling

#### WalletError

All errors thrown by WalletManager are instances of `WalletError`.

```typescript
class WalletError extends Error {
  constructor(code: WalletErrorCode, message: string, originalError?: Error);
  readonly code: WalletErrorCode; // Specific error code
  readonly category: WalletErrorCategory; // High-level category derived from the code
  readonly originalError?: Error; // Original error from adapter/wallet
}

enum WalletErrorCode {
  WALLET_NOT_FOUND = 'WALLET_NOT_FOUND',
  WALLET_NOT_INSTALLED = 'WALLET_NOT_INSTALLED',
  WALLET_NOT_AVAILABLE = 'WALLET_NOT_AVAILABLE',
  CONNECTION_FAILED = 'CONNECTION_FAILED',
  CONNECTION_REJECTED = 'CONNECTION_REJECTED',
  CONFIGURATION_REQUIRED = 'CONFIGURATION_REQUIRED',
  SIGN_FAILED = 'SIGN_FAILED',
  SIGN_REJECTED = 'SIGN_REJECTED',
  OPERATION_TIMEOUT = 'OPERATION_TIMEOUT',
  INVALID_MESSAGE = 'INVALID_MESSAGE',
  NETWORK_NOT_SUPPORTED = 'NETWORK_NOT_SUPPORTED',
  NETWORK_MISMATCH = 'NETWORK_MISMATCH',
  NOT_CONNECTED = 'NOT_CONNECTED',
  ALREADY_CONNECTED = 'ALREADY_CONNECTED',
  UNSUPPORTED_METHOD = 'UNSUPPORTED_METHOD',
  UNKNOWN_ERROR = 'UNKNOWN_ERROR',
}

enum WalletErrorCategory {
  USER_ACTION = 'USER_ACTION', // CONNECTION_REJECTED, SIGN_REJECTED
  WALLET_UNAVAILABLE = 'WALLET_UNAVAILABLE', // WALLET_NOT_*, NETWORK_NOT_SUPPORTED, NETWORK_MISMATCH
  NETWORK = 'NETWORK', // CONNECTION_FAILED, OPERATION_TIMEOUT
  INVALID_INPUT = 'INVALID_INPUT', // CONFIGURATION_REQUIRED, NOT_CONNECTED, ALREADY_CONNECTED, UNSUPPORTED_METHOD, INVALID_MESSAGE
  INTERNAL = 'INTERNAL', // SIGN_FAILED, UNKNOWN_ERROR
}
```

Branch on `category` for user-facing decisions and on `code` when finer
granularity is needed.

**Example Error Handling**:

```typescript
import { WalletError, WalletErrorCode } from 'xrpl-connect';

try {
  await walletManager.connect('xaman', { apiKey: 'key' });
} catch (error) {
  if (error instanceof WalletError) {
    switch (error.code) {
      case WalletErrorCode.WALLET_NOT_FOUND:
        console.error('Wallet adapter not registered');
        break;
      case WalletErrorCode.CONNECTION_REJECTED:
        console.error('User rejected connection');
        break;
      case WalletErrorCode.NETWORK_NOT_SUPPORTED:
        console.error('Wallet does not support this network');
        break;
      default:
        console.error('Unknown error:', error.message);
    }
  }
}
```

---

## Adapter Helpers

These exports serve adapter implementations that treat wallet responses as
untrusted input.

### `decodeMessage(message: string | Uint8Array): string`

Returns the exact text a wallet must sign for a `signMessage()` request. Strings
are returned unchanged; bytes must be valid UTF-8 and are decoded without lossy
replacement or byte-order-mark stripping. Invalid bytes throw a `WalletError`
with `INVALID_MESSAGE`.

### Signed Transaction Verification

```typescript
function canonicalizeTransaction(transaction: SubmittableTransaction): SubmittableTransaction;

function assertSignedTransaction(
  transaction: SubmittableTransaction, // Decoded from blob
  blob: string,
  expected: SignedTransactionExpectation // { walletName, account, networkId, multisign? }
): void;

function assertRequestedTransaction(
  request: SubmittableTransaction,
  actual: Record<string, unknown> | undefined,
  policy: RequestedTransactionPolicy // { walletName, maxLastLedgerSequenceExtension? }
): void;
```

- `canonicalizeTransaction()` returns the binary-codec form of a transaction
  (a Payment's `DeliverMax` becomes `Amount`, `Flags` objects become a number,
  X-addresses become classic addresses with tags). It throws when the
  transaction cannot be serialized.
- `assertSignedTransaction()` throws unless the signed transaction is valid for
  `networkId`, is signed by the connected `account` (or, with `multisign`,
  includes it in `Signers`), and carries valid signatures.
- `assertRequestedTransaction()` throws unless the signed transaction preserves
  every requested field, compared in canonical form. The wallet may add omitted
  fields such as `Fee` or `Sequence`; `LastLedgerSequence` may grow by at most
  `maxLastLedgerSequenceExtension` (default `0`, always exact for multisigning
  and Batch requests).

These helpers throw plain `Error`s, so the calling adapter decides which
`WalletError` to report.

---

## Storage & Persistence

The core package includes a storage abstraction for persisting connection state (used when `autoConnect` is enabled).

### StorageAdapter Interface

```typescript
interface StorageAdapter {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
  clear(): Promise<void>;
}
```

### Built-in Implementations

#### LocalStorageAdapter (Default)

Uses browser `localStorage` for persistence. Available across page reloads.

```typescript
const manager = new WalletManager({
  adapters: [...],
  storage: new LocalStorageAdapter()  // This is the default
});
```

#### MemoryStorageAdapter

Keeps state in memory only. Lost on page reload.

```typescript
const manager = new WalletManager({
  adapters: [...],
  storage: new MemoryStorageAdapter()  // For SSR or testing
});
```

#### Custom Storage

Implement `StorageAdapter` to use custom storage (e.g., IndexedDB, sessionStorage):

```typescript
class CustomStorageAdapter implements StorageAdapter {
  async get(key: string): Promise<string | null> {
    // Implement custom retrieval
    return localStorage.getItem(`custom_${key}`);
  }

  async set(key: string, value: string): Promise<void> {
    // Implement custom storage
    localStorage.setItem(`custom_${key}`, value);
  }

  async remove(key: string): Promise<void> {
    localStorage.removeItem(`custom_${key}`);
  }

  async clear(): Promise<void> {
    // Clear all stored items
  }
}

const manager = new WalletManager({
  adapters: [...],
  storage: new CustomStorageAdapter()
});
```

---

## Logging

The core includes a configurable logger for debugging. The configuration passed to
`WalletManager` is applied globally, so adapter-level loggers honour the same
level or routing decisions.

### Logger Configuration

Set a log level via `LoggerOptions`:

```typescript
const manager = new WalletManager({
  adapters: [...],
  logger: {
    level: 'debug', // 'debug' | 'info' | 'warn' | 'error' | 'silent'
  },
});
```

Silence all output (e.g. in production):

```typescript
const manager = new WalletManager({
  adapters: [...],
  logger: { level: 'silent' },
});
```

**Defaults**: when no level is provided, `'debug'` is used only when
`process.env.NODE_ENV === 'development'` and `'warn'` everywhere else. The page
hostname is never used to guess the environment, so browser bundles that do not
define `NODE_ENV` (including apps served from `localhost` by Capacitor, Ionic, or
Electron) log warnings and errors only. Set `level: 'debug'` explicitly to see
verbose output while developing.

Logs never contain transactions, signed blobs, or signatures: signing operations
log only the transaction type and hash, and a failed one logs only the error's
code and message, never the error object (a wrapped ledger error can carry the
raw server response).

**Log Levels**:

- `debug`: Verbose output, including adapter calls
- `info`: General information messages
- `warn`: Warning messages
- `error`: Error messages only
- `silent`: No logging (`'none'` is a deprecated alias)

### Routing logs to a custom logger

Pass any object that implements `LoggerInstance` (matching the `console.*`
shape) to route log output — including that of individual adapters — into your
own logging pipeline (Sentry, Datadog, pino, etc.). Like the built-in logger, it
receives only warnings and errors outside `NODE_ENV === 'development'` unless it
sets `level` (see below):

```typescript
import type { LoggerInstance } from 'xrpl-connect';

const appLogger: LoggerInstance = {
  debug: (msg, ...args) => myLogger.trace({ msg, args }),
  info: (msg, ...args) => myLogger.info({ msg, args }),
  warn: (msg, ...args) => myLogger.warn({ msg, args }),
  error: (msg, ...args) => myLogger.error({ msg, args }),
};

const manager = new WalletManager({
  adapters: [...],
  logger: appLogger,
});
```

The supplied instance receives messages from the manager and every registered
adapter, each prefixed with its source (e.g. `[Xaman] Connecting…`). It uses the
same default level as the built-in logger (`'warn'` outside
`NODE_ENV === 'development'`); add a `level` property to receive more:

```typescript
const manager = new WalletManager({
  adapters: [...],
  logger: { ...appLogger, level: 'info' },
});
```

---

## Standard Networks

The core exports standard network configurations for convenience:

```typescript
import { STANDARD_NETWORKS } from 'xrpl-connect';

const mainnetManager = new WalletManager({
  adapters: [...],
  network: STANDARD_NETWORKS.mainnet
});

const testnetManager = new WalletManager({
  adapters: [...],
  network: STANDARD_NETWORKS.testnet
});

const devnetManager = new WalletManager({
  adapters: [...],
  network: STANDARD_NETWORKS.devnet
});
```

**Available Networks**:

- `mainnet`: Production XRPL network
- `testnet`: XRP Ledger testnet
- `devnet`: XRP Ledger devnet

---

## Advanced Patterns

### Listening to Adapter Events

```typescript
walletManager.on('connect', (account) => {
  console.log('Connected');
});

walletManager.on('accountChanged', (account) => {
  console.log('Account switched');
});

walletManager.on('networkChanged', (network) => {
  console.log('Network changed');
});

walletManager.on('disconnect', () => {
  console.log('Disconnected');
});
```

Catch rejected operation promises to handle errors.

### Graceful Disconnection

```typescript
async function logout() {
  try {
    await walletManager.disconnect();
    // Clear app state
  } catch (error) {
    console.error('Disconnect failed:', error);
  }
}
```

### Network Switching

Some wallets support network switching. Listen for `networkChanged` events:

```typescript
walletManager.on('networkChanged', (network) => {
  if (network.id === 'testnet') {
    console.log('Switched to testnet');
    // Update API endpoints
  }
});
```

---

## File Structure

```
packages/core/src/
├── index.ts                 # Main exports
├── wallet-manager.ts        # WalletManager class (main orchestrator)
├── types.ts                 # TypeScript interfaces and types
├── errors.ts                # WalletError class and error codes
├── storage.ts               # StorageAdapter implementations
├── logger.ts                # Logger utility
├── message.ts               # decodeMessage
├── transaction-verification.ts # Signed transaction verification helpers
├── network.ts               # resolveNetwork
├── device.ts                # isMobile
├── async.ts                 # withTimeout
└── constants.ts             # Timing constants (TIME)
```

---

## Common Usage Patterns

### Basic Setup

```typescript
import { CrossmarkAdapter, STANDARD_NETWORKS, WalletManager, XamanAdapter } from 'xrpl-connect';

const walletManager = new WalletManager({
  adapters: [new XamanAdapter({ apiKey: process.env.XUMM_API_KEY }), new CrossmarkAdapter()],
  network: STANDARD_NETWORKS.mainnet,
  autoConnect: true,
});
```

### Handling Connection

```typescript
try {
  const account = await walletManager.connect('xaman', {
    apiKey: process.env.XUMM_API_KEY,
  });
  console.log('Connected:', account.address);
} catch (error) {
  console.error('Failed to connect:', error.message);
}
```

### Signing a Transaction

```typescript
import type { SubmittableTransaction } from 'xrpl-connect';

if (!walletManager.account) throw new Error('Connect a wallet before signing.');

const txn: SubmittableTransaction = {
  TransactionType: 'Payment',
  Account: walletManager.account.address,
  Destination: 'rN7n7...',
  Amount: '1000000',
  Fee: '12',
  Sequence: 1,
};

try {
  const result = await walletManager.signAndSubmit(txn);
  console.log('Submitted:', result.hash);
} catch (error) {
  console.error('Transaction failed:', error);
}
```

### State Monitoring

```typescript
// React Hook example
useEffect(() => {
  const onConnect = (account) => setAccount(account);
  const onDisconnect = () => setAccount(null);

  walletManager.on('connect', onConnect);
  walletManager.on('disconnect', onDisconnect);

  return () => {
    walletManager.off('connect', onConnect);
    walletManager.off('disconnect', onDisconnect);
  };
}, []);
```

---

## Dependency on Adapters

The core package does not directly depend on specific adapter implementations. Instead, adapters are provided at initialization via the `adapters` array. This allows:

- **Flexible adapter selection**: Include only the adapters your app needs
- **Custom adapters**: Implement the `WalletAdapter` interface to add new wallet support
- **Testability**: Mock adapters for unit testing

See `@packages/adapters` documentation for detailed adapter information.
