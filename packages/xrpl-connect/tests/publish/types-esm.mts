import {
  CrossmarkSDK,
  ADAPTER_DESCRIPTORS,
  STANDARD_WALLET_IDS,
  WALLET_CONNECTOR_CSS_VARIABLES,
  createAdapters,
  GemWalletAPI,
  MetaMaskSnapAdapter,
  WalletConnectAdapter,
  WalletManager,
  XamanAdapter,
  WalletConnectorElement,
  XamanOAuth2,
  XamanSDK,
  type AccountInfo,
  type ConnectOptions,
  type CrossmarkClient,
  type LedgerConnectOptions,
  type MetaMaskSnapAdapterOptions,
  type NetworkConfig,
  type NetworkInfo,
  type StandardNetworkId,
  type WalletId,
  type WalletIdentifier,
  type WalletConnectConnectOptions,
  type WalletConnectorCssVariable,
  type WalletConnectorCssVars,
  type WalletConnectorElementInstance,
  type XamanConnectOptions,
  type XamanReturnUrl,
  type XyraConnectOptions,
} from 'xrpl-connect';
import { WalletManager as CoreWalletManager } from 'xrpl-connect/core';
import { XamanAdapter as FocusedXamanAdapter } from 'xrpl-connect/xaman';
// @ts-expect-error The core entry intentionally excludes adapter exports.
import { XamanAdapter as CoreXamanAdapter } from 'xrpl-connect/core';
import { WalletManager as UiWalletManager } from 'xrpl-connect/ui';

interface TypedCustomWalletOptions {
  credential: string;
}

declare module 'xrpl-connect' {
  interface WalletConnectionOptionsById {
    'typed-custom-wallet': TypedCustomWalletOptions;
  }
}

const standardNetworkId: StandardNetworkId = 'mainnet';
const standardWalletId: WalletId = STANDARD_WALLET_IDS[0];
const customWalletId: WalletIdentifier = 'custom-wallet';
const cssVariable: WalletConnectorCssVariable = WALLET_CONNECTOR_CSS_VARIABLES[0];
const cssVars: WalletConnectorCssVars = { '--xc-primary-color': '#7c3aed' };
const invalidCssVars: WalletConnectorCssVars = {
  // @ts-expect-error Published customization types reject unsupported variables.
  '--xc-primary-colro': '#7c3aed',
};
// @ts-expect-error WalletId is the literal union of packaged adapter IDs.
const invalidStandardWalletId: WalletId = 'custom-wallet';
const descriptorWalletId: WalletId = ADAPTER_DESCRIPTORS[0].id;
const packagedAdapters = createAdapters({
  xaman: { apiKey: 'api-key', maxLastLedgerSequenceExtension: 50 },
  walletconnect: { projectId: 'project-id' },
  ledger: { accountIndex: 1 },
});
const manager = new WalletManager({ adapters: packagedAdapters });
const focusedManager = new CoreWalletManager({ adapters: packagedAdapters });
const focusedXaman = new FocusedXamanAdapter({ apiKey: 'focused-api-key' });
void focusedManager;
void focusedXaman;
void CoreXamanAdapter;
// @ts-expect-error The UI exposes the manager type, but the constructor lives in core.
void UiWalletManager;
declare const preparedTransaction: import('xrpl').SubmittableTransaction;
void manager.sign(preparedTransaction);
void manager.signAndSubmit(preparedTransaction);
const exportedTransaction: import('xrpl-connect').SubmittableTransaction = preparedTransaction;
const xrplSubmittableTransaction: import('xrpl').SubmittableTransaction = exportedTransaction;
const deprecatedTransaction: import('xrpl-connect').Transaction = xrplSubmittableTransaction;
declare const xrplTransaction: import('xrpl').Transaction;
// @ts-expect-error Validator pseudo-transactions (EnableAmendment, SetFee, UNLModify) cannot be submitted.
void manager.signAndSubmit(xrplTransaction);
const configuredXaman = new XamanAdapter({ apiKey: 'api-key', maxLastLedgerSequenceExtension: 0 });
// @ts-expect-error The expiry extension is a numeric ledger count.
new XamanAdapter({ maxLastLedgerSequenceExtension: '50' });
const deferredXaman = new XamanAdapter();
const configuredWalletConnect = new WalletConnectAdapter({ projectId: 'project-id' });
const deferredWalletConnect = new WalletConnectAdapter();
// @ts-expect-error Xaman constructor options do not accept a WalletConnect project ID.
new XamanAdapter({ projectId: 'project-id' });
// @ts-expect-error WalletConnect constructor options do not accept a Xaman API key.
new WalletConnectAdapter({ apiKey: 'api-key' });
void manager.connect('xaman', { apiKey: 'api-key' });
void manager.connect('walletconnect', { projectId: 'project-id' });
// @ts-expect-error Xaman deferred options do not accept a WalletConnect project ID.
void manager.connect('xaman', { projectId: 'project-id' });
// @ts-expect-error WalletConnect deferred options do not accept a Xaman API key.
void manager.connect('walletconnect', { apiKey: 'api-key' });
void manager.connect('custom-wallet', { customCredential: 'credential' });
void manager.connect('typed-custom-wallet', { credential: 'credential' });
// @ts-expect-error Interface-shaped custom mappings reject unrelated options.
void manager.connect('typed-custom-wallet', { otherCredential: 'credential' });
// @ts-expect-error Xaman constructor options do not accept a WalletConnect project ID.
createAdapters({ xaman: { projectId: 'project-id' } });
const standardNetworkConfig: NetworkConfig = standardNetworkId;
const customNetwork: NetworkInfo = {
  id: 'sidechain',
  name: 'Sidechain',
  wss: 'wss://sidechain.example.com',
};
const customNetworkConfig: NetworkConfig = customNetwork;
// @ts-expect-error Arbitrary string IDs must not survive the published declaration rollup.
const invalidNetworkConfig: NetworkConfig = 'sidechain';

const connectOptions: [
  ConnectOptions<LedgerConnectOptions>,
  ConnectOptions<WalletConnectConnectOptions>,
  ConnectOptions<XamanConnectOptions>,
  ConnectOptions<XyraConnectOptions>,
] = [
  { accountIndex: 0 },
  { projectId: 'project-id' },
  { apiKey: 'api-key' },
  { walletUrl: 'https://wallet.xyra.now' },
];

const xamanConstructor: typeof XamanSDK.Xumm = XamanSDK.Xumm;
const xamanReturnUrl: XamanReturnUrl = {
  app: 'myapp://wallet',
  web: 'https://example.com/wallet',
};
const oauthConstructor: typeof XamanOAuth2.XummPkce = XamanOAuth2.XummPkce;
const crossmarkSignIn: typeof CrossmarkSDK.default.methods.signInAndWait =
  CrossmarkSDK.default.methods.signInAndWait;
const crossmarkTransaction = {
  TransactionType: 'SignIn',
} satisfies typeof CrossmarkSDK.typings.Models.AllTransactionRequest;
const crossmarkSignResponse: Promise<typeof CrossmarkSDK.typings.Models.SignFullResponse> =
  CrossmarkSDK.default.methods.signAndWait(crossmarkTransaction);
const crossmarkCryptoOptions = {
  algo: CrossmarkSDK.typings.EncryptionAlgos.AES_GCM,
} satisfies typeof CrossmarkSDK.typings.Models.CryptOpts;
const invalidCrossmarkCryptoOptions = {
  // @ts-expect-error Crossmark encryption options accept only the published AES algorithms.
  algo: 'AES-GCM',
} satisfies typeof CrossmarkSDK.typings.Models.CryptOpts;
const crossmarkSetHookTransaction = {
  Account: 'rG1QQv2nh2gr7RCZ1P8YYcBUKCCN633jCn',
  TransactionType: 'SetHook',
  Hooks: [{ Hook: { CreateCode: 'ABCD' } }],
} satisfies typeof CrossmarkSDK.typings.Models.AllTransactionRequest;
const crossmarkInvokeTransaction = {
  Account: 'rG1QQv2nh2gr7RCZ1P8YYcBUKCCN633jCn',
  TransactionType: 'Invoke',
  Destination: 'rG1QQv2nh2gr7RCZ1P8YYcBUKCCN633jCn',
  Blob: 'ABCD',
} satisfies typeof CrossmarkSDK.typings.Models.AllTransactionRequest;
void CrossmarkSDK.default.methods.signAndWait(crossmarkSetHookTransaction);
void CrossmarkSDK.default.methods.signAndWait(crossmarkInvokeTransaction);
const invalidCrossmarkSetHookTransaction = {
  Account: 'rG1QQv2nh2gr7RCZ1P8YYcBUKCCN633jCn',
  TransactionType: 'SetHook',
  // @ts-expect-error SetHook hooks preserve their nested Hook object shape.
  Hooks: [{ CreateCode: 'ABCD' }],
} satisfies typeof CrossmarkSDK.typings.Models.AllTransactionRequest;
const invalidCrossmarkInvokeTransaction = {
  Account: 'rG1QQv2nh2gr7RCZ1P8YYcBUKCCN633jCn',
  TransactionType: 'Invoke',
  // @ts-expect-error Invoke Blob remains a string in the published transaction union.
  Blob: 123,
} satisfies typeof CrossmarkSDK.typings.Models.AllTransactionRequest;
const crossmarkResponseEvent: typeof CrossmarkSDK.typings.EVENTS.RESPONSE =
  CrossmarkSDK.typings.EVENTS.RESPONSE;
CrossmarkSDK.default.on(crossmarkResponseEvent, (response) => {
  const typedResponse: typeof CrossmarkSDK.typings.Models.Response = response;
  const responseId: string = typedResponse.id;
  const responseType: typeof CrossmarkSDK.typings.TYPES.RESPONSE = typedResponse.type;
  // @ts-expect-error Models.Response IDs remain strings in every response variant.
  const invalidResponseId: typeof typedResponse.id = 123;
  // @ts-expect-error Response events reject request message types.
  const invalidResponseType: typeof CrossmarkSDK.typings.TYPES.RESPONSE = 'request';
  void [typedResponse, responseId, responseType, invalidResponseId, invalidResponseType];
});
const crossmarkNetworkListener = (network: typeof CrossmarkSDK.typings.BasicNetwork) => {
  const networkLabel: string = network.label;
  // @ts-expect-error BasicNetwork labels remain a published literal union.
  const invalidNetworkLabel: typeof network.label = 'unknown-network';
  void [network, networkLabel, invalidNetworkLabel];
};
CrossmarkSDK.default.on(CrossmarkSDK.typings.EVENTS.NETWORK_CHANGE, crossmarkNetworkListener);
CrossmarkSDK.default.off(CrossmarkSDK.typings.EVENTS.NETWORK_CHANGE, crossmarkNetworkListener);
CrossmarkSDK.default.addListener('custom', crossmarkNetworkListener);
CrossmarkSDK.default.api.on('response', crossmarkNetworkListener);
CrossmarkSDK.default.mount.addListener('detected', () => {});
CrossmarkSDK.default.api.active.get('request-id')?.resolve(undefined);
CrossmarkSDK.default.listeners('custom')[0]?.({ network: 'xrpl' });
const gemWalletGetAddress: typeof GemWalletAPI.getAddress = GemWalletAPI.getAddress;
const crossmarkClient: CrossmarkClient = CrossmarkSDK.default;
const xamanEvent = {} as XamanSDK.UniversalSdkEvent;
const oauthFlow = {} as XamanOAuth2.ResolvedFlow;
const gemWalletRequest = {} as GemWalletAPI.SendPaymentRequest;
const walletConnector: WalletConnectorElementInstance =
  document.createElement('xrpl-wallet-connector');
const pendingAccount: Promise<AccountInfo> = walletConnector.openAndWait();
const walletConnectorConstructor: {
  new (): WalletConnectorElementInstance;
  readonly prototype: WalletConnectorElementInstance;
} | null = WalletConnectorElement;
const metamaskOptions: MetaMaskSnapAdapterOptions = {
  snapId: 'local:http://localhost:8080',
};
const metamaskAdapter = new MetaMaskSnapAdapter(metamaskOptions);

void [
  connectOptions,
  standardWalletId,
  customWalletId,
  cssVariable,
  cssVars,
  invalidCssVars,
  invalidStandardWalletId,
  descriptorWalletId,
  packagedAdapters,
  manager,
  deprecatedTransaction,
  configuredXaman,
  deferredXaman,
  configuredWalletConnect,
  deferredWalletConnect,
  standardNetworkConfig,
  customNetworkConfig,
  invalidNetworkConfig,
  xamanConstructor,
  xamanReturnUrl,
  oauthConstructor,
  crossmarkSignIn,
  crossmarkSignResponse,
  crossmarkCryptoOptions,
  invalidCrossmarkCryptoOptions,
  crossmarkSetHookTransaction,
  crossmarkInvokeTransaction,
  invalidCrossmarkSetHookTransaction,
  invalidCrossmarkInvokeTransaction,
  crossmarkResponseEvent,
  gemWalletGetAddress,
  crossmarkClient,
  xamanEvent,
  oauthFlow,
  gemWalletRequest,
  walletConnector,
  pendingAccount,
  walletConnectorConstructor,
  metamaskOptions,
  metamaskAdapter,
];
