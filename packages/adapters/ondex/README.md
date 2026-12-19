# Ondex

```ts
import { OndexAdapter, WalletManager } from 'xrpl-connect/ondex';

const ondex = new OndexAdapter({ projectId: import.meta.env.VITE_WALLETCONNECT_PROJECT_ID });
const manager = new WalletManager({ adapters: [ondex], network: 'testnet' });
```

Connect the manager to the XRPL Connect UI or supply a local `onQRCode` renderer and call `manager.connect('ondex')` after a click. In auto mode the adapter uses the injected `window.ondex` provider when available. Choose `transport: 'extension'` for extension-only access without a project ID. Choose `transport: 'mobile'` for WalletConnect v2. Pass a Reown project ID or share your SignClient via `client`.

The connector displays the pairing QR and a universal link. Headless apps can use `getDeepLinkURI(uri)` for the native mobile link. Keep pairing URIs local and clear the QR on cancellation or completion. Reconnection checks the previous account, network and transport without prompting. A lost permission or a network switch ends the connection.

Use `sign` for a signed blob or `signAndSubmit` to request wallet submission. The adapter verifies the signature, requested transaction fields and hashes. Omit Fee, Sequence and LastLedgerSequence to allow wallet autofill. If submission verification fails, reconcile the returned `transactionHash` on the ledger before requesting another signature.

Only unsigned single-signer requests are supported. For authentication, call `ondex.signIn({ nonce, issuedAt, expiresAt })` with a server-issued challenge. The adapter checks the domain-bound proof locally. Your server must verify the signature, account and challenge independently and consume the nonce once. See the [Ondex protocol](https://ondex.money/en/developers/walletconnect).
