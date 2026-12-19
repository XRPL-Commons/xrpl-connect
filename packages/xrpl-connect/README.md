# xrpl-connect - Code Documentation

## Overview

`xrpl-connect` (the umbrella package) bundles all the XRPL Connect functionality into a single entry point. Instead of importing from multiple packages, developers can import everything they need from a single `xrpl-connect` module.

**Key Responsibility**: Provide a simplified developer experience by re-exporting core functionality, UI components, and all adapters in one convenient location.

---

## What This Package Does

This package acts as a facade or umbrella package that:

1. **Re-exports core functionality** from `@xrpl-connect/core`
2. **Re-exports UI components** from `@xrpl-connect/ui`
3. **Re-exports all wallet adapters** from `@xrpl-connect/adapter-*` packages
4. **Provides a convenience `Adapters` object** for easier access

This eliminates the need to juggle multiple imports in your application code.

The `@xrpl-connect/*` packages are workspace packages that are not published to
npm. `xrpl-connect` is the published entry point, so applications import from it.

---

## Package Structure

```
packages/xrpl-connect/
├── src/
│   ├── index.ts              # Central export point
│   ├── index.browser.ts      # Browser entry (forwards index.ts)
│   └── adapters.ts           # Adapters, ADAPTER_DESCRIPTORS, createAdapters
├── scripts/                  # Type bundling, publish preparation, release checks
├── tests/publish/            # Packed-consumer runtime and type fixtures
├── package.json
├── tsconfig.json
├── vite.config.ts
└── README.md                 # This file
```

### Main Export File

**Location**: `src/index.ts`

This file contains all the re-exports that make up the public API:

```typescript
export * from '@xrpl-connect/core';
export * from '@xrpl-connect/ui';
export * from '@xrpl-connect/adapter-xaman';
export * from '@xrpl-connect/adapter-crossmark';
export * from '@xrpl-connect/adapter-gemwallet';
export * from '@xrpl-connect/adapter-walletconnect';
export * from '@xrpl-connect/adapter-ledger';
export * from '@xrpl-connect/adapter-xyra';
export * from '@xrpl-connect/adapter-ghostsig';
export * from '@xrpl-connect/adapter-ondex';
export * from '@xrpl-connect/adapter-otsu';
export * from '@xrpl-connect/adapter-metamask-snap';
export * from './adapters';
```

---

## Single Entry Point Usage

Instead of multiple imports, developers use just one:

### ❌ Without This Package

Multiple imports scattered throughout:

```typescript
import { WalletManager, STANDARD_NETWORKS } from '@xrpl-connect/core';
import { WalletConnectorElement } from '@xrpl-connect/ui';
import { XamanAdapter } from '@xrpl-connect/adapter-xaman';
import { CrossmarkAdapter } from '@xrpl-connect/adapter-crossmark';
import { GemWalletAdapter } from '@xrpl-connect/adapter-gemwallet';
import { WalletConnectAdapter } from '@xrpl-connect/adapter-walletconnect';
import { XyraAdapter } from '@xrpl-connect/adapter-xyra';
```

### ✅ With This Package

Single, clean import:

```typescript
import {
  WalletManager,
  STANDARD_NETWORKS,
  WalletConnectorElement,
  XamanAdapter,
  CrossmarkAdapter,
  GemWalletAdapter,
  WalletConnectAdapter,
  LedgerAdapter,
  XyraAdapter,
  GhostsigAdapter,
  OtsuAdapter,
  MetaMaskSnapAdapter,
  Adapters,
} from 'xrpl-connect';
```

---

## Complete API Reference

Everything exported from `xrpl-connect` comes from its dependencies:

### From @xrpl-connect/core

```typescript
export {
  // Classes
  WalletManager, // includes the networkMismatch and defaultNetwork getters
  WalletError,
  Storage,
  LocalStorageAdapter,
  MemoryStorageAdapter,
  Logger,

  // Types
  WalletAdapter,
  WalletId,
  WalletIdentifier,
  AccountInfo,
  NetworkInfo,
  NetworkConfig,
  StandardNetworkId,
  SubmittableTransaction,
  Transaction, // Deprecated alias for SubmittableTransaction
  SignedTransaction,
  ManagedSignedTransaction,
  SubmittedTransaction,
  SignedMessage,
  ManagedSignedMessage,
  WalletCapabilities,
  SupportsPreInitialize,
  SupportsDeepLink,
  SupportsFetchAccount,
  SupportsReconnectOptions,
  SupportsPendingConnection,
  WalletEvent,
  WalletAdapterEvent,
  ConnectOptions,
  ConnectOptionsFor,
  WalletConnectionOptionsById,
  ReconnectOptions,
  WalletManagerOptions,
  LoggerOptions,
  LoggerInstance,
  LogLevel,
  StorageAdapter,
  StorageOptions,
  StoredState,
  StoredStateEnvelope,
  StoredStateMigration,
  PendingConnection, // a redirect login recorded with its requested network

  // Login methods, authentication prompts, and transaction reviews
  WalletLoginMethod,
  WalletAuthField,
  WalletAuthPrompt,
  WalletTransactionReview,
  WalletTransactionReviewDetail,

  // Enums
  WalletErrorCode,
  WalletErrorCategory,

  // Constants
  STANDARD_NETWORKS,
  STANDARD_WALLET_IDS,
  CAPABILITY_DEFAULTS,
  STORED_STATE_VERSION,
  STATE_MIGRATIONS,
  TIME,

  // Capability and configuration helpers
  adapterSupports,
  supportsPreInitialize,
  supportsDeepLink,
  supportsFetchAccount,
  supportsReconnectOptions,
  supportsPendingConnection,
  getMissingAdapterConfiguration,
  isAdapterConfigured,

  // Error, logging, network, and runtime helpers
  createWalletError,
  isWalletError,
  getErrorMessage,
  getWalletErrorCategory,
  createLogger,
  configureLogger,
  isLoggerInstance,
  isStandardNetworkId,
  resolveNetwork,
  isMobile,
  withTimeout,

  // Message and signed-transaction verification helpers for adapters
  decodeMessage,
  canonicalizeTransaction,
  assertSignedTransaction,
  assertRequestedTransaction,
  SignedTransactionExpectation,
  RequestedTransactionPolicy,
};
```

See the [core package documentation](../core/README.md) for the
`networkMismatch` getter, login and authentication prompt types, and the
verification helpers.

### From @xrpl-connect/ui

```typescript
export * from '@xrpl-connect/ui';
```

### From Adapter Packages

```typescript
export {
  // Adapters
  XamanAdapter,
  CrossmarkAdapter,
  GemWalletAdapter,
  WalletConnectAdapter,
  LedgerAdapter,
  XyraAdapter,
  GhostsigAdapter,
  OtsuAdapter,
  MetaMaskSnapAdapter,

  // Types
  XamanAdapterOptions,
  XamanConnectOptions,
  CrossmarkAdapterOptions,
  GemWalletAdapterOptions,
  WalletConnectAdapterOptions,
  WalletConnectConnectOptions,
  LedgerAdapterOptions,
  LedgerConnectOptions,
  XyraAdapterOptions,
  XyraConnectOptions,
  GhostsigAdapterOptions,
  GhostsigConnectOptions,
  MetaMaskSnapAdapterOptions,

  // Enums, constants, and complete upstream APIs
  XRPLMethod, // from WalletConnect adapter
  LedgerDeviceState,
  LEDGER_STATE_MESSAGES,
  OTSU_NETWORK_MAP,
  XamanSDK,
  XamanOAuth2,
  CrossmarkSDK,
  GemWalletAPI,
};

export const Adapters = {
  Xaman: XamanAdapter,
  Crossmark: CrossmarkAdapter,
  GemWallet: GemWalletAdapter,
  WalletConnect: WalletConnectAdapter,
  Ledger: LedgerAdapter,
  Xyra: XyraAdapter,
  Ghostsig: GhostsigAdapter,
  Otsu: OtsuAdapter,
  MetaMaskSnap: MetaMaskSnapAdapter,
};

export { ADAPTER_DESCRIPTORS, createAdapters } from './adapters';
export type {
  AdapterAvailability,
  AdapterDescriptor,
  AdapterExportKey,
  PackagedAdapterOptions,
} from './adapters';
```

---

## Quick Start Examples

### Minimal Setup

```typescript
import { WalletManager, Adapters, STANDARD_NETWORKS } from 'xrpl-connect';

const walletManager = new WalletManager({
  adapters: [new Adapters.Xaman({ apiKey: 'YOUR_API_KEY' }), new Adapters.Crossmark()],
  network: STANDARD_NETWORKS.mainnet,
});

// Use wallet manager...
const account = await walletManager.connect('xaman', {
  apiKey: 'YOUR_API_KEY',
});
```

### With UI Component

```typescript
import { WalletManager, Adapters, STANDARD_NETWORKS } from 'xrpl-connect';

// Initialize wallet manager
const walletManager = new WalletManager({
  adapters: [
    new Adapters.Xaman({ apiKey: process.env.XUMM_API_KEY }),
    new Adapters.Crossmark(),
    new Adapters.WalletConnect({ projectId: process.env.WALLETCONNECT_ID }),
    new Adapters.GemWallet(),
    new Adapters.Ledger(),
    new Adapters.Xyra(),
    new Adapters.Ghostsig(),
    new Adapters.Otsu(),
    new Adapters.MetaMaskSnap(),
  ],
  network: STANDARD_NETWORKS.mainnet,
  autoConnect: true,
});

// Connect UI component
const connector = document.querySelector('xrpl-wallet-connector');
connector.setWalletManager(walletManager);

// Listen to events
connector.addEventListener('connected', (e) => {
  console.log('Connected to:', e.detail.walletId);
  console.log('Address:', walletManager.account.address);
  connector.close();
});

connector.addEventListener('error', (e) => {
  console.error('Connection failed:', e.detail.error.message);
});
```

### All Available Adapters

```typescript
import { WalletManager, Adapters } from 'xrpl-connect';

const walletManager = new WalletManager({
  adapters: [
    new Adapters.Xaman({
      apiKey: process.env.XUMM_API_KEY,
    }),
    new Adapters.Crossmark(),
    new Adapters.GemWallet(),
    new Adapters.WalletConnect({
      projectId: process.env.WALLETCONNECT_ID,
    }),
    new Adapters.Ledger(),
    new Adapters.Xyra(),
    new Adapters.Ghostsig(),
    new Adapters.Otsu(),
    new Adapters.MetaMaskSnap(),
  ],
});

// List all available wallets
const available = await walletManager.getAvailableWallets();
available.forEach((wallet) => {
  console.log(`${wallet.name} (${wallet.id})`);
});
```

---

## Use Cases for This Package

### 1. **Single File Bundle**

For simple applications, import everything from one place:

```typescript
// app.ts
import { WalletManager, Adapters } from 'xrpl-connect';

export const initializeWallet = () => {
  return new WalletManager({
    adapters: [new Adapters.Xaman({ apiKey: 'key' })],
  });
};
```

---

### 2. **Web Component Integration**

Include the web component easily:

```html
<!doctype html>
<html>
  <script type="module">
    import { WalletManager, Adapters } from 'xrpl-connect';

    const walletManager = new WalletManager({
      adapters: [new Adapters.Crossmark()],
    });

    document.querySelector('xrpl-wallet-connector').setWalletManager(walletManager);
  </script>

  <body>
    <xrpl-wallet-connector primary-wallet="crossmark"></xrpl-wallet-connector>
  </body>
</html>
```

---

### 3. **Framework Integration**

Works seamlessly in React, Vue, Angular, etc.:

```typescript
// React example
import { useEffect, useState } from 'react';
import { WalletManager, Adapters } from 'xrpl-connect';

export function useWalletConnect() {
  const [walletManager] = useState(
    () =>
      new WalletManager({
        adapters: [new Adapters.Xaman({ apiKey: 'YOUR_KEY' }), new Adapters.Crossmark()],
      })
  );

  return walletManager;
}
```

---

### 4. **TypeScript Projects**

Full TypeScript support with proper types:

```typescript
import {
  WalletManager,
  Adapters,
  AccountInfo,
  WalletError,
  WalletErrorCode,
  SignedTransaction,
} from 'xrpl-connect';

async function handleWalletConnection(): Promise<AccountInfo> {
  const walletManager = new WalletManager({
    adapters: [new Adapters.Xaman({ apiKey: 'key' })],
  });

  try {
    const account: AccountInfo = await walletManager.connect('xaman', {
      apiKey: 'key',
    });
    return account;
  } catch (error) {
    if (error instanceof WalletError) {
      switch (error.code) {
        case WalletErrorCode.CONNECTION_REJECTED:
          console.log('User rejected');
          break;
        // ... more cases
      }
    }
    throw error;
  }
}
```

---

## Package Dependencies

The meta-package depends on:

```json
{
  "dependencies": {
    "@xrpl-connect/core": "workspace:*",
    "@xrpl-connect/ui": "workspace:*",
    "@xrpl-connect/adapter-xaman": "workspace:*",
    "@xrpl-connect/adapter-crossmark": "workspace:*",
    "@xrpl-connect/adapter-gemwallet": "workspace:*",
    "@xrpl-connect/adapter-walletconnect": "workspace:*",
    "@xrpl-connect/adapter-ledger": "workspace:*",
    "@xrpl-connect/adapter-xyra": "workspace:*",
    "@xrpl-connect/adapter-ghostsig": "workspace:*",
    "@xrpl-connect/adapter-ondex": "workspace:*",
    "@xrpl-connect/adapter-otsu": "workspace:*",
    "@xrpl-connect/adapter-metamask-snap": "workspace:*"
  }
}
```

This is a monorepo structure where all packages are workspaces, so they're always in sync.

---

## File Organization

The main export consolidates code from multiple packages:

```
xrpl-connect (this package)
  ↓
  Exports from:
  ├── @xrpl-connect/core/
  │   ├── WalletManager
  │   ├── WalletError
  │   ├── Types (AccountInfo, NetworkInfo, etc.)
  │   └── Constants (STANDARD_NETWORKS)
  ├── @xrpl-connect/ui/
  │   └── WalletConnectorElement (web component)
  └── @xrpl-connect/adapter-*/
      ├── XamanAdapter
      ├── CrossmarkAdapter
      ├── GemWalletAdapter
      ├── WalletConnectAdapter
      ├── LedgerAdapter
      ├── XyraAdapter
      ├── GhostsigAdapter
      ├── OtsuAdapter
      └── MetaMaskSnapAdapter
```

---

## Development Patterns

### Pattern 1: Using the Convenience Object

The `Adapters` object provides cleaner syntax:

```typescript
// Without Adapters object
import { XamanAdapter, CrossmarkAdapter } from 'xrpl-connect';

const adapters = [new XamanAdapter({ apiKey: 'key' }), new CrossmarkAdapter()];

// With Adapters object
import { Adapters } from 'xrpl-connect';

const adapters = [new Adapters.Xaman({ apiKey: 'key' }), new Adapters.Crossmark()];
```

---

### Pattern 2: Selective Imports

You don't have to import everything; import only what you need:

```typescript
// Only import what you use
import { WalletManager, Adapters } from 'xrpl-connect';

// Tree-shaking will remove unused code from your bundle
```

---

### Pattern 3: Re-exporting for Your App

In large applications, create your own wrapper:

```typescript
// src/wallet/index.ts
export {
  WalletManager,
  Adapters,
  STANDARD_NETWORKS,
  type AccountInfo,
  type WalletError,
} from 'xrpl-connect';

export * from './custom-adapter.ts';
export * from './wallet-hooks.ts';
```

Then import from your local module:

```typescript
import { WalletManager, Adapters } from '@/wallet';
```

---

## Comparison with Individual Imports

### Scenario: Building a Wallet Connection Feature

**Without meta-package** (multiple imports):

```typescript
import { WalletManager, STANDARD_NETWORKS } from '@xrpl-connect/core';
import { WalletConnectorElement } from '@xrpl-connect/ui';
import { XamanAdapter } from '@xrpl-connect/adapter-xaman';
import { CrossmarkAdapter } from '@xrpl-connect/adapter-crossmark';
import { WalletConnectAdapter } from '@xrpl-connect/adapter-walletconnect';
import { GemWalletAdapter } from '@xrpl-connect/adapter-gemwallet';
import { XyraAdapter } from '@xrpl-connect/adapter-xyra';

// 7 lines just to import!
```

**With meta-package** (single import):

```typescript
import { WalletManager, STANDARD_NETWORKS, WalletConnectorElement, Adapters } from 'xrpl-connect';

// 1 import, cleaner and easier to maintain
```

---

## Extending the Meta-Package

If you need custom functionality, you can:

1. **Create a wrapper package** that re-exports from xrpl-connect
2. **Add custom adapters** and export them alongside the originals
3. **Create custom hooks** (for React) or composables (for Vue)

Example:

```typescript
// src/wallet-integration.ts
export { WalletManager, Adapters, STANDARD_NETWORKS } from 'xrpl-connect';

export { CustomWalletAdapter } from './adapters/custom.js';

export { useWallet, useWalletConnect } from './hooks.js';
```

---

## Best Practices

1. **Use Named Imports**: Be explicit about what you're importing

   ```typescript
   // Good
   import { WalletManager, Adapters } from 'xrpl-connect';

   // Avoid
   import * as xrplConnect from 'xrpl-connect';
   ```

2. **Leverage the Adapters Object**: Use `Adapters.Xaman` instead of importing `XamanAdapter`

   ```typescript
   // Good
   const adapter = new Adapters.Xaman({ apiKey });

   // Also good
   import { XamanAdapter } from 'xrpl-connect';
   const adapter = new XamanAdapter({ apiKey });
   ```

3. **Type-Only Imports**: In TypeScript, use `type` imports for types to reduce bundle size

   ```typescript
   import type { AccountInfo, NetworkInfo } from 'xrpl-connect';
   import { WalletManager } from 'xrpl-connect';
   ```

4. **Document Your Own Wrappers**: If you create framework-specific wrappers, document them clearly

---

## Troubleshooting

### Strict CSP

Set `<xrpl-wallet-connector nonce="RESPONSE_NONCE">` before mounting, using the server-generated
style nonce for that HTML response. React/Vue forward the same native attribute. All connector
and portal styles use it, and the UI no longer loads Google Fonts. Keep
`style-src-attr 'none'` and use an allowed external stylesheet for static theme overrides.
See the [complete policy setup and limitations](https://github.com/XRPL-Commons/xrpl-connect/blob/develop/docs/guide/production.md#strict-content-security-policy).

### Xaman signing expiry

Xaman `sign()` accepts up to 50 additional ledgers beyond a
supplied absolute `LastLedgerSequence`. Configure
`new XamanAdapter({ apiKey, maxLastLedgerSequenceExtension: 50 })`; use `0` for
strict matching. Omitted expiry remains wallet-chosen and has no extension bound;
relative offsets are rejected in sign-only requests. Other supplied fields remain
strictly compared. Record the actual expiry returned in `tx_json` or the decoded blob.

Xaman `signAndSubmit()` remains wallet-owned and does not perform original-request
comparison after submission. Signature, signer, hash, network, and dispatch checks
remain. See the [full policy and multisign limitations](https://github.com/XRPL-Commons/xrpl-connect/blob/develop/docs/guide/transactions.md#xaman-expiry-policy).

### Issue: Large Bundle Size

The root `xrpl-connect` entry point intentionally includes the UI and every
packaged adapter for the simplest setup. Named imports from that entry point do
not guarantee that an unused adapter SDK disappears because the umbrella keeps
the adapter namespace available.

Use a focused subpath when an application only needs one adapter or supplies
its own UI:

```typescript
import { WalletManager } from 'xrpl-connect/core';
import { XamanAdapter } from 'xrpl-connect/xaman';

const manager = new WalletManager({
  adapters: [new XamanAdapter({ apiKey })],
});
```

Available focused entry points are `core`, `ui`, `register`, `xaman`, `crossmark`,
`gemwallet`, `walletconnect`, `ledger`, `xyra`, `ghostsig`, `ondex`, `otsu`, and
`metamask-snap`. The `ui` entry registers the `<xrpl-wallet-connector>` custom
element. Use `register` as a side-effect-only custom-element registration import
from framework bindings. The root entry remains backwards compatible and
includes that UI.

---

### Issue: Type Conflicts

**Problem**: Types from different adapters conflict.

**Solution**: Use qualified names or type guards:

```typescript
import type { XamanAdapterOptions, CrossmarkAdapterOptions } from 'xrpl-connect';

function createAdapter(type: 'xaman' | 'crossmark', opts: any) {
  if (type === 'xaman') {
    return new Adapters.Xaman(opts as XamanAdapterOptions);
  }
  return new Adapters.Crossmark(opts as CrossmarkAdapterOptions);
}
```

---

## Common Patterns

### Initialize with All Adapters

```typescript
import {
  ADAPTER_DESCRIPTORS,
  STANDARD_NETWORKS,
  WalletManager,
  createAdapters,
  type WalletId,
} from 'xrpl-connect';

const allAdapters = createAdapters({
  xaman: { apiKey: process.env.XUMM_API_KEY },
  walletconnect: { projectId: process.env.WALLETCONNECT_ID },
});

const walletManager = new WalletManager({
  adapters: allAdapters,
  network: STANDARD_NETWORKS.mainnet,
});

// Canonical display order, IDs, constructors, and setup requirements are
// available without maintaining a parallel application registry.
const walletChoices: Array<{ id: WalletId; name: string }> = ADAPTER_DESCRIPTORS.map(
  ({ id, name }) => ({ id, name })
);
```

Xaman and WalletConnect need constructor credentials to appear in wallet
discovery. Direct flows may defer a credential with typed wallet-specific
options, for example `walletManager.connect('xaman', { apiKey })` or
`walletManager.connect('walletconnect', { projectId })`. Deferred credentials
apply only to that call and are not persisted, so configure constructors when
using automatic reconnection.

### Conditional Adapter Loading

```typescript
import { WalletManager, Adapters } from 'xrpl-connect';

function getAdapters() {
  const adapters = [];

  if (process.env.XUMM_API_KEY) {
    adapters.push(new Adapters.Xaman({ apiKey: process.env.XUMM_API_KEY }));
  }

  adapters.push(new Adapters.Crossmark());

  if (process.env.WALLETCONNECT_ID) {
    adapters.push(new Adapters.WalletConnect({ projectId: process.env.WALLETCONNECT_ID }));
  }

  return adapters;
}

const walletManager = new WalletManager({
  adapters: getAdapters(),
});
```

---

## Summary

The `xrpl-connect` umbrella package:

- ✅ Provides a single import point for all XRPL Connect functionality
- ✅ Re-exports core, UI, and all adapters
- ✅ Includes a convenient `Adapters` object for cleaner code
- ✅ Simplifies developer experience
- ✅ Enables framework integration and rapid prototyping
- ✅ Maintains full type safety with TypeScript
