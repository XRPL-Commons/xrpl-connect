---
description: Complete API reference documentation for WalletManager, adapters, and all XRPL-Connect components.
---

# API Reference

Complete documentation for all XRPL-Connect APIs.

## WalletManager

The central API for managing wallet connections and signing transactions.

### Constructor

```typescript
const walletManager = new WalletManager(options: WalletManagerOptions)
```

#### Options

| Property      | Type                              | Description                                                                                                                        |
| ------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `adapters`    | `WalletAdapter[]`                 | Array of wallet adapters to register                                                                                               |
| `network`     | `NetworkConfig`                   | Default network (a standard id or a custom `NetworkInfo`)                                                                          |
| `autoConnect` | `boolean`                         | Auto-reconnect from stored session on initialization                                                                               |
| `storage`     | `StorageAdapter`                  | Custom storage adapter (defaults to `LocalStorageAdapter`)                                                                         |
| `logger`      | `LoggerOptions \| LoggerInstance` | `{ level?, prefix? }` for the built-in logger, or a custom logger object (`{ debug, info, warn, error }`) that receives its output |

`NetworkConfig` is either one of the standard keys (`'mainnet' | 'testnet' | 'devnet'`) or a `NetworkInfo` object.

A custom logger object may also carry a `level` property, and receives only output at or
above it. Without an explicit level, both
the built-in logger and a custom logger object receive `'warn'` and `'error'` output only,
unless `process.env.NODE_ENV` is `'development'` (then `'debug'`). The page hostname is not
used to detect development. Signing operations log only the transaction type and hash, never
the transaction, signed blob, or signature; a failed one logs only the error's code and
message, not the error object.

### Properties

| Property           | Type                         | Description                             |
| ------------------ | ---------------------------- | --------------------------------------- |
| `connected`        | `boolean`                    | Whether a wallet is currently connected |
| `account`          | `AccountInfo \| null`        | Currently connected account             |
| `wallet`           | `WalletAdapter \| null`      | Currently connected wallet adapter      |
| `connectingWallet` | `WalletAdapter \| null`      | Adapter currently attempting to connect |
| `wallets`          | `WalletAdapter[]`            | Registered adapters as an array         |
| `adapters`         | `Map<string, WalletAdapter>` | Registered adapters keyed by id         |
| `defaultNetwork`   | `NetworkConfig \| undefined` | The manager's configured `network`      |
| `networkMismatch`  | `WalletError \| null`        | Why signing is blocked by the network   |

`networkMismatch` is the `NETWORK_MISMATCH` error that signing currently rejects with,
because the connected wallet reports a network other than the one the session was
requested on (see [Network policy](#network-policy)). It is `null` once the wallet is back
on that network, and when no wallet is connected.

### Methods

#### connect()

```typescript
async connect(walletId: string, options?: ConnectOptions): Promise<AccountInfo>
```

Connect to a registered adapter by `id` (e.g. `'xaman'`). The availability preflight is bounded by `TIME.AVAILABILITY_TIMEOUT` (one second) and rejects with `WALLET_NOT_AVAILABLE` when the adapter does not respond. Emits `connect` with the account.

`ConnectOptions.skipRequestAccess` is a best-effort request to reuse previously
granted wallet access without displaying another permission prompt. Adapters
whose provider APIs do not support silent access may ignore it.

#### reconnect()

```typescript
async reconnect(options?: { throwOnError?: boolean }): Promise<AccountInfo | null>
```

Reconnect to the previously connected wallet using stored state. When storage is empty,
configured adapters can also complete an authorization returned to this page, such as
Xaman's first mobile OAuth login. Returns `null` when neither can be restored.

Overlapping calls share one restore, including automatic restoration on page load.
Pass `{ throwOnError: true }` to distinguish an adapter failure from an empty or
expired session. Each caller can choose its own error handling. An explicit
`connect()` still requires exclusive access to the manager.

A restore requests the manager's configured `network`, or else the network the session
was originally requested on, and applies the same `NETWORK_MISMATCH` check as `connect()`.
The network the wallet last reported (including its endpoint) is stored for reference only
and is never requested again, so a wallet that moved to another network fails to restore
instead of restoring there. Sessions connected without any requested network restore on
whatever network the wallet reports. The exception is a session saved by an earlier release
(connection record version 1): it did not record whether a network was requested, so its
stored network becomes its requested network and it restores only there, as it did before.

A login that can return through a redirect (an adapter implementing
[`SupportsPendingConnection`](#supportspendingconnection), such as Privy OAuth or Xaman's
mobile sign-in) is recorded in the manager's storage with the network it was requested on,
for up to `TIME.PENDING_CONNECTION_MAX_AGE` (one hour). Completing the returned
authorization requests the manager's configured `network`, or else that recorded network,
with the same `NETWORK_MISMATCH` check, including on a first login with empty storage. So
`connect('privy', { network: 'testnet', loginMethod: 'google' })` ends on testnet after the
OAuth redirect. Without a recorded network (none was requested, or the record expired) the
authorization completes on whatever network the wallet reports. A committed session or
`disconnect()` removes the record.

#### Network policy

When a network is requested (the manager's `network` option or `connect(id, { network })`),
it stays the session's network for its whole lifetime. If the wallet later reports another
network through an event or `fetchAccount()`, the manager still updates `account.network`
and emits `networkChanged`, then emits `error` with a `NETWORK_MISMATCH` `WalletError`.
While the reported network differs, `sign()`, `signAndSubmit()`, and `signMessage()`
reject with `NETWORK_MISMATCH`; they work again once the wallet is back on the requested
network. `manager.networkMismatch` exposes that error while it applies. The `error` event
fires once per change of the reported network, even when the wallet reports one switch
through both `accountChanged` and `networkChanged`. Without a requested network the manager
adopts the reported network as before.

The extension adapters (Otsu, Crossmark, GemWallet) apply the same policy on their own, so
it also holds when they are used without `WalletManager`. When a network was requested at
connect, they check the wallet's live network before every signature and sign only on the
requested network, whatever the wallet has reported since. Without a requested network,
they follow the network the wallet reports (updating the account and emitting
`networkChanged`) and keep signing after a switch; the live check still refuses a switch the
wallet has not reported yet. `MetaMaskSnapAdapter.switchNetwork()` emits `networkChanged`,
so switching away from the requested network blocks manager signing too.

#### sign()

```typescript
async sign(
  transaction: SubmittableTransaction
): Promise<ManagedSignedTransaction>
```

Sign a transaction without submitting it to the ledger. Depending on the adapter, the result contains signed transaction JSON (`tx_json`), a serialized transaction blob (`tx_blob`), and/or the raw signature. These artifacts can represent either a complete single-sign transaction or one multisign contribution; inspect the adapter contract before submitting them. Manager results always contain `signerAddress`. When the wallet reports the signer, it must be the account connected when the request started, or the call rejects with `SIGN_FAILED`. When the wallet does not report one, `signerAddress` is that connected account as asserted by the wallet session; it is not cryptographically verified against the signature.

#### signAndSubmit()

```typescript
async signAndSubmit(transaction: SubmittableTransaction): Promise<SubmittedTransaction>
```

Sign and submit a transaction to the ledger. Returns the transaction hash and, depending on the adapter, the signed transaction JSON (`tx_json`), serialized transaction blob (`tx_blob`), and/or raw signature.

#### signMessage()

```typescript
async signMessage(
  message: string | Uint8Array
): Promise<ManagedSignedMessage>
```

Sign a message using the connected wallet. The manager result always contains a
required `signerAddress`, bound to the connected account exactly as for `sign()`, and
`message` is the requested text. `Uint8Array` input must be valid UTF-8: wallets sign
text, so invalid bytes reject with `INVALID_MESSAGE` before the wallet is asked to sign
instead of being replaced with U+FFFD.

#### supports()

```typescript
supports(
  capability: keyof WalletCapabilities,
  adapter?: WalletAdapter | null
): boolean
```

Inspect support for `sign`, `signAndSubmit`, or `signMessage` on the connected
wallet, or pass an adapter to inspect it before connection. Returns `false` when
there is neither a connected wallet nor an explicit adapter. Omitted capability
flags use `CAPABILITY_DEFAULTS`, where each signing operation defaults to
`true`. A manager signing method rejects with `UNSUPPORTED_METHOD` before
calling an adapter that explicitly declares the operation unsupported.

#### Xaman signing expiry

For Xaman `sign()`, the adapter option `maxLastLedgerSequenceExtension` defaults to
50 additional ledgers beyond a supplied absolute expiry (`0` for strict matching).
This stable v1 policy applies to `sign()` only, not to wallet-owned `signAndSubmit()`;
see [expiry policy and limits](/guide/transactions#xaman-expiry-policy).

#### fetchAccount()

```typescript
async fetchAccount(): Promise<AccountInfo | null>
```

Query the connected adapter for account information, update the
manager cache and persisted session, and emit `accountChanged` and/or
`networkChanged` for differences. The `account` property remains the cached,
synchronous counterpart.

Crossmark, GemWallet, Ledger, Otsu, and Xaman support account refresh, but its
freshness is adapter-specific. Xaman queries the authenticated OAuth subject and
retains its session network context; it does not query the mobile app's current
account or network selection. A successful refresh is not proof of the current
wallet network. See [Xaman network evidence](/guide/production#xaman-session-refresh-and-network-evidence).
WalletConnect, Xyra, MetaMask Snap, GHOSTSIG, Privy, and custom adapters without
`SupportsFetchAccount` reject with `UNSUPPORTED_METHOD`; the manager does not silently substitute cached
`getAccount()` data. Calling without a connection rejects with `NOT_CONNECTED`.
If the wallet reports no active account, the manager clears the session, emits
`disconnect`, and returns `null`.

#### getAvailableWallets()

```typescript
async getAvailableWallets(): Promise<WalletAdapter[]>
```

Check registered adapters in parallel and return those whose `isAvailable()` resolves to `true` within `TIME.AVAILABILITY_TIMEOUT` (one second). Rejected or timed-out checks are treated as unavailable.

#### disconnect()

```typescript
async disconnect(): Promise<void>
```

Disconnect the current wallet and clear stored session.

#### on()

```typescript
on(event: string, listener: Function): void
```

Listen to wallet events.

#### off()

```typescript
off(event: string, listener: Function): void
```

Remove event listener.

#### once()

```typescript
once(event: string, listener: Function): void
```

Listen to event once, then remove listener.

## Web Component: xrpl-wallet-connector

Beautiful UI component for wallet connection.

### Usage

```html
<xrpl-wallet-connector
  id="wallet-connector"
  style="
    --xc-background-color: #1a202c;
    --xc-primary-color: #3b99fc;
  "
  primary-wallet="xaman"
  wallets="xaman,crossmark,walletconnect"
  show-unavailable
></xrpl-wallet-connector>
```

### Attributes

The native `nonce` attribute supplies the response's style nonce before mount. React and Vue
forward it unchanged. See [strict CSP setup](/guide/production#strict-content-security-policy).

| Attribute          | Type      | Description                                                        |
| ------------------ | --------- | ------------------------------------------------------------------ |
| `primary-wallet`   | `string`  | Wallet ID to feature/highlight                                     |
| `wallets`          | `string`  | Comma-separated list of wallet IDs                                 |
| `show-unavailable` | `boolean` | Show unavailable wallets with Install or disabled Unavailable rows |

### Properties

#### socialLogins

```typescript
socialLogins: readonly SocialLogin[];

interface SocialLogin {
  readonly id: string;
  readonly label: string;
  readonly adapterId: WalletIdentifier;
  readonly icon?: string;
  readonly connectOptions?: ConnectOptions<Record<string, unknown>>;
}
```

Explicit entries for the **Sign in with socials** chooser. Each entry connects through the
registered adapter named by `adapterId`, passing `connectOptions`; entries for an adapter that
is not registered are ignored. This is a JavaScript
property, not an HTML attribute; the React and Vue wrappers accept it as the `socialLogins`
prop. Adapters that implement `getLoginMethods()`, such as Privy, are discovered without it.
When the `wallets` attribute is set, only listed adapters are discovered, while explicit
entries always show their adapter. See [Social login](/guide/social-login).

### Methods

#### setWalletManager()

```typescript
setWalletManager(walletManager: WalletManager): void
```

Connect the component to a WalletManager instance.

#### open()

```typescript
async open(): Promise<void>
```

Open the wallet selection modal immediately using cached availability or an accessible loading
status. Discovery starts on mount once a manager is available. Wallets appear independently as
their checks finish, and cached available choices remain usable during background refresh.
Unavailable wallets are rechecked on open and retried promptly while the list stays open.
The promise resolves when the modal opens; it does not wait for discovery or a connection.

#### openAndWait()

```typescript
openAndWait(): Promise<AccountInfo>
```

Open the modal and resolve with the connected account. It resolves immediately
when a wallet is already connected, and rejects when no `WalletManager` is set
or when the modal closes before a connection completes.

#### close()

```typescript
close(): void
```

Close any open modals.

#### toggle()

```typescript
toggle(): void
```

Open the wallet modal when it is closed, or close it when it is open.

Wallet choices are ordered by most recent successful use. The component stores
that ordering in `localStorage` under `xrpl-connect:mru-wallets`; an explicit
`primary-wallet` still takes precedence.

### Events

#### open

Emitted when the modal opens: for wallet selection, or when an adapter's transaction review
(such as Privy's) opens it while a wallet is connected. The connector closes it again once the
review is answered.

```javascript
connector.addEventListener('open', () => {
  console.log('Modal opened');
});
```

#### close

Emitted when the modal closes.

```javascript
connector.addEventListener('close', () => {
  console.log('Modal closed');
});
```

#### connecting

Emitted when connecting to a wallet.

```javascript
connector.addEventListener('connecting', (e) => {
  console.log('Connecting to:', e.detail.walletId);
});
```

#### connected

Emitted when successfully connected.
For UI-owned connections, this event is dispatched before the connector closes the modal.

```javascript
connector.addEventListener('connected', (e) => {
  console.log('Connected:', e.detail);
});
```

#### error

Emitted when connection fails.

```javascript
connector.addEventListener('error', (e) => {
  console.error(e.detail.walletId, e.detail.errorType, e.detail.error.message);
});
```

Event details follow this public contract:

| Event        | `detail` payload                                                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `connecting` | `{ walletId: string, connectionAttemptId?: number, accountIndex?: number, derivationPath?: string }`                                  |
| `connected`  | `{ walletId: string, connectionAttemptId?: number, accountIndex?: number, derivationPath?: string }`                                  |
| `error`      | `{ error: Error \| WalletError, walletId: string, errorType: 'rejected' \| 'unavailable' \| 'failed', connectionAttemptId?: number }` |
| `cancelled`  | `{ reason: 'wallet-list', connectionAttemptId: number }`                                                                              |

`accountIndex` and `derivationPath` are present only for the applicable Ledger account-selection
flow. `connected`, `error`, and `cancelled` settle connection attempts. When
`connectionAttemptId` is present, use it to correlate `connecting` with `connected` or `error`,
while remaining compatible with producers that omit the optional ID. `cancelled` identifies the
active attempt invalidated when the user returns to the wallet list; its ID also lets consumers
discard a late preflight error. The modal remains open and any established wallet session remains
connected. A validation, availability, or Ledger account-discovery failure can emit `error` before
`connecting`; that preflight error can still carry a `connectionAttemptId`, so consumers must not
require a preceding `connecting` event. A `close` event carries
`{ connectionAttemptId: number }` when closing cancels an active attempt, and otherwise has no
detail.

## Wallet Adapters

Built-in adapters for popular XRPL wallets.

### Xaman Adapter

```typescript
import { XamanAdapter } from 'xrpl-connect';

const adapter = new XamanAdapter({
  apiKey: 'YOUR_API_KEY', // Get from https://apps.xumm.dev/
  // Optional: destinations offered after a signing request is resolved
  returnUrl: {
    app: 'myapp://wallet',
    web: 'https://example.com/wallet',
  },
  // Optional: customize QR / deep link handling
  // onQRCode: (uri) => { /* ... */ },
  // onDeepLink: (uri) => uri,
});
```

**Supported Features:** Transaction signing, live account refresh, QR codes.
Arbitrary message signing is not supported.

Return URLs control navigation only. Use the resolved signing operation as confirmation and restore application state if Xaman opens a different browser tab. Callers using `XamanAdapter` directly may provide a per-session `returnUrl` to `connect()`; `WalletManager` callers should configure it on the adapter constructor.

**Get API Key:** [https://apps.xumm.dev/](https://apps.xumm.dev/)

### Crossmark Adapter

```typescript
import { CrossmarkAdapter } from 'xrpl-connect';

const adapter = new CrossmarkAdapter();
```

**Supported Features:** Transaction signing and live account refresh. Arbitrary
message signing is not supported because Crossmark exposes a sign-in challenge,
not a documented general-purpose message-signing protocol.

**Website:** [https://crossmark.io/](https://crossmark.io/)

### GemWallet Adapter

```typescript
import { GemWalletAdapter } from 'xrpl-connect';

const adapter = new GemWalletAdapter();
```

**Supported Features:** Transaction signing, message signing, live account
refresh

**Website:** [https://gemwallet.com/](https://gemwallet.com/)

### WalletConnect Adapter

```typescript
import { WalletConnectAdapter } from 'xrpl-connect';

const adapter = new WalletConnectAdapter({
  projectId: 'YOUR_PROJECT_ID', // Get from https://cloud.walletconnect.com
  // Optional
  // metadata: { name: 'My App', description: '...', url: '...', icons: [] },
  // useModal: false,                       // use built-in WalletConnect modal
  // modalMode: 'mobile-only',              // 'mobile-only' | 'always' | 'never'
  // themeMode: 'dark',                     // 'dark' | 'light'
  // onQRCode: (uri) => { /* ... */ },
});
```

**Supported Features:** Transaction signing and mobile wallets. Arbitrary
message signing, multi-signing, and live account refresh are not supported.
Signing results are verified against the request and connected account; see
[WalletConnect result verification](/guide/transactions#walletconnect-result-verification).

**Get Project ID:** [https://cloud.walletconnect.com/](https://cloud.walletconnect.com/)

### Ledger Adapter

```typescript
import { LedgerAdapter } from 'xrpl-connect';

const adapter = new LedgerAdapter({
  // Optional
  // derivationPath: "44'/144'/0'/0/0",
  // accountIndex: 0,
  // timeout: 60000,
  // preferWebHID: true,
});
```

**Supported Features:** On-device transaction confirmation, live account refresh,
multiple derivation paths, and signer-bound parallel
multisign contributions. Requires Chrome / Edge / Opera with WebHID or WebUSB.
Arbitrary message signing is not supported by the Ledger XRP application API.

For Ledger multisigning, pass `sign()` one fully prepared transaction with an
explicit source `Account`, `Fee`, `Sequence`, `SigningPubKey: ''`, and no existing
signatures. Ledger rejects incomplete multisign input instead of autofilling it
independently. The result contains one `Signers` entry and no top-level
`TxnSignature`. Give every signer the identical prepared transaction, combine
the contribution blobs with `xrpl.multisign()`, and submit the combined blob
separately. Ledger `signAndSubmit()` rejects multisign input.

### Xyra Adapter

```typescript
import { XyraAdapter } from 'xrpl-connect';

const adapter = new XyraAdapter();
```

**Supported Features:** Transaction signing and message signing. Live account
refresh is not supported.

### GHOSTSIG Adapter

```typescript
import { GhostsigAdapter } from 'xrpl-connect';

const adapter = new GhostsigAdapter({
  // Optional
  // url: 'https://ghostsig.dev/?connect', // popup page: ghostsig.dev, or a copy on http://localhost
  // timeoutMs: 60000,                      // how long one request waits for the user
});
```

**Supported Features:** Transaction signing with a hosted passkey wallet opened in a
popup on ghostsig.dev, with no extension and no application credentials. Each
signature takes one passkey prompt. Arbitrary message signing and live account
refresh are not supported.

GHOSTSIG signs only on `mainnet`, `testnet`, and `devnet`; any other network id
rejects with `NETWORK_NOT_SUPPORTED` before the popup opens. A restored session
reconnects without opening the popup. `signAndSubmit()` submits through the
wallet's own node and resolves only when the wallet reports the transaction
validated successfully; otherwise it rejects with `SIGN_FAILED`, and the message
includes the transaction hash so you can check the ledger before retrying.

### Otsu Adapter

```typescript
import { OtsuAdapter } from 'xrpl-connect';

const adapter = new OtsuAdapter();
```

**Supported Features:** Transaction signing, message signing, and live account
refresh

The session stays bound to the `window.xrpl` provider object it connected
through. If another script or extension replaces `window.xrpl`, signing and
account refresh reject with `CONNECTION_FAILED` until the user reconnects.

### MetaMask Snap Adapter

```typescript
import { MetaMaskSnapAdapter } from 'xrpl-connect';

const adapter = new MetaMaskSnapAdapter({
  // Optional. Defaults to the production XRPL Snap.
  snapId: 'npm:xrpl-snap',
  // Optional. Defaults to '^1.0.3' for the production XRPL Snap.
  snapVersion: '^1.0.3',
});
```

**Supported Features:** Transaction signing and message signing through
MetaMask. The adapter does not require an application API key.

Use a custom `snapId` only when developing or auditing a different Snap. The
production Snap is requested with the version range `^1.0.3`, so MetaMask
refuses the connection instead of installing or using a different major
release; set `snapVersion` to change the range. A custom `snapId` is requested
without a version range unless `snapVersion` is set.

MetaMask is discovered only through [EIP-6963](https://eips.ethereum.org/EIPS/eip-6963)
provider announcements with the exact identifier `io.metamask` (preferred) or
`io.metamask.flask`; the first provider announced for an identifier is used.
The adapter never falls back to `window.ethereum`, because other wallets also set
`isMetaMask` there. MetaMask extension v11 and later announce through EIP-6963.

### Privy Adapter

The Privy adapter ships in the optional `@xrpl-commons/xrpl-connect-privy` package,
not in the `xrpl-connect` umbrella or its `Adapters` object. Its runtime ID is `privy`.

```typescript
import { PrivyAdapter } from '@xrpl-commons/xrpl-connect-privy';

const adapter = new PrivyAdapter({
  appId: 'YOUR_PUBLIC_APP_ID',
  redirectUri: `${window.location.origin}/wallet/privy`,
});
```

| Option              | Type                             | Description                                                                                                                                                      |
| ------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `appId`             | `string`                         | Required. Public Privy app ID.                                                                                                                                   |
| `redirectUri`       | `string`                         | Required. OAuth callback URL; serve the same application there.                                                                                                  |
| `clientId`          | `string`                         | Public Privy app client ID, when the app uses a specific client.                                                                                                 |
| `loginMethods`      | `readonly PrivyLoginMethod[]`    | Methods added to those discovered from the Privy dashboard, such as custom JWT authentication (`getCustomToken`). An entry replaces a method with the same `id`. |
| `allowGuestLogin`   | `boolean`                        | Offer guest login when the dashboard enables it. Default `false`: a guest wallet is lost for good on logout.                                                     |
| `timeoutMs`         | `number`                         | Bound on each wait for the Privy SDK, in milliseconds. Default 15 seconds.                                                                                       |
| `transactionReview` | `'prompt' \| 'none' \| function` | How the user approves each transaction. Default `'prompt'`, shown by the wallet connector. A function `(review, signal)` approves by returning `true`.           |

`connect('privy', { loginMethod })` authenticates with that method's `id`; without
`loginMethod` it resumes the current Privy session. Missing `appId` or `redirectUri`
rejects with `CONFIGURATION_REQUIRED`.

**Supported Features:** Social login with a user-owned embedded XRPL wallet,
transaction signing, and validated submission. Arbitrary message signing,
multi-signing, and live account refresh are not supported. Every signature first
needs a transaction review; with `'prompt'`, signing fails with `SIGN_FAILED` while
nothing is subscribed through `onAuthPrompt()` to show it. See
[Social login](/guide/social-login).

## Umbrella package exports

`xrpl-connect` re-exports the public core, UI, and adapter APIs. Adapter constructors are available both as named exports and through the `Adapters` convenience object:

```typescript
import { Adapters, LedgerAdapter, WalletManager } from 'xrpl-connect';

const manager = new WalletManager({
  adapters: [
    new Adapters.Xaman({ apiKey: 'YOUR_XAMAN_API_KEY' }),
    new LedgerAdapter(),
    new Adapters.MetaMaskSnap(),
  ],
  network: 'testnet',
});
```

`Adapters` contains `Xaman`, `Crossmark`, `GemWallet`, `WalletConnect`, `Ledger`, `Xyra`,
`Ghostsig`, `Otsu`, and `MetaMaskSnap`.

The corresponding adapter-specific exports are also available from the umbrella package:

| Adapter       | Additional public exports                                                                                  |
| ------------- | ---------------------------------------------------------------------------------------------------------- |
| Xaman         | `XamanAdapterOptions`, `XamanConnectOptions`, `XamanReturnUrl`, `XamanSDK`, `XamanOAuth2`                  |
| Crossmark     | `CrossmarkAdapterOptions`, `CrossmarkSDK`, and the typed Crossmark SDK facade                              |
| GemWallet     | `GemWalletAdapterOptions`, `GemWalletAPI`                                                                  |
| WalletConnect | `WalletConnectAdapterOptions`, `WalletConnectConnectOptions`, `XRPLMethod`                                 |
| Ledger        | `LedgerAdapterOptions`, `LedgerConnectOptions`, `LedgerDeviceState`, `LEDGER_STATE_MESSAGES`               |
| Xyra          | `XyraAdapterOptions`, `XyraConnectOptions`, `XRPL_CONNECT_TO_XYRA_NETWORK`, `XYRA_TO_XRPL_CONNECT_NETWORK` |
| GHOSTSIG      | `GhostsigAdapterOptions`, `GhostsigConnectOptions`                                                         |
| Otsu          | `OtsuProvider`, `OTSU_NETWORK_MAP`                                                                         |
| MetaMask Snap | `MetaMaskSnapAdapterOptions`                                                                               |

The umbrella also exposes:

- `WalletManager`, with the properties listed [above](#properties), including `networkMismatch`;
- the shared core types, including `WalletTransactionReview` and `WalletTransactionReviewDetail`
  (the transaction review an adapter such as Privy shows before signing) and `PendingConnection`;
- error primitives, capability guards, standard network definitions, storage implementations,
  and logging utilities;
- `resolveNetwork`, `isMobile`, and `withTimeout`;
- `decodeMessage`, which returns the exact text a wallet must sign for `signMessage()` and
  rejects bytes that are not valid UTF-8 with `INVALID_MESSAGE`;
- the signed-transaction verification helpers for adapters: `assertSignedTransaction` (network,
  account, and signature checks), `assertRequestedTransaction` (every requested field is
  preserved), and `canonicalizeTransaction` (codec-canonical form), with their
  `SignedTransactionExpectation` and `RequestedTransactionPolicy` option types;
- the web component registration API.

Import an individual `@xrpl-connect/adapter-*` package only when deliberately using the modular distribution.

## React API

Install `@xrpl-commons/xrpl-connect-react` alongside `xrpl-connect` when using React.

### XrplConnectProvider

`<XrplConnectProvider config={config}>` creates one `WalletManager` and shares it
with its subtree. `config` accepts the core `WalletManagerOptions`: `adapters`,
`network`, `autoConnect`, `storage`, and `logger`. The manager is created once on
mount; use a React `key` when an intentional configuration change must rebuild it.

### Hooks

- `useWallet()` returns `{ manager, connected, account, network, connecting, error, connect, disconnect }`.
- `useSigner()` returns `{ sign, signAndSubmit, signMessage }`.
- `useWalletModal()` returns reactive `ready`, `open(): Promise<void>`,
  `openAndWait(): Promise<AccountInfo>`, and `close(): void` for the most recently registered
  connector. Awaitable calls reject with a namespaced setup error until a connector registers.

All hooks must be used below `XrplConnectProvider`. Signing methods reject with
the same typed `WalletError` values as the core manager. A `NETWORK_MISMATCH` `error`
reported for the connected session clears once the wallet is back on the requested
network; other errors are unaffected.

When several connectors are mounted, modal ownership follows registration order and falls back
when the active connector unmounts. `ready` remains `true` while any connector is registered.

### WalletConnector

`<WalletConnector />` wraps the web component. It accepts `primaryWallet`,
`wallets`, `socialLogins`, `showUnavailable`, `theme`, `cssVars`, `style`, `className`,
`onConnecting`, `onConnect`, and `onError`, plus standard host attributes such as `id`, `title`, `data-*`, and `aria-*`.
`showUnavailable` maps to the native `show-unavailable` boolean attribute.
Its forwarded `WalletConnectorElement` ref exposes `open()`, `openAndWait()`, `close()`, and
`toggle()`. Explicit connector props take precedence over overlapping raw host attributes; inline
`style` overrides `cssVars`, which overrides `theme`. See the
[React guide](/guide/frameworks/react) for a complete setup.

## Vue API

Install `@xrpl-commons/xrpl-connect-vue` alongside `xrpl-connect` for Vue 3 and Nuxt applications.

### createXrplConnect

`createXrplConnect(config)` creates an application-scoped Vue plugin and one isolated
`WalletManager`. Install it with `app.use(...)` before mounting the application. All Vue
composables and `<WalletConnector>` must run beneath that installation.

### Composables

- `useWallet()` returns the manager, readonly `connected`, `account`, `network`, `connecting`, and `error` refs, plus `connect` and `disconnect`.
- `useSigner()` returns `sign`, `signAndSubmit`, and `signMessage`.
- `useWalletModal()` returns readonly `ready`, `open(): Promise<void>`,
  `openAndWait(): Promise<AccountInfo>`, and `close(): void` for the most recently registered
  connector. Awaitable calls reject with a namespaced setup error until a connector registers.

Call `connect(walletId, options?)` for a headless connection flow, or mount at least one
connector before using the modal composable. When several connectors are mounted, modal
ownership follows registration order and falls back when the active connector unmounts. Gate
optional signing operations with `manager.supports(...)`. As in React, a `NETWORK_MISMATCH`
`error` reported for the connected session clears once the wallet is back on the requested
network.

### WalletConnector

`<WalletConnector />` accepts `primaryWallet`, `wallets`, `socialLogins`, `showUnavailable`,
`theme`, and `cssVars`, and emits `connecting`, `connect`, and typed `error` events. The camelCase
`showUnavailable` Vue prop maps to the native `show-unavailable` boolean attribute: unavailable
wallets are hidden by default, while `true` shows an Install action when a download URL exists or
a disabled Unavailable row otherwise. Public types include `XrplConnectConfig`,
`XrplConnectContextValue`, `WalletConnectorElement`, and `WalletConnectorTheme`. The package also
re-exports the core wallet error classes, enums, and `isWalletError` guard. See the
[Vue guide](/guide/frameworks/vue) and [Nuxt guide](/guide/frameworks/nuxt).

## Direct Wallet SDK Access

`xrpl-connect` exposes the complete upstream APIs used by its Xaman, Crossmark,
and GemWallet adapters. Namespace exports prevent generic upstream names from
colliding with XRPL Connect's own API:

```typescript
import { CrossmarkSDK, GemWalletAPI, XamanSDK } from 'xrpl-connect';

const xaman = new XamanSDK.Xumm('YOUR_API_KEY');
const installed = CrossmarkSDK.default.sync.isInstalled();
const address = await GemWalletAPI.getAddress();
```

The namespaces include every upstream runtime function. Xaman and GemWallet also
preserve their upstream exported types; Crossmark uses equivalent local facade
types because its published declarations reference private package subpaths.

`XamanOAuth2` re-exports the upstream `xumm-oauth2-pkce` package unchanged.
`XamanAdapter` does not use its `XummPkce` client: the adapter runs its own
authorization code flow with PKCE and never restores sessions that `XummPkce`
stores under `XummPkceJwt`. Do not sign users in with `XummPkce` alongside the
adapter.

## Types & Interfaces

### WalletCapabilities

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

Adapters use the optional `capabilities` property to declare operations that
cannot succeed. Missing declarations fall back to `CAPABILITY_DEFAULTS`, so
existing custom adapters retain support for all signing operations. Crossmark,
GHOSTSIG, Ledger, Privy, WalletConnect, and Xaman declare `signMessage: false`.

### SupportsFetchAccount

```typescript
interface SupportsFetchAccount {
  fetchAccount(): Promise<AccountInfo | null>;
}

function supportsFetchAccount(
  adapter: WalletAdapter
): adapter is WalletAdapter & SupportsFetchAccount;
```

Use this type guard before calling an adapter's live-refresh method directly.
Crossmark, GemWallet, Ledger, Otsu, and Xaman implement it. WalletConnect, Xyra,
MetaMask Snap, GHOSTSIG, and Privy do not.

### SupportsPendingConnection

```typescript
interface SupportsPendingConnection {
  hasPendingConnection(): boolean;
}

function supportsPendingConnection(
  adapter: WalletAdapter
): adapter is WalletAdapter & SupportsPendingConnection;
```

Detection must be synchronous and side-effect free. It identifies a returned wallet
authorization that `connect()` can complete without starting a new authorization.
Xaman implements it only for OAuth callbacks, successful or rejected, whose state
matches a live sign-in attempt started in the same browser. Links carrying a token or
code without one are ignored. Privy implements it for an OAuth callback on its
`redirectUri` while a login it started there is still pending. With empty storage, `reconnect()` attempts the first configured candidate
in registration order through the normal connection validation and persistence path.
Automatic recovery requires `autoConnect: true`; callers may also reconnect explicitly.

### keepsSessionOnRestoreTimeout

```typescript
interface WalletAdapter {
  readonly keepsSessionOnRestoreTimeout?: boolean;
}
```

Declare `true` when restoring a session never waits on the user. A restore that
fails with `OPERATION_TIMEOUT` then keeps the stored session, so a later
`reconnect()` can retry it. Privy declares it. Adapters that leave it unset, such
as Xaman, have their stored session cleared, because their timeout can also mean
an authorization the user never answered.

The kept session lasts until it is restored, replaced by another connection, or
ended with `disconnect()`. A login that is rejected or fails leaves it in place.
A redirect login started in the meantime replaces it when it returns: a stored
session is otherwise authoritative over a pending authorization.

### ConnectOptions

```typescript
type ConnectOptions<WalletSpecificOptions extends object = {}> = {
  network?: NetworkConfig;
  autoReconnect?: boolean;
  skipRequestAccess?: boolean;
} & WalletSpecificOptions;
```

`skipRequestAccess` requests silent reuse of permission the user previously
granted. It is a hint rather than a guarantee; unsupported adapters may ignore
it.

### AccountInfo

```typescript
interface AccountInfo {
  address: string;
  publicKey?: string;
  network: NetworkInfo;
}
```

### NetworkInfo

```typescript
interface NetworkInfo {
  id: string;
  name: string;
  wss: string;
  rpc?: string;
  walletConnectId?: string;
}
```

<a id="transaction"></a>

### SubmittableTransaction

`SubmittableTransaction` is the `SubmittableTransaction` type from the `xrpl` package: any
transaction a wallet can sign and submit, for example:

```typescript
import type { SubmittableTransaction } from 'xrpl-connect';

const payment: SubmittableTransaction = {
  TransactionType: 'Payment',
  Account: 'r...',
  Destination: 'r...',
  Amount: '1000000',
};
```

xrpl.js's broader `Transaction` type also includes the validator pseudo-transactions `EnableAmendment`,
`SetFee` and `UNLModify`, which no wallet can sign, so `sign()` and `signAndSubmit()` reject it at
compile time. Type your transactions as `SubmittableTransaction` or as a specific type such as
`Payment`. Earlier versions exported this type as `Transaction`; that name remains as a deprecated
alias.

### SignedTransaction

```typescript
interface SignedTransaction {
  hash: string;
  tx_blob?: string;
  signature?: string;
  signerAddress?: string;
  tx_json?: SubmittableTransaction;
  [key: string]: unknown;
}

type ManagedSignedTransaction = SignedTransaction & { signerAddress: string };
```

Direct adapter results keep `signerAddress` optional for backward compatibility.
`WalletManager.sign()` returns `ManagedSignedTransaction`, where it is required.
The optional artifacts may be one multisign contribution rather than a
submission-ready transaction; a contribution has `SigningPubKey: ''`, one
`Signers` entry, and no top-level `TxnSignature`.

### SubmittedTransaction

```typescript
interface SubmittedTransaction {
  hash: string;
  id?: string;
  tx_blob?: string;
  signature?: string;
  tx_json?: SubmittableTransaction;
  [key: string]: unknown;
}
```

### SignedMessage

```typescript
interface SignedMessage {
  message: string;
  signature: string;
  publicKey: string;
  signerAddress?: string;
}

type ManagedSignedMessage = SignedMessage & { signerAddress: string };
```

`WalletManager.signMessage()` returns `ManagedSignedMessage`; direct adapter
results retain the optional base field.

### WalletError

```typescript
class WalletError extends Error {
  readonly code: WalletErrorCode;
  readonly category: WalletErrorCategory;
  readonly reason?: WalletErrorReason;
  readonly originalError?: Error;
}
```

Use `isWalletError(error)` to narrow `unknown` to `WalletError`. For UX decisions, switch on `error.category` (5 high-level buckets); for finer behavior, switch on `error.code`. See [Error Categories](#error-categories) for the recommended UX response per category.

Adapters can also set `reason` to identify a particular failure, such as
`iframe_not_ready`, `mfa_timeout`, or `origin_not_allowed`. The reason is
included in the error's JSON representation.

## Events

### WalletManager Events

#### connect

Emitted when a wallet is connected.

```javascript
walletManager.on('connect', (account: AccountInfo) => {
  console.log('Connected:', account.address);
});
```

#### disconnect

Emitted when a wallet is disconnected.

```javascript
walletManager.on('disconnect', () => {
  console.log('Disconnected');
});
```

#### disconnecting

Emitted synchronously whenever `disconnect()` is requested, including when no session has been
committed. Use it to invalidate pending session-restoration work before asynchronous teardown.

```javascript
walletManager.on('disconnecting', () => {
  cancelPendingSessionRestoration();
});
```

#### accountChanged

Emitted when the connected account changes.

```javascript
walletManager.on('accountChanged', (account: AccountInfo) => {
  console.log('Account changed:', account.address);
});
```

#### networkChanged

Emitted when the network changes.

```javascript
walletManager.on('networkChanged', (network: NetworkInfo) => {
  console.log('Network changed:', network.name);
});
```

#### error

Emitted with a `NETWORK_MISMATCH` `WalletError` when the wallet reports a network other
than the one the session was requested on. Signing stays blocked until the wallet returns
to the requested network (see [Network policy](#network-policy)).

```javascript
walletManager.on('error', (error: WalletError) => {
  if (error.code === WalletErrorCode.NETWORK_MISMATCH) showSwitchNetworkPrompt();
});
```

## Error Handling

### Error Categories

`WalletError.category` groups every code into one of five high-level buckets so
consumer apps can drive UX off the _kind_ of failure without enumerating every
code. Each code maps to exactly one category.

| Category             | Meaning                                                                  | Recommended UX                                                                            |
| -------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| `USER_ACTION`        | The user explicitly rejected or cancelled.                               | No error toast — return to the previous state silently or show a subtle "cancelled" hint. |
| `WALLET_UNAVAILABLE` | Provider missing, locked, or on the wrong network.                       | Show install / unlock / switch-network instructions. Not retryable in place.              |
| `NETWORK`            | RPC, WebSocket, or transport failure between the app, wallet, or ledger. | Offer a retry. Consider a fallback wallet or RPC.                                         |
| `INVALID_INPUT`      | Programmer error: bad call, missing state, unsupported method.           | Bubble up. Should never reach an end user in a well-formed app — log it.                  |
| `INTERNAL`           | Unexpected failure with no specific category.                            | Surface a generic error and report to your error tracker.                                 |

### Error Codes

All error codes are exposed by the `WalletErrorCode` enum.

| Code                     | Category             | Description                                                | Handling                                     |
| ------------------------ | -------------------- | ---------------------------------------------------------- | -------------------------------------------- |
| `WALLET_NOT_FOUND`       | `WALLET_UNAVAILABLE` | Adapter not registered with the WalletManager              | Check the `adapters` array                   |
| `WALLET_NOT_INSTALLED`   | `WALLET_UNAVAILABLE` | Browser extension / app is not installed                   | Prompt the user to install the wallet        |
| `WALLET_NOT_AVAILABLE`   | `WALLET_UNAVAILABLE` | Wallet present but not currently usable                    | Surface a "wallet unavailable" message       |
| `NETWORK_NOT_SUPPORTED`  | `WALLET_UNAVAILABLE` | Wallet does not support the requested network              | Switch to a supported network                |
| `NETWORK_MISMATCH`       | `WALLET_UNAVAILABLE` | Wallet is connected to a different network                 | Ask the user to switch networks              |
| `CONNECTION_REJECTED`    | `USER_ACTION`        | User rejected the connection                               | Allow the user to retry                      |
| `SIGN_REJECTED`          | `USER_ACTION`        | User rejected the signing prompt                           | Allow the user to retry                      |
| `OPERATION_TIMEOUT`      | `NETWORK`            | The operation did not produce a result before its deadline | Check the existing operation before retrying |
| `CONNECTION_FAILED`      | `NETWORK`            | Connection to the wallet failed                            | Retry or fall back to another wallet         |
| `CONFIGURATION_REQUIRED` | `INVALID_INPUT`      | The adapter lacks required options, such as an API key     | Supply the missing adapter options           |
| `NOT_CONNECTED`          | `INVALID_INPUT`      | A connection is required but none is active                | Connect before calling the method            |
| `ALREADY_CONNECTED`      | `INVALID_INPUT`      | A wallet is already connected or connecting                | Disconnect first                             |
| `UNSUPPORTED_METHOD`     | `INVALID_INPUT`      | The wallet does not implement this method                  | Use a wallet that supports it                |
| `INVALID_MESSAGE`        | `INVALID_INPUT`      | Message bytes passed to `signMessage()` are not UTF-8      | Pass a string or valid UTF-8 bytes           |
| `SIGN_FAILED`            | `INTERNAL`           | Signing failed for an unspecified reason                   | Retry or surface the original error          |
| `UNKNOWN_ERROR`          | `INTERNAL`           | Unhandled error from the adapter                           | Inspect `originalError`                      |

### Error Example

Most app code only needs the category:

```typescript
import { WalletErrorCategory, isWalletError } from 'xrpl-connect';

try {
  await walletManager.signAndSubmit(transaction);
} catch (error) {
  if (!isWalletError(error)) throw error;

  switch (error.category) {
    case WalletErrorCategory.USER_ACTION:
      // Cancelled by the user — no toast.
      break;
    case WalletErrorCategory.WALLET_UNAVAILABLE:
      showInstallOrSwitchNetworkPrompt(error);
      break;
    case WalletErrorCategory.NETWORK:
      offerRetry(error);
      break;
    case WalletErrorCategory.INVALID_INPUT:
    case WalletErrorCategory.INTERNAL:
      reportToErrorTracker(error);
      break;
  }
}
```

For finer-grained behavior, fall back to `error.code`:

```typescript
import { WalletErrorCode, isWalletError } from 'xrpl-connect';

try {
  await walletManager.signAndSubmit(transaction);
} catch (error) {
  if (isWalletError(error)) {
    switch (error.code) {
      case WalletErrorCode.WALLET_NOT_INSTALLED:
        console.log('Please install a wallet');
        break;
      case WalletErrorCode.SIGN_REJECTED:
        console.log('Transaction was rejected');
        break;
      default:
        console.error('Unexpected error:', error.message, error.originalError);
    }
  }
}
```
