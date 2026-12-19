import {
  assertRequestedTransaction,
  assertSignedTransaction,
  canonicalizeTransaction,
  createWalletError,
  isStandardNetworkId,
  isWalletError,
  resolveNetwork,
  STANDARD_NETWORKS,
  type AccountInfo,
  type ConnectOptions,
  type NetworkInfo,
  type ReconnectOptions,
  type SignedMessage,
  type SignedTransaction,
  type SubmittedTransaction,
  type SubmittableTransaction,
  type WalletAdapter,
  type WalletAdapterEvent,
  type WalletAuthPrompt,
} from '@xrpl-connect/core';
import {
  buildOndexSignInRequest,
  buildOndexUniversalConnectLink,
  buildOndexWalletConnectLink,
  verifyOndexSignInResponse,
  type OndexSignInResponse,
} from '@ondex/dapp-client';
import { decode, encode, hashes, isValidClassicAddress } from 'xrpl';
import { deriveAddress, verify } from 'ripple-keypairs';
import type { ISignClient as SignClient } from '@walletconnect/types';

type Session = ReturnType<SignClient['session']['get']>;
type Listener = (data?: unknown) => void;
type Prompt = (prompt: WalletAuthPrompt | null) => void;
type Provider = {
  isOndex: boolean;
  request(args: { method: string; params?: unknown }): Promise<unknown>;
  on(event: string, listener: Listener): void;
  removeListener(event: string, listener: Listener): void;
};
export interface OndexAdapterOptions {
  transport?: 'auto' | 'extension' | 'mobile';
  projectId?: string;
  onQRCode?: (uri: string) => void;
  /** Share an existing WalletConnect client with the application. */
  client?: SignClient;
}
type Options = ConnectOptions<{
  restoreAddress?: string;
  restoreTransport?: 'extension' | 'mobile';
}>;
const methods = ['xrpl_signTransaction', 'ondex_signIn'];
const events = ['accountsChanged', 'chainChanged'];
const reason = { code: 6000, message: 'Disconnected' };
const rejected = (error: unknown) =>
  [4001, 5000, 'USER_REJECTED'].includes((error as { code?: number | string })?.code ?? '');

function injected(): Provider | undefined {
  if (typeof window === 'undefined') return;
  const provider = (window as Window & { ondex?: Provider }).ondex;
  if (provider?.isOndex && typeof provider.request === 'function') return provider;
}

function readSession(session: Session, chain: string): string {
  const grant = session.namespaces.xrpl;
  const accounts = grant?.accounts;
  const [namespace, id, address, ...extra] = accounts?.[0]?.split(':') ?? [];
  if (
    !(session.expiry > Date.now() / 1000) ||
    accounts?.length !== 1 ||
    extra.length ||
    namespace + ':' + id !== chain ||
    !isValidClassicAddress(address) ||
    (grant.chains && !grant.chains.includes(chain)) ||
    !methods.every((method) => grant.methods.includes(method))
  ) {
    throw createWalletError.notConnected();
  }
  return address;
}

export class OndexAdapter implements WalletAdapter {
  readonly id = 'ondex';
  readonly name = 'Ondex';
  readonly icon: string =
    'data:image/png;base64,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';
  readonly url = 'https://ondex.money';
  readonly capabilities = { signMessage: false };
  private account: AccountInfo | null = null;
  private provider?: Provider;
  private client?: SignClient;
  private topic?: string;
  private listeners = new Map<WalletAdapterEvent, Set<Listener>>();
  private prompts = new Set<Prompt>();
  private pending?: AbortController;
  private unbind?: () => void;

  constructor(private readonly options: OndexAdapterOptions = {}) {}

  async isAvailable() {
    return (
      typeof window !== 'undefined' &&
      Boolean(
        (this.options.transport !== 'mobile' && injected()) ||
        (this.options.transport !== 'extension' && (this.options.projectId || this.options.client))
      )
    );
  }
  getDeepLinkURI(uri: string) {
    return buildOndexWalletConnectLink(uri);
  }
  onAuthPrompt(callback: Prompt) {
    this.prompts.add(callback);
    return () => {
      this.prompts.delete(callback);
    };
  }
  on(event: WalletAdapterEvent, listener: Listener) {
    const group = this.listeners.get(event) ?? new Set<Listener>();
    group.add(listener);
    this.listeners.set(event, group);
  }
  off(event: WalletAdapterEvent, listener: Listener) {
    this.listeners.get(event)?.delete(listener);
  }
  private emit(event: WalletAdapterEvent, value?: unknown) {
    for (const listener of this.listeners.get(event) ?? []) listener(value);
  }
  serializeReconnectOptions(): ReconnectOptions | undefined {
    if (!this.account) return;
    return {
      restoreAddress: this.account.address,
      restoreTransport: this.provider ? 'extension' : 'mobile',
      skipRequestAccess: true,
    };
  }

  private async extensionAccount(provider: Provider, network: NetworkInfo, silent: boolean) {
    const check = async () => {
      const current = (await provider.request({ method: 'ondex_getNetwork' })) as {
        chainId: string;
      };
      if (current.chainId !== network.walletConnectId) {
        throw createWalletError.networkMismatch(network.walletConnectId!, current.chainId);
      }
    };
    await check();
    const authorized = await provider.request({ method: 'xrpl_getAccounts' });
    const result =
      silent || (Array.isArray(authorized) && authorized.length)
        ? authorized
        : await provider.request({ method: 'xrpl_requestAccounts' });
    const accounts = Array.isArray(result) ? result : (result as { accounts?: unknown })?.accounts;
    if (!Array.isArray(accounts) || accounts.length !== 1 || !isValidClassicAddress(accounts[0])) {
      throw createWalletError.notConnected();
    }
    await check();
    return accounts[0] as string;
  }

  private async mobileSession(chain: string, options: Options, signal: AbortSignal) {
    if (!this.client) {
      if (this.options.client) this.client = this.options.client;
      else {
        if (!this.options.projectId) throw createWalletError.notAvailable(this.name);
        const { SignClient } = await import('@walletconnect/sign-client');
        signal.throwIfAborted();
        this.client = await SignClient.init({
          projectId: this.options.projectId,
          metadata: {
            name: document.title || window.location.hostname,
            description: 'XRPL dApp',
            url: window.location.origin,
            icons: [],
          },
        });
      }
    }
    signal.throwIfAborted();
    const client = this.client;
    if (options.skipRequestAccess || options.restoreAddress) {
      const matches = client.session.getAll().filter((session) => {
        try {
          return (
            session.self.metadata.url === window.location.origin &&
            readSession(session, chain) === options.restoreAddress
          );
        } catch {
          return false;
        }
      });
      if (matches.length !== 1) throw createWalletError.notConnected();
      return matches[0];
    }
    const { uri, approval } = await client.connect({
      requiredNamespaces: { xrpl: { chains: [chain], methods: [...methods], events: [...events] } },
    });
    let accepted = false;
    // A wallet may approve after the user has cancelled the QR dialog.
    const result = approval();
    try {
      signal.throwIfAborted();
      if (uri) {
        this.options.onQRCode?.(uri);
        for (const prompt of this.prompts)
          prompt({
            title: 'Connect to Ondex',
            qrCode: uri,
            url: buildOndexUniversalConnectLink(uri),
            cancel: () => {
              if (this.pending?.signal === signal) void this.disconnect();
            },
          });
      }
      signal.throwIfAborted();
      const session = await Promise.race([
        result,
        new Promise<never>((_, reject) => {
          signal.addEventListener(
            'abort',
            () => reject(createWalletError.connectionRejected(this.name)),
            { once: true }
          );
        }),
      ]);
      readSession(session, chain);
      signal.throwIfAborted();
      accepted = true;
      return session;
    } finally {
      if (!accepted) {
        void result
          .then(({ topic }) => client.disconnect({ topic, reason }))
          .catch(() => undefined);
        if (uri) {
          const { parseUri } = await import('@walletconnect/utils');
          await client.core.pairing
            .disconnect({ topic: parseUri(uri).topic })
            .catch(() => undefined);
        }
      }
    }
  }

  async connect(options: Options = {}): Promise<AccountInfo> {
    if (this.pending || this.account) throw createWalletError.connectionFailed(this.name);
    const network = { ...resolveNetwork(options.network) };
    if (
      !isStandardNetworkId(network.id) ||
      !network.walletConnectId ||
      network.walletConnectId !== STANDARD_NETWORKS[network.id].walletConnectId
    ) {
      throw createWalletError.networkNotSupported(network.id, this.name);
    }
    const controller = new AbortController();
    this.pending = controller;
    const chain = network.walletConnectId;
    try {
      const mode = this.options.transport ?? 'auto';
      const provider =
        mode !== 'mobile' && options.restoreTransport !== 'mobile' ? injected() : undefined;
      let address: string;
      if (provider) {
        address = await this.extensionAccount(
          provider,
          network,
          !!(options.skipRequestAccess || options.restoreAddress)
        );
        controller.signal.throwIfAborted();
        if (options.restoreAddress && address !== options.restoreAddress)
          throw createWalletError.notConnected();
        this.provider = provider;
        const accounts = (next: unknown) => {
          if (!Array.isArray(next) || next.length !== 1 || next[0] !== address) this.reset();
        };
        const changed = (next: unknown) => {
          if (next !== chain) this.reset();
        };
        this.unbind = () => {
          provider.removeListener('accountsChanged', accounts);
          provider.removeListener('chainChanged', changed);
        };
        provider.on('accountsChanged', accounts);
        provider.on('chainChanged', changed);
      } else {
        if (mode === 'extension' || options.restoreTransport === 'extension')
          throw createWalletError.notAvailable(this.name);
        const session = await this.mobileSession(chain, options, controller.signal);
        const client = this.client!;
        if (controller.signal.aborted) {
          await client.disconnect({ topic: session.topic, reason }).catch(() => undefined);
          throw createWalletError.connectionRejected(this.name);
        }
        address = readSession(session, chain);
        this.topic = session.topic;
        const end = ({ topic }: { topic: string }) => {
          if (this.topic === topic) this.reset();
        };
        const update = ({
          topic,
          params,
        }: {
          topic: string;
          params: { namespaces: Session['namespaces'] };
        }) => {
          if (topic !== this.topic) return;
          try {
            if (readSession({ ...session, namespaces: params.namespaces }, chain) === address)
              return;
          } catch {
            /* revoked */
          }
          end({ topic });
        };
        const changed = ({
          topic,
          params,
        }: {
          topic: string;
          params: { chainId: string; event: { name: string; data: unknown } };
        }) => {
          const { name, data } = params.event;
          if (
            params.chainId !== chain ||
            (name === 'chainChanged' && data !== chain) ||
            (name === 'accountsChanged' &&
              (!Array.isArray(data) ||
                data.length !== 1 ||
                (data[0] !== address && data[0] !== chain + ':' + address)))
          )
            end({ topic });
        };
        client.events.on('session_delete', end);
        client.events.on('session_expire', end);
        client.events.on('session_update', update);
        client.events.on('session_event', changed);
        this.unbind = () => {
          client.events.off('session_delete', end);
          client.events.off('session_expire', end);
          client.events.off('session_update', update);
          client.events.off('session_event', changed);
        };
      }
      this.account = { address, network };
      return { address, network: { ...network } };
    } catch (error) {
      this.reset();
      if (rejected(error) || controller.signal.aborted)
        throw createWalletError.connectionRejected(this.name);
      throw isWalletError(error) ? error : createWalletError.connectionFailed(this.name);
    } finally {
      this.pending = undefined;
      for (const prompt of this.prompts) prompt(null);
    }
  }

  private reset() {
    this.unbind?.();
    this.unbind = undefined;
    this.provider = undefined;
    this.topic = undefined;
    const previous = this.account;
    this.account = null;
    if (previous) this.emit('disconnect');
  }
  async disconnect() {
    this.pending?.abort();
    const { topic, provider, client } = this;
    this.reset();
    if (topic && client) await client.disconnect({ topic, reason });
    if (provider) await provider.request({ method: 'ondex_disconnect' });
  }
  async getAccount() {
    return this.account ? { ...this.account, network: { ...this.account.network } } : null;
  }
  async getNetwork() {
    if (!this.account) throw createWalletError.notConnected();
    return { ...this.account.network };
  }
  async fetchAccount() {
    const account = this.account;
    if (!account) return null;
    try {
      const address = this.provider
        ? await this.extensionAccount(this.provider, account.network, true)
        : readSession(this.client!.session.get(this.topic!), account.network.walletConnectId!);
      if (address === account.address && this.account === account) return this.getAccount();
    } catch {
      /* permission or session no longer available */
    }
    if (this.account === account) this.reset();
    return null;
  }
  private async request<T>(account: AccountInfo, method: string, params: unknown): Promise<T> {
    if (!(await this.fetchAccount()) || account !== this.account)
      throw createWalletError.notConnected();
    try {
      const result = this.provider
        ? await this.provider.request({ method, params })
        : await this.client!.request({
            topic: this.topic!,
            chainId: account.network.walletConnectId!,
            request: { method, params },
          });
      if (this.account !== account) throw createWalletError.notConnected();
      return result as T;
    } catch (error) {
      if (rejected(error)) throw createWalletError.signRejected();
      throw isWalletError(error) ? error : createWalletError.signFailed();
    }
  }
  async signMessage(_message: string | Uint8Array): Promise<SignedMessage> {
    throw createWalletError.unsupportedMethod(
      'Use Ondex signIn() for domain-bound authentication.'
    );
  }
  /** Verify the domain-bound proof locally. The server must also verify and consume its nonce. */
  async signIn(challenge: {
    nonce: string;
    issuedAt: string;
    expiresAt: string;
    statement?: string;
  }) {
    const account = this.account;
    if (!account) throw createWalletError.notConnected();
    if (
      !challenge.issuedAt ||
      !challenge.expiresAt ||
      !(Date.parse(challenge.expiresAt) > Date.now())
    ) {
      throw createWalletError.signFailed();
    }
    const expected = buildOndexSignInRequest({
      ...challenge,
      domain: window.location.hostname,
      address: account.address,
    });
    const response = await this.request<OndexSignInResponse>(account, 'ondex_signIn', expected);
    const verified = await verifyOndexSignInResponse(response, {
      deriveAddress,
      verifySignature: ({ messageHex, signature, publicKey }) =>
        verify(messageHex, signature, publicKey),
    });
    if (
      !verified.valid ||
      response.message !== expected.message ||
      response.expiresAt !== expected.expiresAt ||
      this.account !== account
    )
      throw createWalletError.signFailed();
    return response;
  }
  sign(transaction: SubmittableTransaction): Promise<SignedTransaction> {
    return this.signRequest(transaction, false);
  }
  signAndSubmit(transaction: SubmittableTransaction): Promise<SubmittedTransaction> {
    return this.signRequest(transaction, true);
  }
  private async signRequest(transaction: SubmittableTransaction, submit: boolean) {
    const account = this.account;
    if (!account) throw createWalletError.notConnected();
    if (
      transaction.Signers !== undefined ||
      transaction.SigningPubKey === '' ||
      transaction.TxnSignature !== undefined
    ) {
      throw createWalletError.unsupportedMethod(
        'Ondex requires an unsigned, single-signer transaction.'
      );
    }
    let requested: SubmittableTransaction;
    try {
      requested = canonicalizeTransaction({
        ...transaction,
        Account: transaction.Account ?? account.address,
      });
    } catch {
      throw createWalletError.signFailed();
    }
    const networkId = Number(account.network.walletConnectId!.split(':')[1]);
    if (
      requested.Account !== account.address ||
      (requested.NetworkID !== undefined && requested.NetworkID !== networkId)
    ) {
      throw createWalletError.signFailed();
    }
    const result = await this.request<{
      tx_blob: string;
      hash: string;
      tx_json: SubmittableTransaction & { hash?: string };
      engine_result?: string;
      txResult?: string;
    }>(account, 'xrpl_signTransaction', {
      tx_json: structuredClone(requested),
      autofill: true,
      submit,
    });
    let hash: string | undefined;
    try {
      const tx_blob = result.tx_blob;
      const tx_json = decode(tx_blob) as SubmittableTransaction;
      hash = hashes.hashSignedTx(tx_blob);
      assertSignedTransaction(tx_json, tx_blob, {
        walletName: this.name,
        account: account.address,
        networkId,
      });
      assertRequestedTransaction(requested, tx_json, { walletName: this.name });
      const { hash: nested, ...reported } = result.tx_json;
      if (
        encode(canonicalizeTransaction(reported as SubmittableTransaction)) !==
          tx_blob.toUpperCase() ||
        result.hash.toUpperCase() !== hash ||
        (nested !== undefined && nested.toUpperCase() !== hash) ||
        (submit &&
          [result.engine_result, result.txResult].some(
            (code) => code !== undefined && code !== 'tesSUCCESS'
          ))
      ) {
        throw new Error('Invalid Ondex result');
      }
      return { hash, tx_blob, tx_json, signature: tx_json.TxnSignature };
    } catch {
      const error = createWalletError.signFailed(
        new Error(
          submit
            ? 'Check the ledger before retrying. Ondex may already have submitted this transaction.'
            : 'Invalid signed transaction from Ondex.'
        )
      );
      if (submit && hash) Object.assign(error, { transactionHash: hash });
      throw error;
    }
  }
}
