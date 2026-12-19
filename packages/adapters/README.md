# XRPL Connect adapter packages

## Overview

The workspace packages under `@xrpl-connect/adapter-*` enable the core `WalletManager` to interact with different XRPL wallet providers. They are not published to npm individually, and there is no combined `@xrpl-connect/adapters` package: applications install `xrpl-connect`, which re-exports every adapter class, its option types, and the `Adapters` map.

**Key Responsibility**: Provide adapters that implement a unified interface for wallet operations while handling wallet-specific nuances (OAuth flows, browser extensions, QR codes, etc.).

---

## Adapter Pattern

The adapter pattern is a structural design pattern used here to convert the interface of a wallet into another interface that clients (the WalletManager) expect. This allows:

1. **Unified Interface**: All wallets behave the same way from the WalletManager's perspective
2. **Loose Coupling**: WalletManager doesn't need to know wallet-specific details
3. **Extensibility**: New wallets can be added by implementing the interface
4. **Flexibility**: Developers can use any combination of adapters they need

### Architecture Diagram

```
WalletManager (expects WalletAdapter interface)
    ↓
┌───────────────────────────────────────────────────┐
│  WalletAdapter Interface                          │
│  ├─ connect()                                     │
│  ├─ disconnect()                                  │
│  ├─ getAccount()                                  │
│  ├─ fetchAccount() (optional live query)           │
│  ├─ sign()                                        │
│  ├─ signAndSubmit()                               │
│  ├─ signMessage()                                 │
│  └─ on() / off() (event listeners)                │
└───────────────────────────────────────────────────┘
    ↓                ↓                ↓
┌─────────┐   ┌──────────────┐   ┌────────┐
│ Xaman   │   │  Crossmark   │   │GemWall │
│         │   │              │   │        │
│OAuth    │   │Extension     │   │Extensio│
│Flow     │   │Messaging     │   │n       │
└─────────┘   │              │   │        │
              └──────────────┘   └────────┘
```

---

## WalletAdapter Interface

All adapters must implement the `WalletAdapter` interface. This is the contract that WalletManager depends on.

```typescript
interface WalletAdapter {
  // ==================== Metadata ====================
  readonly id: string; // Unique identifier (e.g., 'xaman', 'crossmark')
  readonly name: string; // Display name (e.g., 'Xaman by Xumm')
  readonly icon?: string; // URL or base64-encoded wallet icon
  readonly url?: string; // Wallet website or download URL
  readonly capabilities?: WalletCapabilities;

  // ==================== Availability ====================
  isAvailable(): Promise<boolean>; // Check if wallet is accessible

  // ==================== Connection Lifecycle ====================
  connect(options?: ConnectOptions): Promise<AccountInfo>;
  disconnect(): Promise<void>;

  // ==================== Account & Network ====================
  getAccount(): Promise<AccountInfo | null>;
  getNetwork(): Promise<NetworkInfo>;

  // ==================== Signing Operations ====================
  sign(transaction: SubmittableTransaction): Promise<SignedTransaction>;
  signAndSubmit(transaction: SubmittableTransaction): Promise<SubmittedTransaction>;
  signMessage(message: string | Uint8Array): Promise<SignedMessage>;

  // ==================== Event Listeners (Optional) ====================
  on?(event: WalletAdapterEvent, callback: (data?: unknown) => void): void;
  off?(event: WalletAdapterEvent, callback: (data?: unknown) => void): void;
}

type WalletAdapterEvent = 'connect' | 'disconnect' | 'accountChanged' | 'networkChanged' | 'error';

interface ConnectOptions {
  network?: NetworkConfig;
  autoReconnect?: boolean;
  skipRequestAccess?: boolean; // Best-effort silent-access hint
  [key: string]: unknown; // Wallet-specific options
}
```

Signing capabilities omitted from `capabilities` default to `true` through
`CAPABILITY_DEFAULTS`. Declare a flag as `false` when that operation cannot
succeed. `WalletManager` rejects an explicitly unsupported operation with
`UNSUPPORTED_METHOD` before calling the adapter.

Live account refresh is intentionally separate from cached `getAccount()`:

```typescript
interface SupportsFetchAccount {
  fetchAccount(): Promise<AccountInfo | null>;
}
```

Crossmark, GemWallet, Ledger, Otsu, and Xaman implement this optional interface.
WalletConnect and Xyra do not currently provide a reliable live query. Custom
adapters should implement `SupportsFetchAccount` only when `fetchAccount()`
contacts the wallet, extension, session, or hardware rather than returning an
in-memory account.

---

## Built-in Adapters

### Supported networks and authoritative source

An explicit `network` option is a requirement, not a hint. Adapters reject networks they
cannot serve with `NETWORK_NOT_SUPPORTED`; when a wallet reports a different live network,
the connection fails with `NETWORK_MISMATCH`. If `network` is omitted, the behavior below
applies and the returned `AccountInfo.network` always describes the ledger that will be used
for transaction signing or submission.

| Adapter       | Supported networks                                                                                                          | When `network` is omitted                                 | Authoritative source                                                       |
| ------------- | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------- |
| Xaman         | XRPL mainnet, testnet, and devnet; Xahau mainnet and testnet; JS Hooks testnet                                              | Uses the network reported by the authorized Xaman session | Xaman user/session network ID and endpoint                                 |
| Crossmark     | Any XRPL-compatible network for which Crossmark returns complete network metadata                                           | Uses Crossmark's active network                           | Crossmark `NETWORK` request                                                |
| GemWallet     | Any XRPL-compatible network for which GemWallet returns complete network metadata                                           | Uses GemWallet's active network                           | GemWallet `getNetwork()`                                                   |
| WalletConnect | XRPL CAIP chains with an unsigned 32-bit network ID; custom networks require a numeric `walletConnectId` and wallet support | Requests XRPL mainnet                                     | Approved session account's CAIP-10 chain                                   |
| Xyra          | XRPL mainnet, testnet, and devnet                                                                                           | Requests testnet and verifies the wallet response         | Xyra connect response                                                      |
| Otsu          | XRPL mainnet, testnet, and devnet                                                                                           | Uses Otsu's active network                                | Otsu `getNetwork()`                                                        |
| Ledger        | Standard networks and custom `NetworkInfo` endpoints                                                                        | Uses mainnet                                              | Application configuration; the XRP Ledger hardware app is network-agnostic |
| MetaMask Snap | XRPL mainnet, testnet, and devnet                                                                                           | Selects and verifies mainnet                              | Snap active-network API after any requested switch                         |
| GHOSTSIG      | XRPL mainnet, testnet, and devnet                                                                                           | Uses mainnet                                              | Application configuration; GHOSTSIG signs through its own nodes            |

For wallet-selected adapters (Xaman, Crossmark, GemWallet, and Otsu), an explicit request
must match the live wallet network. Ledger is the exception because the hardware app signs
network-agnostic transaction bytes; the configured WebSocket endpoint is authoritative for
autofill and submission.

### 1. Xaman Adapter

**Workspace package**: `@xrpl-connect/adapter-xaman`

**Export**: `XamanAdapter`

**File Location**: `packages/adapters/xaman/src/index.ts`

#### Overview

The Xaman adapter provides OAuth-based wallet connection without requiring browser extensions. It's built on the Xumm API and is always available.

#### Features

- ✅ OAuth-based authentication flow
- ✅ QR code support for mobile scanning
- ✅ Always available (no extension needed)
- ✅ Desktop and mobile support
- ✅ Automatic sign-in URL generation

#### Constructor

```typescript
const xamanAdapter = new XamanAdapter(options?: XamanAdapterOptions);
```

**Options**:

```typescript
interface XamanAdapterOptions {
  apiKey?: string; // Xumm API key (required for actual usage)
  onQRCode?: (uri: string) => void; // Callback when QR code is available
  onDeepLink?: (uri: string) => string; // Transform deep links (mobile)
  returnUrl?: {
    app?: string; // URL or deep link opened from the Xaman app
    web?: string; // URL opened from Xaman's browser flow
  };
  maxLastLedgerSequenceExtension?: number; // Max increase to a supplied LastLedgerSequence in sign() results (default: 50; 0 = exact)
}
```

#### Example Usage

```typescript
import { WalletManager, XamanAdapter } from 'xrpl-connect';

const xamanAdapter = new XamanAdapter({
  apiKey: process.env.XUMM_API_KEY,
  returnUrl: {
    app: 'myapp://wallet',
    web: 'https://example.com/wallet',
  },
  onQRCode: (uri) => {
    console.log('QR Code URI:', uri);
    // Display QR code to user
    showQRCode(uri);
  },
});

const walletManager = new WalletManager({
  adapters: [xamanAdapter],
});

const account = await walletManager.connect('xaman');
```

Return URLs provide navigation after Xaman resolves a signing request; keep application
state recoverable instead of treating navigation as the signing result. When using the
adapter directly, `xamanAdapter.connect()` can override `returnUrl` for that session.

#### Implementation Details

- **isAvailable()**: Always returns `true`
- **connect()**: Opens Xaman's OAuth sign-in window and uses the authorization code flow with PKCE (S256); only the callback of a sign-in started in this browser completes, so a link carrying another account's credentials never signs the visitor in. The token exchange needs `https://oauth2.xumm.app` in a CSP `connect-src`. Sessions saved under the legacy `XummPkceJwt` key are not restored; affected users sign in once more.
- **sign()**: The signed result may raise a supplied absolute `LastLedgerSequence` by at most `maxLastLedgerSequenceExtension` ledgers; this does not apply to `signAndSubmit()`, multisigning, Batch, or an omitted `LastLedgerSequence`
- **Networks**: Verifies the authorized session's live network against any explicit request
- **Metadata**: Includes Xaman branding and official URL
- **Event Handling**: Emits `connect`, `disconnect`, `accountChanged` events

---

### 2. Crossmark Adapter

**Workspace package**: `@xrpl-connect/adapter-crossmark`

**Export**: `CrossmarkAdapter`

**File Location**: `packages/adapters/crossmark/src/index.ts`

#### Overview

Crossmark is a browser extension adapter. It uses injected provider APIs and message passing to communicate with the extension.

#### Features

- ✅ Browser extension-based
- ✅ Available only if extension is installed
- ✅ No OAuth required
- ✅ Automatic account detection
- ✅ Authoritative active-network reporting

#### Constructor

```typescript
const crossmarkAdapter = new CrossmarkAdapter(options?: CrossmarkAdapterOptions);
```

**Options**:

```typescript
interface CrossmarkAdapterOptions {
  // Currently no specific configuration needed
}
```

#### Example Usage

```typescript
import { CrossmarkAdapter, WalletManager } from 'xrpl-connect';

const crossmarkAdapter = new CrossmarkAdapter();

const walletManager = new WalletManager({
  adapters: [crossmarkAdapter],
});

// Check if available before connecting
const available = await crossmarkAdapter.isAvailable();
if (available) {
  const account = await walletManager.connect('crossmark');
}
```

#### Implementation Details

- **isAvailable()**: Checks if `window.crossmark` (injected by extension) exists
- **connect()**: Requests authorization, then queries and returns Crossmark's active network
- **sign()**: Uses extension's `signAndWait` method to return signed blob
- **signAndSubmit()**: Uses extension's `signAndSubmitAndWait` method
- **signMessage()**: Unsupported; Crossmark exposes a sign-in challenge, not a documented arbitrary-message protocol
- **Event Handling**: Listens to extension-emitted events

---

### 3. GemWallet Adapter

**Workspace package**: `@xrpl-connect/adapter-gemwallet`

**Export**: `GemWalletAdapter`

**File Location**: `packages/adapters/gemwallet/src/index.ts`

#### Overview

GemWallet is another browser extension adapter, specifically for GemWallet users.

#### Features

- ✅ Browser extension-based
- ✅ Available only if extension is installed
- ✅ Automatic account detection
- ✅ Support for GemWallet-specific features

#### Constructor

```typescript
const gemwalletAdapter = new GemWalletAdapter(options?: GemWalletAdapterOptions);
```

**Options**:

```typescript
interface GemWalletAdapterOptions {
  // Configuration as needed for GemWallet
}
```

#### Example Usage

```typescript
import { GemWalletAdapter, WalletManager } from 'xrpl-connect';

const gemwalletAdapter = new GemWalletAdapter();

const walletManager = new WalletManager({
  adapters: [gemwalletAdapter],
});

const account = await walletManager.connect('gemwallet');
```

GemWallet's active network is queried during connection. An explicit request must match it;
an omitted request uses the wallet-reported network without assigning a default label.

---

### 4. WalletConnect Adapter

**Workspace package**: `@xrpl-connect/adapter-walletconnect`

**Export**: `WalletConnectAdapter`

**File Location**: `packages/adapters/walletconnect/src/index.ts`

#### Overview

WalletConnect is a multi-wallet connection protocol supporting dozens of mobile and desktop wallets via QR code scanning.

#### Features

- ✅ Multi-wallet support (40+ wallets)
- ✅ QR code-based pairing
- ✅ Mobile-first design
- ✅ Pre-initialization for faster loading
- ✅ Supports XRPL mainnet, testnet, devnet, and wallet-supported numeric custom XRPL chains

#### Constructor

```typescript
const wcAdapter = new WalletConnectAdapter(options?: WalletConnectAdapterOptions);
```

**Options**:

```typescript
interface WalletConnectAdapterOptions {
  projectId?: string; // WalletConnect/Reown project ID
  metadata?: SignClientTypes.Metadata; // App metadata shown in the wallet
  onQRCode?: (uri: string) => void; // Callback when QR code is generated
  onDeepLink?: (uri: string) => string; // Transform URI for deep linking

  // Modal options
  useModal?: boolean; // Use the WalletConnect modal instead of a custom QR (default: false)
  modalMode?: 'mobile-only' | 'always' | 'never'; // When to show the modal (default: 'mobile-only')
  themeMode?: 'dark' | 'light'; // Modal theme (default: 'dark')
}
```

`projectId` is optional in the constructor because `connect()` options can supply it, but
one of the two is required: connecting without it fails with `CONFIGURATION_REQUIRED`, and
`preInitialize()` does nothing without a constructor `projectId`.

#### Example Usage

```typescript
import { WalletConnectAdapter, WalletManager } from 'xrpl-connect';

const wcAdapter = new WalletConnectAdapter({
  projectId: 'your-walletconnect-project-id',
  onQRCode: (uri) => {
    console.log('Scan this QR code:', uri);
  },
});

const walletManager = new WalletManager({
  adapters: [wcAdapter],
});

const account = await walletManager.connect('walletconnect');
```

#### Special Method: Pre-initialization

For improved user experience, pre-initialize WalletConnect before the user interacts with it:

```typescript
// Initialize during app load, not on first user click
await wcAdapter.preInitialize('mainnet');
```

This eagerly initializes the WalletConnect infrastructure, reducing latency when the user first clicks "Connect".

#### Implementation Details

- **isAvailable()**: Always returns `true` (QR codes are always accessible)
- **connect()**: Generates QR code and waits for wallet connection
- **Multi-wallet**: Shows wallet selection after QR scan
- **Namespace**: Uses `xrpl` namespace for XRPL networks
- **Validation**: Accepts only a valid XRPL classic address whose CAIP-10 chain matches the requested network; invalid approved sessions are disconnected
- **sign() / signAndSubmit()**: Send the transaction in canonical codec form (a Payment's `DeliverMax` becomes `Amount`) and verify the wallet's result before returning it: single-signed by the connected account on the requested network, every requested field preserved, and a reported hash that matches the signed blob (`signAndSubmit()` requires one). The result carries the verified `tx_blob`, its `hash`, and `tx_json` decoded from that blob. A `signAndSubmit()` result that fails verification may already have been broadcast, so its error carries `transactionHash` when the returned transaction could be serialized; check the ledger before retrying
- **Multisigning**: Requests with `SigningPubKey: ''` or `Signers` reject with `UNSUPPORTED_METHOD`
- **signMessage()**: Throws `UNSUPPORTED_METHOD`

---

### 5. Xyra Adapter

**Workspace package**: `@xrpl-connect/adapter-xyra`

**Export**: `XyraAdapter`

**File Location**: `packages/adapters/xyra/src/index.ts`

#### Overview

Xyra is a browser-native popup-based wallet adapter. It uses the `@xyrawallet/sdk` to open secure popup windows for account selection and transaction signing, communicating back to the parent page via `postMessage`. No browser extensions, app downloads, or API keys are required.

#### Features

- ✅ Browser-native popup-based signing
- ✅ Always available (no extension or app required)
- ✅ No OAuth or API key required
- ✅ XRPL mainnet and testnet networks support
- ✅ Origin verification displayed to user before approval
- ✅ Message signing for authentication and proof of ownership
- ✅ Client-side encryption — private keys never leave the wallet popup

#### Constructor

```typescript
const xyraAdapter = new XyraAdapter(options?: XyraAdapterOptions);
```

**Options**:

```typescript
interface XyraAdapterOptions {
  walletUrl?: string; // Custom wallet URL (default: 'https://wallet.xyra.now')
  timeout?: number; // Popup timeout in ms (default: 300000 / 5 minutes)
  popupWidth?: number; // Connect popup width (default: 420)
  popupHeight?: number; // Connect popup height (default: 720)
  signPopupHeight?: number; // Sign popup height (default: 640)
}
```

#### Example Usage

```typescript
import { WalletManager, XyraAdapter } from 'xrpl-connect';

const xyraAdapter = new XyraAdapter();

const walletManager = new WalletManager({
  adapters: [xyraAdapter],
  network: 'testnet',
});

// Xyra is always available — no availability check needed
const account = await walletManager.connect('xyra');
console.log('Connected:', account.address);
```

#### Implementation Details

- **isAvailable()**: Always returns `true` in browser environments (web-based wallet, no extension dependency)
- **connect()**: Opens a popup at `wallet.xyra.now/connect`; omitted requests select testnet, and the returned wallet network is verified before account state is stored
- **sign()**: Opens a popup at `wallet.xyra.now/sign` showing full transaction details and requesting origin; does not submit to the transaction to the network.
  **signAndSubmit()**: Opens a popup at `wallet.xyra.now/sign` showing full transaction details and requesting origin; submit the transaction to the network.
- **signMessage()**: Opens a popup at `wallet.xyra.now/sign-message` for arbitrary message signing (authentication, proof of ownership)
- **Network mapping**: Translates between xrpl-connect network IDs (`mainnet`, `testnet`, `devnet`) and Xyra network strings (`xrpl-mainnet`, `xrpl-testnet`, `xrpl-devnet`)
- **Rejections**: Closing the popup and pressing the wallet's Reject button both reject with `CONNECTION_REJECTED` or `SIGN_REJECTED`
- **Batch (XLS-56)**: When the connected account co-signs a Batch as an inner signer, `sign()` returns `{ hash: '', role: 'batchSigner', signedBatchTx, tx_json }` with the account's `BatchSigners` entry added, for the outer account to assemble; `signAndSubmit()` rejects with `SIGN_FAILED` because nothing can be submitted
- **Event Handling**: Emits standard `connect`, `disconnect`, and `error` events; no persistent wallet-side listeners since Xyra is stateless

---

### 6. Otsu Adapter

**Workspace package**: `@xrpl-connect/adapter-otsu`

**Export**: `OtsuAdapter`

**File Location**: `packages/adapters/otsu/src/index.ts`

#### Overview

Otsu is an MV3 browser extension wallet for XRPL that supports mainnet, testnet, and devnet. It injects a provider at `window.xrpl` with `isOtsu=true` and communicates with dApps via postMessage-based content script bridging.

#### Features

- Browser extension-based (Chrome + Firefox)
- Available only if extension is installed
- Granular dApp permission scopes (read, sign, submit, switchNetwork)
- Transaction simulation and risk scanning before user approval
- Account and network change event forwarding
- Message signing for authentication

Otsu's live `getNetwork()` response is required during connection. The adapter fails closed
if that query fails and never substitutes the requested network or mainnet.

#### Constructor

```typescript
const otsuAdapter = new OtsuAdapter();
```

#### Example Usage

```typescript
import { OtsuAdapter, WalletManager } from 'xrpl-connect';

const otsuAdapter = new OtsuAdapter();

const walletManager = new WalletManager({
  adapters: [otsuAdapter],
  network: 'testnet',
});

const available = await otsuAdapter.isAvailable();
if (available) {
  const account = await walletManager.connect('otsu');
  console.log('Connected:', account.address);
}
```

#### Implementation Details

- **isAvailable()**: Returns `true` only when the extension has injected
  `window.xrpl?.isOtsu === true`. The adapter does not cache this check, so a
  provider injected later is detected by the next call.
- **connect()**: Requests connection with full permission scopes; opens extension notification popup for user approval
- **sign()**: Uses extension's `signTransaction` method with transaction simulation
- **signAndSubmit()**: Uses extension's `signAndSubmit` method
- **signMessage()**: Signs arbitrary messages for authentication
- **Event Handling**: Forwards `accountChanged`, `networkChanged`, and `disconnected` events from the extension provider

---

### 7. Ledger Adapter

**Workspace package**: `@xrpl-connect/adapter-ledger`

**Export**: `LedgerAdapter`

#### Overview

Connects Ledger hardware wallets through WebHID or WebUSB. The adapter supports configurable BIP44 account paths, device-state reporting, single-signature transactions, and signer-bound parallel multisign contributions.

```typescript
import { LedgerAdapter, LedgerDeviceState } from 'xrpl-connect';

const ledger = new LedgerAdapter({ accountIndex: 0, preferWebHID: true });
const state = await ledger.getDeviceState();

if (state === LedgerDeviceState.READY) {
  await walletManager.connect('ledger');
}
```

Ledger access requires HTTPS (localhost is allowed), a compatible Chromium browser, a user gesture, and the XRP app open on an unlocked device. `LedgerAdapterOptions`, `LedgerConnectOptions`, `LedgerDeviceState`, and `LEDGER_STATE_MESSAGES` are public exports.

Ledger supports transaction signing but not arbitrary message signing; the XRP
application's transaction parser is not a general-purpose message-signing API.

For multisigning, prepare one identical transaction for every signer with an
explicit source `Account`, `Fee`, `Sequence`, and `SigningPubKey: ''`, then call
`sign()` on each wallet. Ledger never autofills multisign input independently.
Every result contains one verified `Signers` entry and no top-level
`TxnSignature`; combine the contribution blobs with `xrpl.multisign()` and submit
the combined blob separately. Incomplete or already-signed inputs are rejected,
and `signAndSubmit()` does not accept multisign input.

---

### 8. MetaMask Snap Adapter

**Workspace package**: `@xrpl-connect/adapter-metamask-snap`

**Export**: `MetaMaskSnapAdapter`

#### Overview

Brings XRPL support to MetaMask via the [`xrpl-snap`](https://snaps.metamask.io/snap/npm/xrpl-snap/) MetaMask Snap. The snap runs sandboxed inside MetaMask; the adapter talks to it through the standard provider RPC (`wallet_requestSnaps` to install/connect, `wallet_invokeSnap` for XRPL operations), so it needs **no `xrpl-snap` npm dependency**.

#### Features

- ✅ Uses the user's existing MetaMask install (no separate wallet)
- ✅ Available only when MetaMask + Snaps are present
- ✅ Sign, sign-and-submit, and message signing
- ✅ Network switching via the snap

#### Constructor

```typescript
const metaMaskSnapAdapter = new MetaMaskSnapAdapter(options?: MetaMaskSnapAdapterOptions);
```

```typescript
interface MetaMaskSnapAdapterOptions {
  snapId?: string; // defaults to 'npm:xrpl-snap'
  snapVersion?: string; // semver range MetaMask must install; defaults to '^1.0.3' for the default snapId, none for a custom one
}
```

#### Example Usage

```typescript
import { MetaMaskSnapAdapter } from 'xrpl-connect'; // also available as Adapters.MetaMaskSnap

const metaMaskSnapAdapter = new MetaMaskSnapAdapter();
```

#### Implementation Details

- **isAvailable()**: Discovers MetaMask only through EIP-6963 announcements with the exact identifiers `io.metamask` or `io.metamask.flask` (preferred in that order), and returns `true` only when that provider identifies as MetaMask and `wallet_getSnaps` succeeds. `window.ethereum` is never used, because other wallets also set `isMetaMask`.
- **connect()**: Installs/connects the snap within the `snapVersion` range (`wallet_requestSnaps`; MetaMask refuses a release outside it), switches network, then reads the account via `xrpl_getAccount`.
- **sign() / signAndSubmit() / signMessage()**: Invoke the snap's `xrpl_sign`, `xrpl_signAndSubmit`, `xrpl_signMessage` methods.

### 9. GHOSTSIG Adapter

**Workspace package**: `@xrpl-connect/adapter-ghostsig`

**Export**: `GhostsigAdapter`

#### Overview

Signs with [GHOSTSIG](https://ghostsig.dev), a hosted passkey wallet. The wallet opens in a popup on ghostsig.dev and talks to the app over `postMessage`, pinned to that origin. A passkey's PRF output is expanded into an ed25519 key for one signature and zeroed, and the signing digest is the WebAuthn challenge, so one passkey prompt approves one transaction. The adapter has no dependency beyond `@xrpl-connect/core`.

#### Features

- ✅ Nothing to install: a popup and a passkey
- ✅ Sign and sign-and-submit, with the wallet filling in a missing Sequence, Fee or LastLedgerSequence
- ✅ Session restore without a popup; the next signature proves control
- ❌ Message signing (GHOSTSIG signs transactions only)

#### Constructor

```typescript
const ghostsigAdapter = new GhostsigAdapter(options?: GhostsigAdapterOptions);
```

```typescript
interface GhostsigAdapterOptions {
  url?: string; // the wallet page, defaults to https://ghostsig.dev/?connect
  timeoutMs?: number; // how long one request may wait for the user, defaults to 60000
}
```

#### Example Usage

```typescript
import { GhostsigAdapter } from 'xrpl-connect'; // also available as Adapters.Ghostsig

const ghostsigAdapter = new GhostsigAdapter();
```

#### Implementation Details

- **isAvailable()**: `true` wherever the browser can open a popup.
- **connect()**: Opens the popup; the user signs in with a passkey and approves sharing the account. A stored account restores without a popup.
- **sign() / signAndSubmit()**: One request per signature; the popup shows the transaction and the requesting origin. A submission the ledger refused is `SIGN_FAILED`, with the result code in the message.
- **signMessage()**: Throws `UNSUPPORTED_METHOD`.

---

## Creating a Custom Adapter

To add support for a new wallet, create a class that implements the `WalletAdapter` interface.

### Step-by-Step Guide

#### 1. Create Adapter File

Create a new directory under `packages/adapters/`:

```
packages/adapters/your-wallet/
├── src/
│   ├── index.ts          # Main adapter export
│   ├── types.ts          # Type definitions
│   └── utils.ts          # Helper functions
├── package.json
├── tsconfig.json
└── README.md
```

#### 2. Implement the WalletAdapter Interface

**File**: `packages/adapters/your-wallet/src/index.ts`

```typescript
import {
  WalletAdapter,
  AccountInfo,
  NetworkInfo,
  SignedTransaction,
  SubmittedTransaction,
  SignedMessage,
  SupportsFetchAccount,
  WalletError,
  WalletErrorCode,
  decodeMessage,
} from '@xrpl-connect/core';

export class YourWalletAdapter implements WalletAdapter, SupportsFetchAccount {
  readonly id = 'your-wallet-id';
  readonly name = 'Your Wallet';
  readonly icon = 'https://...'; // URL or base64
  readonly url = 'https://your-wallet.com';

  private account: AccountInfo | null = null;
  private network: NetworkInfo | null = null;

  // ==================== Metadata ====================

  async isAvailable(): Promise<boolean> {
    // Check if wallet is accessible
    // For extension: check if window.yourWallet exists
    // For OAuth: always return true
    return typeof window !== 'undefined' && 'yourWallet' in window;
  }

  // ==================== Connection ====================

  async connect(options?: any): Promise<AccountInfo> {
    try {
      if (!(await this.isAvailable())) {
        throw new WalletError(WalletErrorCode.WALLET_NOT_AVAILABLE, 'Your Wallet is not available');
      }

      // Implement wallet-specific connection logic
      // For extensions: call window.yourWallet.connect()
      // For OAuth: redirect to authorization endpoint

      const result = await this.connectToWallet(options);

      // Store account and network info
      this.account = {
        address: result.address,
        publicKey: result.publicKey,
        network: await this.getNetwork(),
      };

      // Emit event
      this.emit('connect', this.account);

      return this.account;
    } catch (error) {
      // Convert wallet errors to WalletError
      throw this.handleError(error, 'Connection failed');
    }
  }

  async disconnect(): Promise<void> {
    try {
      // Clean up connection
      await this.disconnectFromWallet();

      this.account = null;
      this.emit('disconnect');
    } catch (error) {
      throw this.handleError(error, 'Disconnection failed');
    }
  }

  // ==================== Account & Network ====================

  async getAccount(): Promise<AccountInfo | null> {
    return this.account;
  }

  async fetchAccount(): Promise<AccountInfo | null> {
    if (!this.account) {
      return null;
    }

    try {
      // Verify account is still connected
      const currentAccount = await this.fetchCurrentAccount();

      if (currentAccount.address !== this.account.address) {
        // Account changed
        this.account = {
          ...this.account,
          address: currentAccount.address,
          publicKey: currentAccount.publicKey,
        };
        this.emit('accountChanged', this.account);
      }

      return this.account;
    } catch (error) {
      throw this.handleError(error, 'Account refresh failed');
    }
  }

  async getNetwork(): Promise<NetworkInfo> {
    if (this.network) {
      return this.network;
    }

    // Fetch current network from wallet
    const network = await this.fetchNetworkInfo();
    this.network = network;
    return network;
  }

  // ==================== Signing ====================

  async sign(transaction: any): Promise<SignedTransaction> {
    if (!this.account) {
      throw new WalletError(WalletErrorCode.NOT_CONNECTED, 'Not connected');
    }

    try {
      const signedTx = await this.signTransaction(transaction);

      return {
        hash: '',
        tx_blob: signedTx.tx_blob,
      };
    } catch (error) {
      throw this.handleError(error, 'Signing failed');
    }
  }

  async signAndSubmit(transaction: any): Promise<SubmittedTransaction> {
    if (!this.account) {
      throw new WalletError(WalletErrorCode.NOT_CONNECTED, 'Not connected');
    }

    try {
      const signedTx = await this.signTransaction(transaction);
      const submitResult = await this.submitTransaction(signedTx);

      return {
        hash: submitResult.hash,
        id: submitResult.id,
      };
    } catch (error) {
      throw this.handleError(error, 'Signing failed');
    }
  }

  async signMessage(message: string | Uint8Array): Promise<SignedMessage> {
    if (!this.account) {
      throw new WalletError(WalletErrorCode.NOT_CONNECTED, 'Not connected');
    }

    try {
      // Exact UTF-8 text; invalid bytes throw INVALID_MESSAGE instead of signing altered text
      const messageStr = decodeMessage(message);

      const signed = await this.signMessageWithWallet(messageStr);

      return {
        message: messageStr,
        signature: signed.signature,
        publicKey: signed.publicKey,
      };
    } catch (error) {
      throw this.handleError(error, 'Message signing failed');
    }
  }

  // ==================== Events ====================

  private listeners: Map<string, Set<Function>> = new Map();

  on(event: string, callback: Function): void {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set());
    }
    this.listeners.get(event)!.add(callback);
  }

  off(event: string, callback: Function): void {
    if (this.listeners.has(event)) {
      this.listeners.get(event)!.delete(callback);
    }
  }

  private emit(event: string, data?: unknown): void {
    if (this.listeners.has(event)) {
      this.listeners.get(event)!.forEach((callback) => callback(data));
    }
  }

  // ==================== Private Helper Methods ====================

  private async connectToWallet(options: any): Promise<any> {
    // Implement wallet-specific connection
    // This is where you call the actual wallet API
    throw new Error('Implement connectToWallet');
  }

  private async disconnectFromWallet(): Promise<void> {
    // Implement wallet-specific disconnection
    throw new Error('Implement disconnectFromWallet');
  }

  private async fetchCurrentAccount(): Promise<any> {
    // Get current account from wallet
    throw new Error('Implement fetchCurrentAccount');
  }

  private async fetchNetworkInfo(): Promise<NetworkInfo> {
    // Get network info from wallet
    throw new Error('Implement fetchNetworkInfo');
  }

  private async signTransaction(transaction: any): Promise<any> {
    // Call wallet to sign transaction
    throw new Error('Implement signTransaction');
  }

  private async submitTransaction(signedTx: any): Promise<any> {
    // Submit transaction to network
    throw new Error('Implement submitTransaction');
  }

  private async signMessageWithWallet(message: string): Promise<any> {
    // Call wallet to sign message
    throw new Error('Implement signMessageWithWallet');
  }

  private handleError(error: any, context: string): WalletError {
    if (error instanceof WalletError) {
      return error;
    }

    // Map wallet-specific errors to WalletError codes
    const message = error?.message || 'Unknown error';
    let code = WalletErrorCode.UNKNOWN_ERROR;

    if (message.includes('user rejected')) {
      code = WalletErrorCode.SIGN_REJECTED;
    } else if (message.includes('not connected')) {
      code = WalletErrorCode.NOT_CONNECTED;
    }

    return new WalletError(
      code,
      `${context}: ${message}`,
      error instanceof Error ? error : undefined
    );
  }
}
```

#### 3. Create Package.json

**File**: `packages/adapters/your-wallet/package.json`

```json
{
  "name": "@xrpl-connect/adapter-your-wallet",
  "version": "0.1.0",
  "description": "Your Wallet adapter for XRPL Connect",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "import": "./dist/index.js",
      "types": "./dist/index.d.ts"
    }
  },
  "files": ["dist"],
  "scripts": {
    "build": "vp pack",
    "dev": "vp pack --watch"
  },
  "dependencies": {
    "@xrpl-connect/core": "workspace:*"
  },
  "peerDependencies": {
    "xrpl": "^3.0.0 || ^4.0.0 || ^5.0.0"
  }
}
```

#### 4. Export the adapter package

Export the implementation and its public option types from the adapter package's own `src/index.ts`:

```typescript
export { YourWalletAdapter } from './your-wallet-adapter';
export type { YourWalletAdapterOptions } from './types';
```

If the adapter belongs in this repository's umbrella package, also add its workspace dependency and re-export to `packages/xrpl-connect/package.json` and `packages/xrpl-connect/src/index.ts`. Add the constructor to the `Adapters` object there when it should have a convenience name.

#### 5. Register in WalletManager

Users can now use your adapter:

```typescript
import { YourWalletAdapter } from '@your-scope/xrpl-adapter-your-wallet';
import { WalletManager } from 'xrpl-connect';

const walletManager = new WalletManager({
  adapters: [new YourWalletAdapter()],
});

const account = await walletManager.connect('your-wallet-id');
```

---

## Error Handling in Adapters

Always convert wallet-specific errors to `WalletError` with appropriate error codes:

```typescript
async connect(options?: any): Promise<AccountInfo> {
  try {
    // Connect logic
    return account;
  } catch (error) {
    // Map specific errors
    if (error.code === 'USER_REJECTED') {
      throw new WalletError(
        WalletErrorCode.CONNECTION_REJECTED,
        'Connection rejected by user',
        error
      );
    }

    if (error.code === 'NOT_INSTALLED') {
      throw new WalletError(
        WalletErrorCode.WALLET_NOT_INSTALLED,
        'Wallet extension not found',
        error
      );
    }

    // Generic error: keep the wallet's error as originalError
    throw new WalletError(
      WalletErrorCode.CONNECTION_FAILED,
      `Connection failed: ${error.message}`,
      error
    );
  }
}
```

---

## Testing Adapters

### Unit Testing Pattern

```typescript
import { describe, it, expect, beforeEach, vi } from 'vite-plus/test';
import { YourWalletAdapter } from './index';
import { WalletErrorCode } from '@xrpl-connect/core';

describe('YourWalletAdapter', () => {
  let adapter: YourWalletAdapter;

  beforeEach(() => {
    adapter = new YourWalletAdapter();
  });

  describe('isAvailable', () => {
    it('should return false if wallet is not available', async () => {
      const available = await adapter.isAvailable();
      expect(available).toBe(false); // Assuming not in test environment
    });
  });

  describe('connect', () => {
    it('should throw if wallet is not available', async () => {
      await expect(adapter.connect()).rejects.toThrow('not available');
    });
  });

  describe('signMessage', () => {
    it('should throw if not connected', async () => {
      await expect(adapter.signMessage('test')).rejects.toMatchObject({
        code: WalletErrorCode.NOT_CONNECTED,
      });
    });
  });

  describe('events', () => {
    it('should emit connect event', async () => {
      const onConnect = vi.fn();
      adapter.on('connect', onConnect);

      // Stub the wallet so connect() succeeds, then trigger the connection
      const account = await adapter.connect();

      expect(onConnect).toHaveBeenCalledWith(account);
    });
  });
});
```

---

## Adapter Directory Structure

```
packages/adapters/
├── crossmark/                # Crossmark extension adapter
├── gemwallet/                # GemWallet extension adapter
├── ondex/                    # Ondex extension and WalletConnect mobile adapter
├── ghostsig/                 # GHOSTSIG passkey popup adapter
├── ledger/                   # Ledger hardware adapter
├── metamask-snap/            # MetaMask Snap adapter
├── otsu/                     # Otsu extension adapter
├── walletconnect/            # WalletConnect adapter
├── xaman/                    # Xaman adapter
└── xyra/                     # Xyra web-wallet adapter
```

Each directory is an independent package with its own `src/index.ts`. The umbrella export point is `packages/xrpl-connect/src/index.ts`.

---

## Common Patterns

### Browser Extension Adapters

```typescript
// Check for injected provider
async isAvailable(): Promise<boolean> {
  return typeof window !== 'undefined' && 'extensionName' in window;
}

// Listen to extension events
private setupExtensionListeners(): void {
  if (window.extensionName) {
    window.extensionName.on('accountChanged', (account) => {
      this.emit('accountChanged', account);
    });
  }
}
```

### OAuth/API-Based Adapters

```typescript
// Always available if API endpoint is reachable
async isAvailable(): Promise<boolean> {
  return true; // OAuth doesn't require extension
}

// Redirect to authorization endpoint
async connect(options: any): Promise<AccountInfo> {
  const authUrl = `https://api.example.com/auth?...`;
  // OAuth flow handles redirect
}
```

### QR Code Adapters

```typescript
// Notify UI of QR code
private notifyQRCode(uri: string): void {
  if (this.options.onQRCode) {
    this.options.onQRCode(uri);
  }
}

// Wait for user to scan
private waitForScan(requestId: string): Promise<AccountInfo> {
  return new Promise((resolve, reject) => {
    // Poll or use websocket to wait for connection
  });
}
```

---

## Key Design Principles

1. **Implement the Full Interface**: All required methods must be implemented, even if some are no-ops for your wallet type.

2. **Consistent Error Handling**: Always throw `WalletError` with appropriate error codes.

3. **Event Emitter Pattern**: Use the event pattern for wallet state changes (`connect`, `disconnect`, `accountChanged`, `networkChanged`, `error`).

4. **Type Safety**: Export types for your adapter options so users get proper TypeScript support.

5. **Dependency Injection**: Don't hard-code configuration; accept options in the constructor.

6. **Resource Cleanup**: Properly clean up event listeners and connections in `disconnect()`.

7. **No Globals**: Don't rely on global state; encapsulate state in the adapter instance.

---

## Integration Checklist

When creating a new adapter:

- [ ] Implement all methods from `WalletAdapter` interface
- [ ] Handle all error cases with appropriate `WalletErrorCode`
- [ ] Implement event listeners for state changes
- [ ] Add type definitions for adapter-specific options
- [ ] Write unit tests
- [ ] Create package.json with proper exports
- [ ] Document adapter-specific behavior in README
- [ ] Export the package API from its own `src/index.ts`
- [ ] If bundled, add the package dependency, named exports, and `Adapters` entry to `packages/xrpl-connect`
- [ ] Test integration with `WalletManager`
- [ ] Test with the UI component in `@xrpl-connect/ui`
