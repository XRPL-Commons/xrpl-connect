import { afterEach, describe, it, expect, expectTypeOf, vi } from 'vite-plus/test';
import EventEmitter from 'eventemitter3';
import { WalletManager } from '../src/wallet-manager';
import { MemoryStorageAdapter, Storage } from '../src/storage';
import { TIME } from '../src/constants';
import { createWalletError } from '../src/errors';
import { CAPABILITY_DEFAULTS, WalletErrorCode } from '../src/types';
import type {
  AccountInfo,
  ConnectOptions,
  NetworkInfo,
  ReconnectOptions,
  SignedMessage,
  SignedTransaction,
  SubmittedTransaction,
  SubmittableTransaction,
  WalletAdapter,
  WalletAdapterEvent,
  WalletCapabilities,
  SupportsFetchAccount,
  StorageAdapter,
} from '../src/types';

const NETWORK: NetworkInfo = { id: 'testnet', name: 'Testnet', wss: 'wss://example' };
const MAINNET: NetworkInfo = { id: 'mainnet', name: 'Mainnet', wss: 'wss://mainnet' };
const ACCOUNT: AccountInfo = { address: 'rTestAddress00000000000000000000000', network: NETWORK };

afterEach(() => {
  vi.useRealTimers();
});

function createFakeAdapter(): WalletAdapter &
  SupportsFetchAccount & {
    emitAdapterEvent: (event: WalletAdapterEvent, data?: unknown) => void;
    listenerCount: (event: WalletAdapterEvent) => number;
  } {
  const bus = new EventEmitter();
  return {
    id: 'fake',
    name: 'Fake Wallet',
    isAvailable: vi.fn(async () => true),
    connect: vi.fn(async () => ACCOUNT),
    disconnect: vi.fn(async () => {}),
    getAccount: vi.fn(async () => ACCOUNT),
    fetchAccount: vi.fn(async () => ACCOUNT),
    getNetwork: vi.fn(async () => NETWORK),
    sign: vi.fn(async () => ({ hash: '0xhash' }) as SignedTransaction),
    signAndSubmit: vi.fn(async () => ({ hash: '0xhash' }) as SubmittedTransaction),
    signMessage: vi.fn(async () => ({ signature: '0xsig' }) as SignedMessage),
    on(event, callback) {
      bus.on(event, callback);
    },
    off(event, callback) {
      bus.off(event, callback);
    },
    emitAdapterEvent(event, data) {
      bus.emit(event, data);
    },
    listenerCount(event) {
      return bus.listenerCount(event);
    },
  };
}

describe('WalletManager.disconnect()', () => {
  it('persists account and network changes emitted by the adapter', async () => {
    const storageAdapter = new MemoryStorageAdapter();
    const adapter = createFakeAdapter();
    const manager = new WalletManager({ adapters: [adapter], storage: storageAdapter });
    await manager.connect('fake');

    const changedNetwork: NetworkInfo = {
      id: 'mainnet',
      name: 'Mainnet',
      wss: 'wss://mainnet.example',
    };
    const changedAccount: AccountInfo = {
      address: 'rChanged00000000000000000000000000',
      network: changedNetwork,
    };
    adapter.emitAdapterEvent('accountChanged', changedAccount);
    adapter.emitAdapterEvent('networkChanged', changedNetwork);

    const storage = new Storage(storageAdapter);
    await vi.waitFor(async () => {
      const stored = await storage.loadState();
      expect(stored?.account).toEqual(changedAccount);
      expect(stored?.network).toEqual(changedNetwork);
    });
  });

  it('finishes event persistence before disconnect clears storage', async () => {
    let value: string | null = null;
    let getCalls = 0;
    let releaseGet!: () => void;
    let markGetStarted!: () => void;
    const getStarted = new Promise<void>((resolve) => (markGetStarted = resolve));
    const delayedGet = new Promise<void>((resolve) => (releaseGet = resolve));
    const storage: StorageAdapter = {
      get: vi.fn(async () => {
        getCalls += 1;
        if (getCalls === 2) {
          markGetStarted();
          await delayedGet;
        }
        return value;
      }),
      set: vi.fn(async (_key, next) => {
        value = next;
      }),
      remove: vi.fn(async () => {
        value = null;
      }),
      clear: vi.fn(async () => {
        value = null;
      }),
    };
    const adapter = createFakeAdapter();
    const manager = new WalletManager({ adapters: [adapter], storage });
    await manager.connect('fake');

    adapter.emitAdapterEvent('accountChanged', { ...ACCOUNT, address: 'rChanged' });
    await getStarted;
    const disconnecting = manager.disconnect();
    releaseGet();

    await disconnecting;
    expect(manager.connected).toBe(false);
    expect(value).toBeNull();
  });

  it('waits for event-triggered cleanup when the adapter emits during disconnect', async () => {
    let value: string | null = null;
    let markRemoveStarted!: () => void;
    let releaseRemove!: () => void;
    const removeStarted = new Promise<void>((resolve) => (markRemoveStarted = resolve));
    const removeBlocked = new Promise<void>((resolve) => (releaseRemove = resolve));
    const storage: StorageAdapter = {
      get: vi.fn(async () => value),
      set: vi.fn(async (_key, next) => {
        value = next;
      }),
      remove: vi.fn(async (key) => {
        if (key !== 'wallet-state') return;
        markRemoveStarted();
        await removeBlocked;
        value = null;
      }),
      clear: vi.fn(async () => {
        value = null;
      }),
    };
    const adapter = createFakeAdapter();
    adapter.disconnect = vi.fn(async () => {
      adapter.emitAdapterEvent('disconnect');
    });
    const manager = new WalletManager({ adapters: [adapter], storage });
    await manager.connect('fake');

    let disconnected = false;
    const disconnecting = manager.disconnect().then(() => {
      disconnected = true;
    });
    await removeStarted;
    await Promise.resolve();
    expect(disconnected).toBe(false);

    releaseRemove();
    await disconnecting;
    expect(disconnected).toBe(true);
    expect(value).toBeNull();
  });

  it('removes adapter event listeners so late events do not reach manager subscribers', async () => {
    const adapter = createFakeAdapter();
    const manager = new WalletManager({ adapters: [adapter] });

    await manager.connect('fake');
    expect(adapter.listenerCount('disconnect')).toBe(1);
    expect(adapter.listenerCount('accountChanged')).toBe(1);
    expect(adapter.listenerCount('networkChanged')).toBe(1);

    const onAccountChanged = vi.fn();
    const onNetworkChanged = vi.fn();
    const onDisconnect = vi.fn();
    manager.on('accountChanged', onAccountChanged);
    manager.on('networkChanged', onNetworkChanged);
    manager.on('disconnect', onDisconnect);

    await manager.disconnect();
    expect(onDisconnect).toHaveBeenCalledTimes(1);

    expect(adapter.listenerCount('disconnect')).toBe(0);
    expect(adapter.listenerCount('accountChanged')).toBe(0);
    expect(adapter.listenerCount('networkChanged')).toBe(0);

    adapter.emitAdapterEvent('disconnect');
    adapter.emitAdapterEvent('accountChanged', {
      address: 'rOther00000000000000000000000000000',
      network: NETWORK,
    } satisfies AccountInfo);
    adapter.emitAdapterEvent('networkChanged', NETWORK);

    expect(onAccountChanged).not.toHaveBeenCalled();
    expect(onNetworkChanged).not.toHaveBeenCalled();
    expect(onDisconnect).toHaveBeenCalledTimes(1);
  });

  it('does not leak listeners across reconnect cycles', async () => {
    const adapter = createFakeAdapter();
    const manager = new WalletManager({ adapters: [adapter] });

    for (let i = 0; i < 3; i++) {
      await manager.connect('fake');
      await manager.disconnect();
    }

    expect(adapter.listenerCount('disconnect')).toBe(0);
    expect(adapter.listenerCount('accountChanged')).toBe(0);
    expect(adapter.listenerCount('networkChanged')).toBe(0);
  });

  it('cancels a connection that is still pending', async () => {
    let resolveConnect!: (account: AccountInfo) => void;
    const adapter = createFakeAdapter();
    adapter.connect = vi.fn(
      () => new Promise<AccountInfo>((resolve) => (resolveConnect = resolve))
    );
    const manager = new WalletManager({
      adapters: [adapter],
      storage: new MemoryStorageAdapter(),
    });

    const connecting = manager.connect('fake');
    await vi.waitFor(() => expect(adapter.connect).toHaveBeenCalledTimes(1));
    await manager.disconnect();
    resolveConnect(ACCOUNT);

    await expect(connecting).rejects.toMatchObject({ code: WalletErrorCode.NOT_CONNECTED });
    expect(adapter.disconnect).toHaveBeenCalled();
    expect(manager.connected).toBe(false);
  });

  it('does not let a cancelled attempt tear down a newer connection', async () => {
    let resolveFirstConnect!: (account: AccountInfo) => void;
    const adapter = createFakeAdapter();
    adapter.connect = vi
      .fn()
      .mockImplementationOnce(
        () => new Promise<AccountInfo>((resolve) => (resolveFirstConnect = resolve))
      )
      .mockResolvedValueOnce(ACCOUNT);
    const manager = new WalletManager({
      adapters: [adapter],
      storage: new MemoryStorageAdapter(),
    });

    const firstConnection = manager.connect('fake');
    await vi.waitFor(() => expect(adapter.connect).toHaveBeenCalledTimes(1));
    await manager.disconnect();
    await manager.connect('fake');
    resolveFirstConnect(ACCOUNT);

    await expect(firstConnection).rejects.toMatchObject({ code: WalletErrorCode.NOT_CONNECTED });
    expect(adapter.disconnect).toHaveBeenCalledTimes(1);
    expect(manager.connected).toBe(true);
    expect(manager.account?.address).toBe(ACCOUNT.address);
  });

  it('notifies consumers as soon as the session clears while provider logout is pending', async () => {
    let finishDisconnect!: () => void;
    const adapter = createFakeAdapter();
    adapter.disconnect = vi.fn(() => new Promise<void>((resolve) => (finishDisconnect = resolve)));
    const storageAdapter = new MemoryStorageAdapter();
    const manager = new WalletManager({ adapters: [adapter], storage: storageAdapter });
    const disconnected = vi.fn(() => {
      expect(manager.connected).toBe(false);
      expect(manager.account).toBeNull();
    });
    manager.on('disconnect', disconnected);
    await manager.connect('fake');

    let settled = false;
    const disconnecting = manager.disconnect().finally(() => {
      settled = true;
    });
    try {
      await vi.waitFor(() => expect(disconnected).toHaveBeenCalledOnce());
      expect(settled).toBe(false);
      await expect(new Storage(storageAdapter).loadState()).resolves.toBeNull();
    } finally {
      finishDisconnect();
      await disconnecting;
    }
    expect(disconnected).toHaveBeenCalledOnce();
  });

  it('waits for an earlier teardown before reconnecting the same adapter', async () => {
    let finishDisconnect!: () => void;
    const adapter = createFakeAdapter();
    adapter.disconnect = vi.fn(() => new Promise<void>((resolve) => (finishDisconnect = resolve)));
    const manager = new WalletManager({ adapters: [adapter] });
    await manager.connect('fake');

    const disconnecting = manager.disconnect();
    await vi.waitFor(() => expect(adapter.disconnect).toHaveBeenCalledOnce());
    const reconnecting = manager.connect('fake');
    await Promise.resolve();
    expect(adapter.connect).toHaveBeenCalledOnce();

    finishDisconnect();
    await disconnecting;
    await reconnecting;

    expect(adapter.connect).toHaveBeenCalledTimes(2);
    expect(manager.connected).toBe(true);
  });

  it('does not emit a late disconnect for a newer active adapter session', async () => {
    let finishOldDisconnect!: () => void;
    const oldAdapter = createFakeAdapter();
    oldAdapter.disconnect = vi.fn(
      () => new Promise<void>((resolve) => (finishOldDisconnect = resolve))
    );
    const newAdapter = { ...createFakeAdapter(), id: 'new', name: 'New Wallet' };
    const manager = new WalletManager({ adapters: [oldAdapter, newAdapter] });
    const disconnected = vi.fn();
    manager.on('disconnect', disconnected);

    await manager.connect('fake');
    const oldDisconnecting = manager.disconnect();
    await vi.waitFor(() => expect(oldAdapter.disconnect).toHaveBeenCalledOnce());

    expect(disconnected).toHaveBeenCalledOnce();
    disconnected.mockClear();
    await manager.connect('new');
    finishOldDisconnect();
    await oldDisconnecting;

    expect(manager.wallet).toBe(newAdapter);
    expect(manager.connected).toBe(true);
    expect(disconnected).not.toHaveBeenCalled();

    await manager.disconnect();
    expect(disconnected).toHaveBeenCalledOnce();
  });

  it.each(['adapter event', 'account refresh'] as const)(
    'does not notify a newer session when %s cleanup finishes',
    async (source) => {
      const adapter = createFakeAdapter();
      adapter.fetchAccount = vi.fn(async () => null);
      const newerAdapter = { ...createFakeAdapter(), id: 'new', name: 'New Wallet' };
      const storage = new MemoryStorageAdapter();
      const manager = new WalletManager({ adapters: [adapter, newerAdapter], storage });
      await manager.connect('fake');
      const disconnected = vi.fn();
      manager.on('disconnect', disconnected);
      let releaseStorage!: () => void;
      const storageGate = new Promise<void>((resolve) => (releaseStorage = resolve));
      const remove = storage.remove.bind(storage);
      vi.spyOn(storage, 'remove').mockImplementation(async (key) => {
        await storageGate;
        await remove(key);
      });

      const clearing = source === 'account refresh' ? manager.fetchAccount() : undefined;
      if (source === 'adapter event') adapter.emitAdapterEvent('disconnect');
      await vi.waitFor(() => expect(storage.remove).toHaveBeenCalledOnce());
      const connecting = manager.connect('new');
      try {
        await vi.waitFor(() => expect(manager.wallet).toBe(newerAdapter));
      } finally {
        releaseStorage();
      }
      await Promise.all([clearing, connecting]);

      expect(disconnected).not.toHaveBeenCalled();
      expect(manager.connected).toBe(true);
      expect(manager.wallet).toBe(newerAdapter);
      await expect(new Storage(storage).loadState()).resolves.toMatchObject({ walletId: 'new' });
    }
  );

  it('joins concurrent disconnect callers while teardown is pending', async () => {
    let finishDisconnect!: () => void;
    const adapter = createFakeAdapter();
    adapter.disconnect = vi.fn(() => new Promise<void>((resolve) => (finishDisconnect = resolve)));
    const manager = new WalletManager({ adapters: [adapter] });

    await manager.connect('fake');
    const firstDisconnect = manager.disconnect();
    await vi.waitFor(() => expect(adapter.disconnect).toHaveBeenCalledOnce());
    const secondDisconnect = manager.disconnect();

    let secondSettled = false;
    void secondDisconnect.then(
      () => {
        secondSettled = true;
      },
      () => {
        secondSettled = true;
      }
    );
    await Promise.resolve();
    expect(secondSettled).toBe(false);

    finishDisconnect();
    await Promise.all([firstDisconnect, secondDisconnect]);
    expect(adapter.disconnect).toHaveBeenCalledOnce();
  });

  it('shares a teardown failure with concurrent disconnect callers', async () => {
    let failDisconnect!: (error: unknown) => void;
    const failure = new Error('provider teardown failed');
    const adapter = createFakeAdapter();
    adapter.disconnect = vi.fn(
      () => new Promise<void>((_resolve, reject) => (failDisconnect = reject))
    );
    const manager = new WalletManager({ adapters: [adapter] });

    await manager.connect('fake');
    const firstDisconnect = manager.disconnect();
    await vi.waitFor(() => expect(adapter.disconnect).toHaveBeenCalledOnce());
    const secondDisconnect = manager.disconnect();

    failDisconnect(failure);
    const results = await Promise.allSettled([firstDisconnect, secondDisconnect]);

    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({ status: 'rejected', reason: failure });
    expect(results[1]).toMatchObject({ status: 'rejected', reason: failure });
    expect(adapter.disconnect).toHaveBeenCalledOnce();
  });

  it('joins every outstanding adapter teardown when already disconnected', async () => {
    let finishFirstDisconnect!: () => void;
    let finishSecondDisconnect!: () => void;
    const firstAdapter = createFakeAdapter();
    firstAdapter.disconnect = vi.fn(
      () => new Promise<void>((resolve) => (finishFirstDisconnect = resolve))
    );
    const secondAdapter = { ...createFakeAdapter(), id: 'second', name: 'Second Wallet' };
    secondAdapter.disconnect = vi.fn(
      () => new Promise<void>((resolve) => (finishSecondDisconnect = resolve))
    );
    const manager = new WalletManager({ adapters: [firstAdapter, secondAdapter] });

    await manager.connect('fake');
    const firstDisconnect = manager.disconnect();
    await vi.waitFor(() => expect(firstAdapter.disconnect).toHaveBeenCalledOnce());
    await manager.connect('second');
    const secondDisconnect = manager.disconnect();
    await vi.waitFor(() => expect(secondAdapter.disconnect).toHaveBeenCalledOnce());

    let secondSettled = false;
    void secondDisconnect.finally(() => {
      secondSettled = true;
    });
    finishSecondDisconnect();
    await Promise.resolve();
    expect(secondSettled).toBe(false);

    let joinedSettled = false;
    const joinedDisconnect = manager.disconnect().finally(() => {
      joinedSettled = true;
    });
    await Promise.resolve();
    expect(joinedSettled).toBe(false);

    finishFirstDisconnect();
    await Promise.all([firstDisconnect, secondDisconnect, joinedDisconnect]);
    expect(secondSettled).toBe(true);
    expect(joinedSettled).toBe(true);
  });

  it('emits disconnecting for an explicit disconnect while idle', async () => {
    const manager = new WalletManager({ adapters: [] });
    const disconnecting = vi.fn();
    const disconnected = vi.fn();
    manager.on('disconnecting', disconnecting);
    manager.on('disconnect', disconnected);

    await manager.disconnect();

    expect(disconnecting).toHaveBeenCalledOnce();
    expect(disconnected).not.toHaveBeenCalled();
  });

  it('completes provider teardown when a disconnecting listener throws', async () => {
    const listenerError = new Error('listener failed');
    const adapter = createFakeAdapter();
    const manager = new WalletManager({ adapters: [adapter] });
    manager.on('disconnecting', () => {
      throw listenerError;
    });
    await manager.connect('fake');

    await expect(manager.disconnect()).rejects.toBe(listenerError);

    expect(adapter.disconnect).toHaveBeenCalledOnce();
    expect(manager.connected).toBe(false);
    expect(manager.wallet).toBeNull();
  });

  it('joins older session teardowns when cancelling a newer connection attempt', async () => {
    let finishFirstDisconnect!: () => void;
    let finishSecondConnect!: (account: AccountInfo) => void;
    const firstAdapter = createFakeAdapter();
    firstAdapter.disconnect = vi.fn(
      () => new Promise<void>((resolve) => (finishFirstDisconnect = resolve))
    );
    const secondAdapter = { ...createFakeAdapter(), id: 'second', name: 'Second Wallet' };
    secondAdapter.connect = vi.fn(
      () => new Promise<AccountInfo>((resolve) => (finishSecondConnect = resolve))
    );
    const manager = new WalletManager({ adapters: [firstAdapter, secondAdapter] });

    await manager.connect('fake');
    const firstDisconnect = manager.disconnect();
    await vi.waitFor(() => expect(firstAdapter.disconnect).toHaveBeenCalledOnce());
    const secondConnection = manager.connect('second');
    await vi.waitFor(() => expect(secondAdapter.connect).toHaveBeenCalledOnce());

    let cancellationSettled = false;
    const cancellation = manager.disconnect().finally(() => {
      cancellationSettled = true;
    });
    await vi.waitFor(() => expect(secondAdapter.disconnect).toHaveBeenCalledOnce());
    await Promise.resolve();
    expect(cancellationSettled).toBe(false);

    finishSecondConnect({ address: 'rCancelledSecond', network: NETWORK });
    finishFirstDisconnect();
    await Promise.all([firstDisconnect, cancellation]);
    await expect(secondConnection).rejects.toMatchObject({ code: WalletErrorCode.NOT_CONNECTED });
  });

  it('cleans up a cancelled adapter after another adapter takes ownership', async () => {
    let resolveFirstConnect!: (account: AccountInfo) => void;
    const first = createFakeAdapter();
    first.connect = vi.fn(
      () => new Promise<AccountInfo>((resolve) => (resolveFirstConnect = resolve))
    );
    const second = { ...createFakeAdapter(), id: 'second', name: 'Second Wallet' };
    const manager = new WalletManager({ adapters: [first, second] });

    const firstConnection = manager.connect('fake');
    await vi.waitFor(() => expect(first.connect).toHaveBeenCalledOnce());
    await manager.disconnect();
    await manager.connect('second');
    resolveFirstConnect(ACCOUNT);

    await expect(firstConnection).rejects.toMatchObject({ code: WalletErrorCode.NOT_CONNECTED });
    expect(first.disconnect).toHaveBeenCalledTimes(2);
    expect(manager.wallet).toBe(second);
    expect(manager.connected).toBe(true);
  });

  it('clears local ownership even when provider teardown fails', async () => {
    const failure = new Error('provider teardown failed');
    const adapter = createFakeAdapter();
    adapter.disconnect = vi.fn().mockRejectedValue(failure);
    const storageAdapter = new MemoryStorageAdapter();
    const manager = new WalletManager({ adapters: [adapter], storage: storageAdapter });
    const disconnected = vi.fn();
    manager.on('disconnect', disconnected);
    await manager.connect('fake');

    await expect(manager.disconnect()).rejects.toBe(failure);

    expect(manager.connected).toBe(false);
    expect(manager.account).toBeNull();
    expect(manager.wallet).toBeNull();
    expect(disconnected).toHaveBeenCalledOnce();
    await expect(new Storage(storageAdapter).loadState()).resolves.toBeNull();
  });

  it('preserves an undefined provider teardown rejection', async () => {
    const adapter = createFakeAdapter();
    adapter.disconnect = vi.fn().mockRejectedValue(undefined);
    const manager = new WalletManager({ adapters: [adapter] });
    await manager.connect('fake');

    await expect(manager.disconnect()).rejects.toBeUndefined();

    expect(manager.connected).toBe(false);
  });

  it('completes provider teardown even when a disconnect listener throws', async () => {
    const failure = new Error('listener failed');
    const adapter = createFakeAdapter();
    const manager = new WalletManager({ adapters: [adapter] });
    manager.on('disconnect', () => {
      throw failure;
    });
    await manager.connect('fake');

    await expect(manager.disconnect()).rejects.toBe(failure);

    expect(adapter.disconnect).toHaveBeenCalledOnce();
    expect(manager.connected).toBe(false);
  });
});

describe('WalletManager capabilities', () => {
  it('keeps global capability defaults immutable', () => {
    expect(Object.isFrozen(CAPABILITY_DEFAULTS)).toBe(true);
  });

  it('reports capability support for the connected wallet', async () => {
    const adapter: WalletAdapter = {
      ...createFakeAdapter(),
      capabilities: { signMessage: false } satisfies WalletCapabilities,
    };
    const manager = new WalletManager({ adapters: [adapter] });

    // Not connected yet → nothing supported.
    expect(manager.supports('signMessage')).toBe(false);

    await manager.connect('fake');
    expect(manager.supports('signMessage')).toBe(false); // explicitly declared false
    expect(manager.supports('sign')).toBe(true); // undefined → default true
    expect(manager.supports('signAndSubmit')).toBe(true);
  });

  it('throws a typed UNSUPPORTED_METHOD error for a declared-unsupported operation', async () => {
    const adapter: WalletAdapter = {
      ...createFakeAdapter(),
      capabilities: { signMessage: false },
    };
    const manager = new WalletManager({ adapters: [adapter] });
    await manager.connect('fake');

    await expect(manager.signMessage('hello')).rejects.toMatchObject({
      code: WalletErrorCode.UNSUPPORTED_METHOD,
    });
    // The adapter's signMessage must not even be called.
    expect(adapter.signMessage).not.toHaveBeenCalled();
  });

  it('allows operations that are not declared unsupported', async () => {
    const adapter = createFakeAdapter();
    const manager = new WalletManager({ adapters: [adapter] });
    await manager.connect('fake');

    await expect(manager.signMessage('hello')).resolves.toBeDefined();
    expect(adapter.signMessage).toHaveBeenCalled();
  });
});

describe('WalletManager signerAddress stamping', () => {
  it('stamps the connected account address on sign results when the adapter omits it', async () => {
    const adapter = createFakeAdapter();
    const manager = new WalletManager({ adapters: [adapter] });
    await manager.connect('fake');

    const signed = await manager.sign({} as SubmittableTransaction);
    const message = await manager.signMessage('hello');

    expect(signed.signerAddress).toBe(ACCOUNT.address);
    expect(message.signerAddress).toBe(ACCOUNT.address);
    expectTypeOf(signed.signerAddress).toEqualTypeOf<string>();
    expectTypeOf(message.signerAddress).toEqualTypeOf<string>();
  });

  it('keeps a wallet-reported signer that matches the connected account', async () => {
    const adapter: WalletAdapter = {
      ...createFakeAdapter(),
      sign: vi.fn(
        async () => ({ hash: '0xhash', signerAddress: ACCOUNT.address }) as SignedTransaction
      ),
    };
    const manager = new WalletManager({ adapters: [adapter] });
    await manager.connect('fake');

    const signed = await manager.sign({} as SubmittableTransaction);
    expect(signed.signerAddress).toBe(ACCOUNT.address);
  });

  it('rejects transaction and message signatures from a signer other than the connected account', async () => {
    const adapter: WalletAdapter = {
      ...createFakeAdapter(),
      sign: vi.fn(
        async () => ({ hash: '0xhash', signerAddress: 'rOtherSigner' }) as SignedTransaction
      ),
      signMessage: vi.fn(
        async () =>
          ({
            message: 'hello',
            signature: '0xsig',
            publicKey: 'PK',
            signerAddress: 'rOtherSigner',
          }) as SignedMessage
      ),
    };
    const manager = new WalletManager({ adapters: [adapter] });
    await manager.connect('fake');
    const expected = {
      code: WalletErrorCode.SIGN_FAILED,
      message: `Signer mismatch. Expected "${ACCOUNT.address}" but the wallet signed with "rOtherSigner".`,
    };

    await expect(manager.sign({} as SubmittableTransaction)).rejects.toMatchObject(expected);
    await expect(manager.signMessage('hello')).rejects.toMatchObject(expected);
  });

  it('stamps the account that started the signing request when the account changes in flight', async () => {
    let resolveSign!: (value: SignedTransaction) => void;
    const adapter = createFakeAdapter();
    adapter.sign = vi.fn(
      () => new Promise<SignedTransaction>((resolve) => (resolveSign = resolve))
    );
    const manager = new WalletManager({ adapters: [adapter] });
    await manager.connect('fake');

    const signing = manager.sign({} as SubmittableTransaction);
    adapter.emitAdapterEvent('accountChanged', {
      ...ACCOUNT,
      address: 'rChanged00000000000000000000000000',
    });
    resolveSign({ hash: '0xhash' } as SignedTransaction);

    await expect(signing).resolves.toMatchObject({ signerAddress: ACCOUNT.address });
  });

  it('returns a new stamped result when an adapter result is frozen', async () => {
    const result = Object.freeze({ hash: '0xhash' }) as SignedTransaction;
    const adapter = createFakeAdapter();
    adapter.sign = vi.fn(async () => result);
    const manager = new WalletManager({ adapters: [adapter] });
    await manager.connect('fake');

    const signed = await manager.sign({} as SubmittableTransaction);

    expect(signed).not.toBe(result);
    expect(signed).toEqual({ hash: '0xhash', signerAddress: ACCOUNT.address });
    expect(result.signerAddress).toBeUndefined();
  });
});

describe('WalletManager logging', () => {
  it('logs only the transaction type and hash when signing', async () => {
    const logger = {
      level: 'debug' as const,
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    const adapter = createFakeAdapter();
    adapter.sign = vi.fn(async () => ({
      hash: 'SIGNED_HASH',
      tx_blob: 'SECRET_BLOB',
      signature: 'SECRET_SIGNATURE',
    }));
    adapter.signAndSubmit = vi.fn(async () => ({
      hash: 'SUBMITTED_HASH',
      id: 'REQUEST_ID',
      tx_blob: 'SECRET_BLOB',
    }));
    const manager = new WalletManager({ adapters: [adapter], logger });
    await manager.connect('fake');
    const transaction = {
      TransactionType: 'Payment',
      Account: ACCOUNT.address,
      Destination: 'rSecretDestination',
      Amount: '1000',
    } as SubmittableTransaction;

    await manager.sign(transaction);
    await manager.signAndSubmit(transaction);

    const logged = JSON.stringify([...logger.debug.mock.calls, ...logger.info.mock.calls]);
    expect(logged).not.toMatch(/SECRET_BLOB|SECRET_SIGNATURE|rSecretDestination|REQUEST_ID/);
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('Transaction signed'), {
      type: 'Payment',
      hash: 'SIGNED_HASH',
    });
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('Transaction submitted'), {
      type: 'Payment',
      hash: 'SUBMITTED_HASH',
    });
  });

  it('logs only the code and message of a signing failure', async () => {
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    // Like an xrpl.js RippledError, whose data is the raw rippled response.
    const rippledError = () =>
      Object.assign(new Error('Transaction failed'), {
        data: { tx_blob: 'SECRET_BLOB', tx_json: { TxnSignature: 'SECRET_SIGNATURE' } },
      });
    const adapter = createFakeAdapter();
    adapter.sign = vi.fn(async () => {
      throw rippledError();
    });
    adapter.signAndSubmit = vi.fn(async () => {
      throw createWalletError.signFailed(rippledError());
    });
    adapter.signMessage = vi.fn(async () => {
      throw rippledError();
    });
    const manager = new WalletManager({ adapters: [adapter], logger });
    await manager.connect('fake');
    const transaction = { TransactionType: 'Payment' } as SubmittableTransaction;

    await expect(manager.sign(transaction)).rejects.toMatchObject({
      code: WalletErrorCode.SIGN_FAILED,
      originalError: { data: { tx_blob: 'SECRET_BLOB' } },
    });
    await expect(manager.signAndSubmit(transaction)).rejects.toMatchObject({
      code: WalletErrorCode.SIGN_FAILED,
    });
    await expect(manager.signMessage('hello')).rejects.toMatchObject({
      code: WalletErrorCode.SIGN_FAILED,
    });

    const summary = {
      code: WalletErrorCode.SIGN_FAILED,
      message: 'Failed to sign transaction. Transaction failed',
    };
    expect(logger.error.mock.calls).toEqual([
      [expect.stringContaining('Failed to sign transaction'), summary],
      [expect.stringContaining('Failed to submit transaction'), summary],
      [expect.stringContaining('Failed to sign message'), summary],
    ]);
  });
});

describe('WalletManager account snapshots', () => {
  it('does not expose mutable internal state through connect, events, or the account getter', async () => {
    const adapter = createFakeAdapter();
    const manager = new WalletManager({ adapters: [adapter] });
    manager.on('connect', (account) => {
      account.address = 'rMutatedByListener';
      account.network.id = 'mutated-by-listener';
    });

    const connected = await manager.connect('fake');
    connected.address = 'rMutatedByCaller';
    connected.network.id = 'mutated-by-caller';
    const getterSnapshot = manager.account!;
    getterSnapshot.address = 'rMutatedGetter';
    getterSnapshot.network.id = 'mutated-getter';

    expect(manager.account).toEqual(ACCOUNT);
    expect(manager.account).not.toBe(getterSnapshot);
    expect(manager.account?.network).not.toBe(getterSnapshot.network);
  });

  it('does not let adapter-event subscribers mutate committed account state', async () => {
    const adapter = createFakeAdapter();
    const manager = new WalletManager({ adapters: [adapter] });
    await manager.connect('fake');
    manager.on('accountChanged', (account) => {
      account.address = 'rMutatedBySubscriber';
      account.network.id = 'mutated-by-subscriber';
    });
    const changed = { ...ACCOUNT, address: 'rAuthoritative', network: { ...NETWORK } };

    adapter.emitAdapterEvent('accountChanged', changed);

    expect(manager.account).toEqual(changed);
  });
});

describe('WalletManager.fetchAccount()', () => {
  it('re-fetches the live account and emits accountChanged when it differs', async () => {
    const CHANGED: AccountInfo = {
      address: 'rChanged00000000000000000000000000',
      network: NETWORK,
    };
    const adapter = createFakeAdapter();
    adapter.fetchAccount = vi.fn(async () => CHANGED);
    const manager = new WalletManager({ adapters: [adapter] });
    await manager.connect('fake');

    const onAccountChanged = vi.fn();
    manager.on('accountChanged', onAccountChanged);

    const fetched = await manager.fetchAccount();

    expect(fetched).toEqual(CHANGED);
    expect(manager.account).toEqual(CHANGED);
    expect(onAccountChanged).toHaveBeenCalledWith(CHANGED);
  });

  it('throws when not connected', async () => {
    const manager = new WalletManager({ adapters: [createFakeAdapter()] });
    await expect(manager.fetchAccount()).rejects.toMatchObject({
      code: WalletErrorCode.NOT_CONNECTED,
    });
  });

  it('throws UNSUPPORTED_METHOD when the adapter cannot query live state', async () => {
    const { fetchAccount: _fetchAccount, ...adapter } = createFakeAdapter();
    const manager = new WalletManager({ adapters: [adapter] });
    await manager.connect('fake');

    await expect(manager.fetchAccount()).rejects.toMatchObject({
      code: WalletErrorCode.UNSUPPORTED_METHOD,
    });
  });

  it('emits networkChanged and refreshes the cache when only the network changes', async () => {
    const CHANGED_NETWORK: NetworkInfo = {
      id: 'mainnet',
      name: 'Mainnet',
      wss: 'wss://mainnet.example',
    };
    const adapter = createFakeAdapter();
    adapter.fetchAccount = vi.fn(async () => ({ ...ACCOUNT, network: CHANGED_NETWORK }));
    const manager = new WalletManager({ adapters: [adapter] });
    await manager.connect('fake');
    const onAccountChanged = vi.fn();
    const onNetworkChanged = vi.fn();
    manager.on('accountChanged', onAccountChanged);
    manager.on('networkChanged', onNetworkChanged);

    await manager.fetchAccount();

    expect(manager.account?.network).toEqual(CHANGED_NETWORK);
    expect(onNetworkChanged).toHaveBeenCalledWith(CHANGED_NETWORK);
    expect(onAccountChanged).not.toHaveBeenCalled();
  });

  it('does not restore account state when disconnected while fetching', async () => {
    let resolveAccount!: (value: AccountInfo) => void;
    const adapter = createFakeAdapter();
    adapter.fetchAccount = vi.fn(
      () => new Promise<AccountInfo>((resolve) => (resolveAccount = resolve))
    );
    const manager = new WalletManager({ adapters: [adapter] });
    await manager.connect('fake');

    const fetching = manager.fetchAccount();
    await manager.disconnect();
    resolveAccount(ACCOUNT);

    await expect(fetching).rejects.toMatchObject({ code: WalletErrorCode.NOT_CONNECTED });
    expect(manager.connected).toBe(false);
    expect(manager.account).toBeNull();
  });

  it('accepts a live adapter event emitted during the refresh without duplicating it', async () => {
    const CHANGED: AccountInfo = { ...ACCOUNT, address: 'rChanged' };
    const adapter = createFakeAdapter();
    adapter.fetchAccount = vi.fn(async () => {
      adapter.emitAdapterEvent('accountChanged', CHANGED);
      return CHANGED;
    });
    const manager = new WalletManager({ adapters: [adapter] });
    await manager.connect('fake');
    const onAccountChanged = vi.fn();
    manager.on('accountChanged', onAccountChanged);

    await expect(manager.fetchAccount()).resolves.toEqual(CHANGED);
    expect(manager.connected).toBe(true);
    expect(manager.account).toEqual(CHANGED);
    expect(onAccountChanged).toHaveBeenCalledTimes(1);
  });

  it('keeps a newer network event when a stale refresh resolves later', async () => {
    let resolveAccount!: (value: AccountInfo) => void;
    const adapter = createFakeAdapter();
    adapter.fetchAccount = vi.fn(
      () => new Promise<AccountInfo>((resolve) => (resolveAccount = resolve))
    );
    const manager = new WalletManager({ adapters: [adapter] });
    await manager.connect('fake');
    const refreshedNetwork = { ...NETWORK, id: 'mainnet', name: 'Mainnet' };

    const fetching = manager.fetchAccount();
    adapter.emitAdapterEvent('networkChanged', refreshedNetwork);
    resolveAccount(ACCOUNT);

    await expect(fetching).resolves.toMatchObject({ network: refreshedNetwork });
    expect(manager.account?.network).toEqual(refreshedNetwork);
  });

  it('clears the session when the live wallet reports no account', async () => {
    const storageAdapter = new MemoryStorageAdapter();
    const adapter = createFakeAdapter();
    adapter.fetchAccount = vi.fn(async () => null);
    const manager = new WalletManager({ adapters: [adapter], storage: storageAdapter });
    const onDisconnect = vi.fn();
    manager.on('disconnect', onDisconnect);
    await manager.connect('fake');

    await expect(manager.fetchAccount()).resolves.toBeNull();

    expect(manager.connected).toBe(false);
    expect(manager.account).toBeNull();
    expect(onDisconnect).toHaveBeenCalledTimes(1);
    await expect(new Storage(storageAdapter).loadState()).resolves.toBeNull();
  });

  it('serializes a delayed refresh write before disconnect clears storage', async () => {
    let value: string | null = null;
    let setCalls = 0;
    let releaseSet!: () => void;
    let markSetStarted!: () => void;
    const setStarted = new Promise<void>((resolve) => (markSetStarted = resolve));
    const delayedSet = new Promise<void>((resolve) => (releaseSet = resolve));
    const storage: StorageAdapter = {
      get: vi.fn(async () => value),
      set: vi.fn(async (_key, next) => {
        setCalls += 1;
        if (setCalls === 2) {
          markSetStarted();
          await delayedSet;
        }
        value = next;
      }),
      remove: vi.fn(async () => {
        value = null;
      }),
      clear: vi.fn(async () => {
        value = null;
      }),
    };
    const adapter = createFakeAdapter();
    adapter.fetchAccount = vi.fn(async () => ({ ...ACCOUNT, address: 'rRefreshed' }));
    const manager = new WalletManager({ adapters: [adapter], storage });
    await manager.connect('fake');

    const fetching = manager.fetchAccount();
    await setStarted;
    const disconnecting = manager.disconnect();
    releaseSet();

    await disconnecting;
    await expect(fetching).rejects.toMatchObject({ code: WalletErrorCode.NOT_CONNECTED });
    expect(value).toBeNull();
  });
});

describe('WalletManager.getAvailableWallets()', () => {
  it('excludes unconfigured wallets without probing their runtime availability', async () => {
    const configured = createFakeAdapter();
    const unconfigured = {
      ...createFakeAdapter(),
      id: 'unconfigured',
      getMissingConfiguration: vi.fn(() => ['credential']),
    };
    const manager = new WalletManager({ adapters: [configured, unconfigured] });

    await expect(manager.getAvailableWallets()).resolves.toEqual([configured]);
    expect(unconfigured.getMissingConfiguration).toHaveBeenCalledWith(undefined);
    expect(unconfigured.isAvailable).not.toHaveBeenCalled();
  });

  it('returns responsive wallets without waiting indefinitely for a hung adapter', async () => {
    vi.useFakeTimers();
    const available = {
      ...createFakeAdapter(),
      id: 'available',
      name: 'Available Wallet',
    };
    const unavailable = {
      ...createFakeAdapter(),
      id: 'unavailable',
      name: 'Unavailable Wallet',
      isAvailable: vi.fn(async () => false),
    };
    const hung = {
      ...createFakeAdapter(),
      id: 'hung',
      name: 'Hung Wallet',
      isAvailable: vi.fn(() => new Promise<boolean>(() => {})),
    };
    const manager = new WalletManager({ adapters: [available, unavailable, hung] });

    const result = manager.getAvailableWallets();
    expect(available.isAvailable).toHaveBeenCalledTimes(1);
    expect(unavailable.isAvailable).toHaveBeenCalledTimes(1);
    expect(hung.isAvailable).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(TIME.AVAILABILITY_TIMEOUT);

    await expect(result).resolves.toEqual([available]);
  });
});

describe('WalletManager.connect()', () => {
  it('reports missing adapter configuration before checking availability', async () => {
    const adapter = {
      ...createFakeAdapter(),
      getMissingConfiguration: vi.fn(() => ['credential']),
    };
    const manager = new WalletManager({ adapters: [adapter] });

    await expect(manager.connect('fake')).rejects.toMatchObject({
      code: WalletErrorCode.CONFIGURATION_REQUIRED,
      message: 'Fake Wallet requires configuration before connecting: credential.',
    });
    expect(adapter.isAvailable).not.toHaveBeenCalled();
    expect(adapter.connect).not.toHaveBeenCalled();
  });

  it('accepts credentials supplied for a deferred connection', async () => {
    const adapter = {
      ...createFakeAdapter(),
      getMissingConfiguration: vi.fn((options?: ConnectOptions<Record<string, unknown>>) =>
        options?.credential ? [] : ['credential']
      ),
    };
    const manager = new WalletManager({ adapters: [adapter] });

    await expect(manager.connect('fake', { credential: 'secret' })).resolves.toEqual(ACCOUNT);
    expect(adapter.getMissingConfiguration).toHaveBeenCalledWith({ credential: 'secret' });
    expect(adapter.connect).toHaveBeenCalledWith({
      credential: 'secret',
      network: undefined,
    });
  });

  it('rejects a requested network mismatch before committing or persisting the session', async () => {
    const storage = new MemoryStorageAdapter();
    const adapter = createFakeAdapter();
    const serializeReconnectOptions = vi.fn(() => undefined);
    adapter.serializeReconnectOptions = serializeReconnectOptions;
    const manager = new WalletManager({ adapters: [adapter], storage });
    const onConnect = vi.fn();
    manager.on('connect', onConnect);

    await expect(manager.connect('fake', { network: 'mainnet' })).rejects.toMatchObject({
      code: WalletErrorCode.NETWORK_MISMATCH,
      message: 'Network mismatch. Expected "mainnet" but wallet is connected to "testnet".',
    });

    expect(serializeReconnectOptions).not.toHaveBeenCalled();
    expect(adapter.disconnect).toHaveBeenCalledOnce();
    expect(adapter.listenerCount('accountChanged')).toBe(0);
    expect(adapter.listenerCount('networkChanged')).toBe(0);
    expect(manager.connected).toBe(false);
    expect(manager.wallet).toBeNull();
    expect(manager.account).toBeNull();
    expect(onConnect).not.toHaveBeenCalled();
    expect(await new Storage(storage).loadState()).toBeNull();
  });

  it('treats the manager default as an explicit requested network', async () => {
    const adapter = createFakeAdapter();
    const manager = new WalletManager({ adapters: [adapter], network: 'mainnet' });

    await expect(manager.connect('fake')).rejects.toMatchObject({
      code: WalletErrorCode.NETWORK_MISMATCH,
    });
    expect(adapter.connect).toHaveBeenCalledWith({ network: 'mainnet' });
    expect(adapter.disconnect).toHaveBeenCalledOnce();
    expect(manager.connected).toBe(false);
  });

  it('uses an adapter-reported network when no network was requested', async () => {
    const storage = new MemoryStorageAdapter();
    const adapter = createFakeAdapter();
    const liveNetwork: NetworkInfo = {
      id: 'custom-live-network',
      name: 'Custom Live Network',
      wss: 'wss://wallet.example',
    };
    adapter.connect = vi.fn(async () => ({ ...ACCOUNT, network: liveNetwork }));
    const manager = new WalletManager({ adapters: [adapter], storage });

    await expect(manager.connect('fake')).resolves.toMatchObject({ network: liveNetwork });

    expect(adapter.connect).toHaveBeenCalledWith({ network: undefined });
    expect(manager.account?.network).toEqual(liveNetwork);
    expect(await new Storage(storage).loadState()).toMatchObject({ network: liveNetwork });
  });

  it('keeps adapter-reported metadata for a matching custom network id', async () => {
    const requestedNetwork: NetworkInfo = {
      id: 'custom',
      name: 'Requested Custom',
      wss: 'wss://requested.example',
    };
    const liveNetwork: NetworkInfo = {
      id: 'custom',
      name: 'Wallet Custom',
      wss: 'wss://wallet.example',
    };
    const adapter = createFakeAdapter();
    adapter.connect = vi.fn(async () => ({ ...ACCOUNT, network: liveNetwork }));
    const manager = new WalletManager({ adapters: [adapter] });

    await expect(manager.connect('fake', { network: requestedNetwork })).resolves.toMatchObject({
      network: liveNetwork,
    });
    expect(manager.account?.network).toEqual(liveNetwork);
  });

  it('accepts an adapter-canonicalized network with the same WalletConnect chain id', async () => {
    const requestedNetwork: NetworkInfo = {
      id: 'xahau-alias',
      name: 'Requested Xahau Testnet',
      wss: 'wss://requested.example',
      walletConnectId: 'xrpl:21338',
    };
    const liveNetwork: NetworkInfo = {
      id: 'xahau-testnet',
      name: 'Xahau Testnet',
      wss: 'wss://wallet.example',
      walletConnectId: 'xrpl:21338',
    };
    const adapter = createFakeAdapter();
    adapter.connect = vi.fn(async () => ({ ...ACCOUNT, network: liveNetwork }));
    const manager = new WalletManager({ adapters: [adapter] });

    await expect(manager.connect('fake', { network: requestedNetwork })).resolves.toMatchObject({
      network: liveNetwork,
    });
    expect(manager.account?.network).toEqual(liveNetwork);
  });

  it('rejects matching labels that carry conflicting WalletConnect chain ids', async () => {
    const adapter = createFakeAdapter();
    adapter.connect = vi.fn(async () => ({
      ...ACCOUNT,
      network: { ...NETWORK, walletConnectId: 'xrpl:0' },
    }));
    const manager = new WalletManager({ adapters: [adapter] });

    await expect(
      manager.connect('fake', {
        network: { ...NETWORK, walletConnectId: 'xrpl:1' },
      })
    ).rejects.toMatchObject({ code: WalletErrorCode.NETWORK_MISMATCH });
    expect(adapter.disconnect).toHaveBeenCalledOnce();
    expect(manager.connected).toBe(false);
  });

  it.each([
    ['a standard network name', 'mainnet'],
    [
      'internally contradictory standard network metadata',
      { id: 'mainnet', name: 'Mainnet', wss: 'wss://mainnet.example', walletConnectId: 'xrpl:1' },
    ],
  ] as const)(
    'rejects a contradictory standard network returned for %s',
    async (_label, network) => {
      const adapter = createFakeAdapter();
      adapter.connect = vi.fn(async () => ({
        ...ACCOUNT,
        network: { ...MAINNET, walletConnectId: 'xrpl:1' },
      }));
      const manager = new WalletManager({ adapters: [adapter] });

      await expect(manager.connect('fake', { network })).rejects.toMatchObject({
        code: WalletErrorCode.NETWORK_MISMATCH,
      });
      expect(adapter.disconnect).toHaveBeenCalledOnce();
      expect(manager.connected).toBe(false);
    }
  );

  it('rejects a contradictory standard network when no network was requested', async () => {
    const adapter = createFakeAdapter();
    adapter.connect = vi.fn(async () => ({
      ...ACCOUNT,
      network: { ...MAINNET, walletConnectId: 'xrpl:1' },
    }));
    const manager = new WalletManager({ adapters: [adapter] });

    await expect(manager.connect('fake')).rejects.toMatchObject({
      code: WalletErrorCode.NETWORK_MISMATCH,
    });
    expect(adapter.disconnect).toHaveBeenCalledOnce();
    expect(manager.connected).toBe(false);
  });

  it('rejects a repeated connection without disturbing the active session', async () => {
    const storage = new MemoryStorageAdapter();
    const adapter = createFakeAdapter();
    adapter.disconnect = vi.fn(async () => {});
    const manager = new WalletManager({ adapters: [adapter], storage });

    await manager.connect('fake');

    await expect(manager.connect('fake')).rejects.toMatchObject({
      code: WalletErrorCode.ALREADY_CONNECTED,
    });
    expect(adapter.connect).toHaveBeenCalledOnce();
    expect(adapter.disconnect).not.toHaveBeenCalled();
    expect(manager.connected).toBe(true);
    expect(manager.account).toEqual(ACCOUNT);
    expect((await new Storage(storage).loadState())?.account).toEqual(ACCOUNT);
  });

  it('rejects a concurrent connection before a second adapter is opened', async () => {
    let releaseFirst!: () => void;
    const firstCanConnect = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const first = {
      ...createFakeAdapter(),
      connect: vi.fn(async () => {
        await firstCanConnect;
        return ACCOUNT;
      }),
    };
    const second = {
      ...createFakeAdapter(),
      id: 'second',
      name: 'Second Wallet',
    };
    const manager = new WalletManager({ adapters: [first, second] });

    const firstConnection = manager.connect(first.id);
    await vi.waitFor(() => expect(first.isAvailable).toHaveBeenCalledOnce());

    await expect(manager.connect(second.id)).rejects.toMatchObject({
      code: WalletErrorCode.ALREADY_CONNECTED,
    });
    expect(second.isAvailable).not.toHaveBeenCalled();
    expect(second.connect).not.toHaveBeenCalled();

    releaseFirst();
    await expect(firstConnection).resolves.toEqual(ACCOUNT);
    expect(manager.wallet).toBe(first);
  });

  it('fails within the availability timeout when an adapter stops responding', async () => {
    vi.useFakeTimers();
    let resolveAvailability!: (available: boolean) => void;
    const availability = new Promise<boolean>((resolve) => {
      resolveAvailability = resolve;
    });
    const hung = {
      ...createFakeAdapter(),
      id: 'hung',
      name: 'Hung Wallet',
      isAvailable: vi.fn(() => availability),
    };
    const manager = new WalletManager({ adapters: [hung] });

    const rejection = expect(manager.connect('hung')).rejects.toMatchObject({
      code: WalletErrorCode.WALLET_NOT_AVAILABLE,
    });
    await vi.advanceTimersByTimeAsync(TIME.AVAILABILITY_TIMEOUT);

    await rejection;
    expect(hung.connect).not.toHaveBeenCalled();
    expect(manager.connected).toBe(false);

    resolveAvailability(true);
    await Promise.resolve();
    expect(hung.connect).not.toHaveBeenCalled();
    expect(manager.connected).toBe(false);
  });
});

describe('WalletManager.reconnect()', () => {
  it('joins a restore during storage loading and adapter connection', async () => {
    let finish!: (account: AccountInfo) => void;
    const adapter = {
      ...createFakeAdapter(),
      hasPendingConnection: () => true,
      connect: vi.fn(() => new Promise<AccountInfo>((resolve) => (finish = resolve))),
    };
    const other = { ...createFakeAdapter(), id: 'other' };
    const manager = new WalletManager({
      adapters: [adapter, other],
      storage: new MemoryStorageAdapter(),
    });
    const onConnect = vi.fn();
    manager.on('connect', onConnect);
    const first = manager.reconnect();
    const early = manager.reconnect();
    await vi.waitFor(() => expect(adapter.connect).toHaveBeenCalledOnce());
    const late = manager.reconnect();
    await expect(manager.connect(other.id)).rejects.toMatchObject({ code: 'ALREADY_CONNECTED' });
    finish(ACCOUNT);
    const results = await Promise.all([first, early, late]);
    expect(results).toEqual([ACCOUNT, ACCOUNT, ACCOUNT]);
    expect(results[0]).not.toBe(results[1]);
    expect(onConnect).toHaveBeenCalledOnce();
    expect(adapter.connect).toHaveBeenCalledOnce();
  });

  it('keeps the new restore joinable when a disconnected attempt settles late', async () => {
    const completions: Array<(account: AccountInfo) => void> = [];
    const adapter = {
      ...createFakeAdapter(),
      hasPendingConnection: () => true,
      connect: vi.fn(() => new Promise<AccountInfo>((resolve) => completions.push(resolve))),
    };
    const manager = new WalletManager({ adapters: [adapter], storage: new MemoryStorageAdapter() });
    const stale = manager.reconnect();
    await vi.waitFor(() => expect(completions).toHaveLength(1));
    await manager.disconnect();
    const fresh = manager.reconnect();
    await vi.waitFor(() => expect(completions).toHaveLength(2));
    completions[0](ACCOUNT);
    await expect(stale).resolves.toBeNull();
    const joined = manager.reconnect();
    completions[1](ACCOUNT);
    await expect(Promise.all([fresh, joined])).resolves.toEqual([ACCOUNT, ACCOUNT]);
    expect(adapter.connect).toHaveBeenCalledTimes(2);
  });

  it('shares the failure, respects the caller error policy and permits a retry', async () => {
    const failure = createWalletError.operationTimeout('Authorization');
    const adapter = {
      ...createFakeAdapter(),
      hasPendingConnection: () => true,
      connect: vi.fn().mockRejectedValueOnce(failure).mockResolvedValue(ACCOUNT),
    };
    const manager = new WalletManager({ adapters: [adapter], storage: new MemoryStorageAdapter() });
    const results = await Promise.allSettled([
      manager.reconnect(),
      manager.reconnect({ throwOnError: true }),
    ]);
    expect(results).toEqual([
      { status: 'fulfilled', value: null },
      { status: 'rejected', reason: failure },
    ]);
    expect(adapter.connect).toHaveBeenCalledOnce();
    await expect(manager.reconnect({ throwOnError: true })).resolves.toEqual(ACCOUNT);
  });

  /**
   * Build an adapter that records every ConnectOptions it receives, so a test
   * can assert what reconnect() replayed. Mirrors a hardware wallet where the
   * derivation path / account index selects which account is returned.
   */
  function createRecordingAdapter(
    received: Array<ConnectOptions | undefined>,
    account: AccountInfo = ACCOUNT
  ): WalletAdapter {
    return {
      id: 'ledger',
      name: 'Ledger',
      serializeReconnectOptions: (options: ConnectOptions) => {
        const derivationPath = (options as ConnectOptions & { derivationPath?: string })
          .derivationPath;
        return derivationPath ? { derivationPath } : undefined;
      },
      isAvailable: async () => true,
      connect: async (options) => {
        received.push(options);
        return account;
      },
      disconnect: async () => {},
      getAccount: async () => account,
      getNetwork: async () => account.network,
      sign: async () => ({ hash: '' }) as SignedTransaction,
      signAndSubmit: async () => ({ hash: '' }) as SubmittedTransaction,
      signMessage: async () => ({ signature: '' }) as SignedMessage,
    };
  }

  it('completes and persists a pending connection without a stored session', async () => {
    const storage = new MemoryStorageAdapter();
    const adapter = { ...createFakeAdapter(), hasPendingConnection: () => true };
    const manager = new WalletManager({ adapters: [adapter], storage, network: NETWORK });
    const onConnect = vi.fn();
    manager.on('connect', onConnect);

    await expect(manager.reconnect()).resolves.toEqual(ACCOUNT);

    expect(adapter.connect).toHaveBeenCalledExactlyOnceWith({ network: NETWORK });
    expect(onConnect).toHaveBeenCalledExactlyOnceWith(ACCOUNT);
    expect(await new Storage(storage).loadState()).toMatchObject({
      walletId: adapter.id,
      account: ACCOUNT,
      network: NETWORK,
    });
  });

  it('does not start a new authorization flow when no connection is pending', async () => {
    const adapter = { ...createFakeAdapter(), hasPendingConnection: () => false };
    const manager = new WalletManager({ adapters: [adapter], storage: new MemoryStorageAdapter() });

    await expect(manager.reconnect()).resolves.toBeNull();

    expect(adapter.connect).not.toHaveBeenCalled();
    await manager.connect(adapter.id);
    expect(manager.account).toEqual(ACCOUNT);
  });

  it('skips unconfigured pending adapters and restores the configured one', async () => {
    const unconfigured = {
      ...createFakeAdapter(),
      id: 'unconfigured',
      getMissingConfiguration: () => ['credential'],
      hasPendingConnection: vi.fn(() => true),
    };
    const pending = { ...createFakeAdapter(), hasPendingConnection: () => true };
    const manager = new WalletManager({
      adapters: [unconfigured, pending],
      storage: new MemoryStorageAdapter(),
    });

    await expect(manager.reconnect()).resolves.toEqual(ACCOUNT);

    expect(unconfigured.hasPendingConnection).not.toHaveBeenCalled();
    expect(unconfigured.connect).not.toHaveBeenCalled();
    expect(manager.wallet).toBe(pending);
  });

  it('keeps stored sessions authoritative over another pending authorization', async () => {
    const storage = new MemoryStorageAdapter();
    const stored = createFakeAdapter();
    await new WalletManager({ adapters: [stored], storage }).connect(stored.id);
    const pending = {
      ...createFakeAdapter(),
      id: 'pending',
      hasPendingConnection: vi.fn(() => true),
    };
    const manager = new WalletManager({ adapters: [pending, stored], storage });

    await expect(manager.reconnect()).resolves.toEqual(ACCOUNT);

    expect(pending.hasPendingConnection).not.toHaveBeenCalled();
    expect(pending.connect).not.toHaveBeenCalled();
    expect(manager.wallet).toBe(stored);
  });

  it('continues after a failed pending-connection check', async () => {
    const broken = {
      ...createFakeAdapter(),
      id: 'broken',
      hasPendingConnection: () => {
        throw new Error('Provider is unavailable');
      },
    };
    const pending = { ...createFakeAdapter(), hasPendingConnection: () => true };
    const manager = new WalletManager({
      adapters: [broken, pending],
      storage: new MemoryStorageAdapter(),
    });

    await expect(manager.reconnect()).resolves.toEqual(ACCOUNT);

    expect(broken.connect).not.toHaveBeenCalled();
    expect(manager.wallet).toBe(pending);
  });

  it('attempts only the first pending authorization even when it fails', async () => {
    const first = {
      ...createFakeAdapter(),
      id: 'first',
      hasPendingConnection: () => true,
      connect: vi.fn(async () => {
        throw new Error('Authorization expired');
      }),
    };
    const second = { ...createFakeAdapter(), hasPendingConnection: vi.fn(() => true) };
    const manager = new WalletManager({
      adapters: [first, second],
      storage: new MemoryStorageAdapter(),
    });

    await expect(manager.reconnect()).resolves.toBeNull();

    expect(first.connect).toHaveBeenCalledOnce();
    expect(second.hasPendingConnection).not.toHaveBeenCalled();
    expect(second.connect).not.toHaveBeenCalled();
  });

  it('does not inspect a returned authorization after disconnect during storage loading', async () => {
    const storage = new MemoryStorageAdapter();
    let releaseStorage!: () => void;
    const loading = new Promise<void>((resolve) => {
      releaseStorage = resolve;
    });
    vi.spyOn(storage, 'get').mockImplementationOnce(async () => {
      await loading;
      return null;
    });
    const adapter = { ...createFakeAdapter(), hasPendingConnection: vi.fn(() => true) };
    const manager = new WalletManager({ adapters: [adapter], storage });

    const reconnecting = manager.reconnect();
    await manager.disconnect();
    releaseStorage();

    await expect(reconnecting).resolves.toBeNull();
    expect(adapter.hasPendingConnection).not.toHaveBeenCalled();
    expect(adapter.connect).not.toHaveBeenCalled();
  });

  it('validates the requested network before committing a pending authorization', async () => {
    const storage = new MemoryStorageAdapter();
    const adapter = { ...createFakeAdapter(), hasPendingConnection: () => true };
    const manager = new WalletManager({ adapters: [adapter], storage, network: MAINNET });

    await expect(manager.reconnect()).resolves.toBeNull();

    expect(adapter.disconnect).toHaveBeenCalledOnce();
    expect(manager.connected).toBe(false);
    expect(await new Storage(storage).loadState()).toBeNull();
  });

  it('does not commit a cancelled pending authorization over a newer manual session', async () => {
    const storage = new MemoryStorageAdapter();
    let resolveAuthorization!: (account: AccountInfo) => void;
    const pending = {
      ...createFakeAdapter(),
      hasPendingConnection: () => true,
      connect: vi.fn(() => new Promise<AccountInfo>((resolve) => (resolveAuthorization = resolve))),
    };
    const manual = { ...createFakeAdapter(), id: 'manual' };
    const manager = new WalletManager({ adapters: [pending, manual], storage });
    const onConnect = vi.fn();
    manager.on('connect', onConnect);
    const reconnecting = manager.reconnect();
    await vi.waitFor(() => expect(pending.connect).toHaveBeenCalledOnce());

    await manager.disconnect();
    await manager.connect(manual.id);
    resolveAuthorization(ACCOUNT);

    await expect(reconnecting).resolves.toBeNull();
    expect(manager.wallet).toBe(manual);
    expect(onConnect).toHaveBeenCalledOnce();
    expect(await new Storage(storage).loadState()).toMatchObject({ walletId: manual.id });
  });

  it('clears expired state instead of reconnecting it', async () => {
    const storage = new MemoryStorageAdapter();
    await new Storage(storage).saveState({
      walletId: 'fake',
      account: ACCOUNT,
      network: NETWORK,
      timestamp: Date.now() - TIME.STATE_MAX_AGE,
    });
    const adapter = createFakeAdapter();
    const manager = new WalletManager({ adapters: [adapter], storage });

    await expect(manager.reconnect()).resolves.toBeNull();

    expect(adapter.connect).not.toHaveBeenCalled();
    await expect(new Storage(storage).loadState()).resolves.toBeNull();
  });

  it('does not reconnect after disconnect while persisted state is loading', async () => {
    const backingStorage = new MemoryStorageAdapter();
    await new Storage(backingStorage).saveState({
      walletId: 'fake',
      account: ACCOUNT,
      network: NETWORK,
      timestamp: Date.now(),
    });

    let releaseGet!: () => void;
    let markGetStarted!: () => void;
    const getStarted = new Promise<void>((resolve) => (markGetStarted = resolve));
    const getBlocked = new Promise<void>((resolve) => (releaseGet = resolve));
    const storage: StorageAdapter = {
      get: vi.fn(async (key) => {
        const stored = await backingStorage.get(key);
        markGetStarted();
        await getBlocked;
        return stored;
      }),
      set: (key, value) => backingStorage.set(key, value),
      remove: (key) => backingStorage.remove(key),
      clear: () => backingStorage.clear(),
    };
    const adapter = createFakeAdapter();
    const manager = new WalletManager({ adapters: [adapter], storage });

    const reconnecting = manager.reconnect();
    await getStarted;
    await manager.disconnect();
    releaseGet();

    await expect(reconnecting).resolves.toBeNull();
    expect(adapter.connect).not.toHaveBeenCalled();
    expect(manager.connected).toBe(false);
    expect(await new Storage(backingStorage).loadState()).toBeNull();
  });

  it('does not let a cancelled reconnect clear a newer manual session', async () => {
    const storage = new MemoryStorageAdapter();
    await new Storage(storage).saveState({
      walletId: 'fake',
      account: ACCOUNT,
      network: NETWORK,
      timestamp: Date.now(),
    });

    let resolveReconnect!: (account: AccountInfo) => void;
    const adapter = createFakeAdapter();
    adapter.connect = vi
      .fn()
      .mockImplementationOnce(
        () => new Promise<AccountInfo>((resolve) => (resolveReconnect = resolve))
      )
      .mockResolvedValueOnce(ACCOUNT);
    const manager = new WalletManager({ adapters: [adapter], storage });

    const reconnecting = manager.reconnect();
    await vi.waitFor(() => expect(adapter.connect).toHaveBeenCalledTimes(1));
    await manager.disconnect();
    await manager.connect('fake');
    resolveReconnect(ACCOUNT);

    await expect(reconnecting).resolves.toBeNull();
    expect(manager.connected).toBe(true);
    expect(manager.account).toEqual(ACCOUNT);
    expect(await new Storage(storage).loadState()).toMatchObject({
      walletId: 'fake',
      account: ACCOUNT,
    });
  });

  it('preserves another manager session when an empty-storage pending reconnect fails', async () => {
    const storage = new MemoryStorageAdapter();
    let rejectPending!: (error: Error) => void;
    const pending = {
      ...createFakeAdapter(),
      hasPendingConnection: () => true,
      connect: vi.fn(
        () =>
          new Promise<AccountInfo>((_, reject) => {
            rejectPending = reject;
          })
      ),
    };
    const successful = { ...createFakeAdapter(), id: 'successful' };
    const restoringManager = new WalletManager({ adapters: [pending], storage });
    const successfulManager = new WalletManager({ adapters: [successful], storage });

    const reconnecting = restoringManager.reconnect();
    await vi.waitFor(() => expect(pending.connect).toHaveBeenCalledOnce());

    await expect(successfulManager.connect(successful.id)).resolves.toEqual(ACCOUNT);
    rejectPending(new Error('Authorization expired'));

    await expect(reconnecting).resolves.toBeNull();
    expect(await new Storage(storage).loadState()).toMatchObject({
      walletId: successful.id,
      account: ACCOUNT,
    });
  });

  it('preserves a replaced stored session when the original reconnect fails', async () => {
    const storage = new MemoryStorageAdapter();
    await new Storage(storage).saveState({
      walletId: 'fake',
      account: ACCOUNT,
      network: NETWORK,
      timestamp: Date.now(),
    });

    let rejectRestore!: (error: Error) => void;
    const restoring = {
      ...createFakeAdapter(),
      connect: vi.fn(
        () =>
          new Promise<AccountInfo>((_, reject) => {
            rejectRestore = reject;
          })
      ),
    };
    const replacement = { ...createFakeAdapter(), id: 'replacement' };
    const restoringManager = new WalletManager({ adapters: [restoring], storage });
    const replacementManager = new WalletManager({ adapters: [replacement], storage });

    const reconnecting = restoringManager.reconnect();
    await vi.waitFor(() => expect(restoring.connect).toHaveBeenCalledOnce());

    await expect(replacementManager.connect(replacement.id)).resolves.toEqual(ACCOUNT);
    rejectRestore(new Error('Restored wallet is unavailable'));

    await expect(reconnecting).resolves.toBeNull();
    expect(await new Storage(storage).loadState()).toMatchObject({
      walletId: replacement.id,
      account: ACCOUNT,
    });
  });

  it('clears the attempted stored session after an ordinary reconnect failure', async () => {
    const storage = new MemoryStorageAdapter();
    await new Storage(storage).saveState({
      walletId: 'fake',
      account: ACCOUNT,
      network: NETWORK,
      timestamp: Date.now(),
    });
    const adapter = {
      ...createFakeAdapter(),
      connect: vi.fn(async () => {
        throw new Error('Restored wallet is unavailable');
      }),
    };
    const manager = new WalletManager({ adapters: [adapter], storage });

    await expect(manager.reconnect()).resolves.toBeNull();

    expect(await new Storage(storage).loadState()).toBeNull();
  });

  it('keeps the stored session when a reconnect times out', async () => {
    const storage = new MemoryStorageAdapter();
    await new Storage(storage).saveState({
      walletId: 'fake',
      account: ACCOUNT,
      network: NETWORK,
      timestamp: Date.now(),
    });
    const storedBefore = await new Storage(storage).loadState();
    const adapter = {
      ...createFakeAdapter(),
      keepsSessionOnRestoreTimeout: true,
      connect: vi.fn(async () => {
        throw createWalletError.operationTimeout('Session restore');
      }),
    };
    const manager = new WalletManager({ adapters: [adapter], storage });

    await expect(manager.reconnect()).resolves.toBeNull();

    expect(manager.connected).toBe(false);
    expect(await new Storage(storage).loadState()).toEqual(storedBefore);
  });

  it('clears the stored session when a restore that may wait on the user times out', async () => {
    const storage = new MemoryStorageAdapter();
    const stored = createFakeAdapter();
    await new WalletManager({ adapters: [stored], storage }).connect(stored.id);
    const adapter = {
      ...createFakeAdapter(),
      connect: vi.fn(async () => {
        throw createWalletError.operationTimeout('Wallet authorization');
      }),
    };
    const manager = new WalletManager({ adapters: [adapter], storage });

    await expect(manager.reconnect()).resolves.toBeNull();

    expect(await new Storage(storage).loadState()).toBeNull();
  });

  it('keeps the session retained after a timed-out restore when another connection fails', async () => {
    const storage = new MemoryStorageAdapter();
    const stored = createFakeAdapter();
    await new WalletManager({ adapters: [stored], storage }).connect(stored.id);
    const storedBefore = await new Storage(storage).loadState();
    const timedOut = {
      ...createFakeAdapter(),
      keepsSessionOnRestoreTimeout: true,
      connect: vi.fn(async () => {
        throw createWalletError.operationTimeout('Session restore');
      }),
    };
    const rejecting = {
      ...createFakeAdapter(),
      id: 'other',
      connect: vi.fn(async () => {
        throw createWalletError.connectionRejected('Other');
      }),
    };
    const manager = new WalletManager({ adapters: [timedOut, rejecting], storage });
    await expect(manager.reconnect()).resolves.toBeNull();

    await expect(manager.connect('other')).rejects.toMatchObject({
      code: WalletErrorCode.CONNECTION_REJECTED,
    });

    expect(await new Storage(storage).loadState()).toEqual(storedBefore);
  });

  it('replaces the session retained after a timed-out restore when another wallet connects', async () => {
    const storage = new MemoryStorageAdapter();
    const stored = createFakeAdapter();
    await new WalletManager({ adapters: [stored], storage }).connect(stored.id);
    const timedOut = {
      ...createFakeAdapter(),
      keepsSessionOnRestoreTimeout: true,
      connect: vi.fn(async () => {
        throw createWalletError.operationTimeout('Session restore');
      }),
    };
    const other = { ...createFakeAdapter(), id: 'other' };
    const manager = new WalletManager({ adapters: [timedOut, other], storage });
    await expect(manager.reconnect()).resolves.toBeNull();

    await manager.connect('other');

    expect((await new Storage(storage).loadState())?.walletId).toBe('other');
  });

  it('clears the session retained after a timed-out restore on disconnect', async () => {
    const storage = new MemoryStorageAdapter();
    const stored = createFakeAdapter();
    await new WalletManager({ adapters: [stored], storage }).connect(stored.id);
    const timedOut = {
      ...createFakeAdapter(),
      keepsSessionOnRestoreTimeout: true,
      connect: vi.fn(async () => {
        throw createWalletError.operationTimeout('Session restore');
      }),
    };
    const manager = new WalletManager({ adapters: [timedOut], storage });
    await expect(manager.reconnect()).resolves.toBeNull();

    await manager.disconnect();

    expect(await new Storage(storage).loadState()).toBeNull();
  });

  it('completes a redirect login started after a restore timed out', async () => {
    const storage = new MemoryStorageAdapter();
    const stored = createFakeAdapter();
    await new WalletManager({ adapters: [stored], storage }).connect(stored.id);
    const storedBefore = await new Storage(storage).loadState();
    const timedOut = {
      ...createFakeAdapter(),
      keepsSessionOnRestoreTimeout: true,
      connect: vi.fn(async () => {
        throw createWalletError.operationTimeout('Session restore');
      }),
    };
    // The redirect leaves the page, so this connection never settles.
    const leaving = {
      ...createFakeAdapter(),
      id: 'redirect',
      hasPendingConnection: () => false,
      connect: vi.fn(() => new Promise<AccountInfo>(() => {})),
    };
    const manager = new WalletManager({ adapters: [timedOut, leaving], storage });
    await expect(manager.reconnect()).resolves.toBeNull();

    void manager.connect('redirect').catch(() => undefined);
    await vi.waitFor(() => expect(leaving.connect).toHaveBeenCalledOnce());
    // The login may still be abandoned, so the retained session is only marked.
    expect(await new Storage(storage).loadState()).toEqual({
      ...storedBefore,
      pendingAuthorization: 'redirect',
    });

    // Back on the page, the returned authorization replaces the retained session.
    const retained = createFakeAdapter();
    const returned = { ...createFakeAdapter(), id: 'redirect', hasPendingConnection: () => true };
    const restored = new WalletManager({ adapters: [retained, returned], storage });
    await expect(restored.reconnect()).resolves.toEqual(ACCOUNT);
    expect(restored.wallet).toBe(returned);
    expect(retained.connect).not.toHaveBeenCalled();
    const replaced = await new Storage(storage).loadState();
    expect(replaced?.walletId).toBe('redirect');
    expect(replaced?.pendingAuthorization).toBeUndefined();
  });

  it.each([
    ['rejected', createWalletError.connectionRejected('Redirect Wallet')],
    ['failed', new Error('Provider unavailable')],
  ])(
    'keeps the retained session when a redirect-capable replacement login is %s',
    async (_reason, error) => {
      const storage = new MemoryStorageAdapter();
      const stored = createFakeAdapter();
      await new WalletManager({ adapters: [stored], storage }).connect(stored.id);
      const storedBefore = await new Storage(storage).loadState();
      const timedOut = {
        ...createFakeAdapter(),
        keepsSessionOnRestoreTimeout: true,
        connect: vi
          .fn<WalletAdapter['connect']>()
          .mockRejectedValueOnce(createWalletError.operationTimeout('Session restore'))
          .mockResolvedValue(ACCOUNT),
      };
      const replacement = {
        ...createFakeAdapter(),
        id: 'redirect',
        hasPendingConnection: () => false,
        connect: vi.fn<WalletAdapter['connect']>().mockRejectedValue(error),
      };
      const manager = new WalletManager({ adapters: [timedOut, replacement], storage });
      await expect(manager.reconnect()).resolves.toBeNull();

      await expect(manager.connect(replacement.id)).rejects.toThrow();

      expect(await new Storage(storage).loadState()).toEqual({
        ...storedBefore,
        pendingAuthorization: replacement.id,
      });
      await expect(manager.reconnect()).resolves.toEqual(ACCOUNT);
      expect(manager.wallet).toBe(timedOut);
      expect((await new Storage(storage).loadState())?.pendingAuthorization).toBeUndefined();
    }
  );

  it('restores the retained session when the login started after it never returned', async () => {
    const storage = new MemoryStorageAdapter();
    const stored = createFakeAdapter();
    await new WalletManager({ adapters: [stored], storage }).connect(stored.id);
    await new Storage(storage).saveState({
      ...(await new Storage(storage).loadState())!,
      pendingAuthorization: 'redirect',
    });
    const retained = createFakeAdapter();
    const abandoned = { ...createFakeAdapter(), id: 'redirect', hasPendingConnection: () => false };
    const manager = new WalletManager({ adapters: [retained, abandoned], storage });

    await expect(manager.reconnect()).resolves.toEqual(ACCOUNT);

    expect(manager.wallet).toBe(retained);
    expect(abandoned.connect).not.toHaveBeenCalled();
    expect((await new Storage(storage).loadState())?.pendingAuthorization).toBeUndefined();
  });

  it('keeps the stored session when a returned authorization fails', async () => {
    const storage = new MemoryStorageAdapter();
    const stored = createFakeAdapter();
    await new WalletManager({ adapters: [stored], storage }).connect(stored.id);
    await new Storage(storage).saveState({
      ...(await new Storage(storage).loadState())!,
      pendingAuthorization: 'redirect',
    });
    const storedBefore = await new Storage(storage).loadState();
    const retained = createFakeAdapter();
    const rejected = {
      ...createFakeAdapter(),
      id: 'redirect',
      hasPendingConnection: () => true,
      connect: vi.fn(async () => {
        throw createWalletError.connectionRejected('Redirect');
      }),
    };
    const manager = new WalletManager({ adapters: [retained, rejected], storage });

    await expect(manager.reconnect()).resolves.toBeNull();

    expect(retained.connect).not.toHaveBeenCalled();
    expect(await new Storage(storage).loadState()).toEqual(storedBefore);

    // The session is still the user's to end.
    await manager.disconnect();
    expect(await new Storage(storage).loadState()).toBeNull();
  });

  it('returns the active account without clearing its stored session', async () => {
    const storage = new MemoryStorageAdapter();
    const adapter = createRecordingAdapter([]);
    const manager = new WalletManager({ adapters: [adapter], storage });
    await manager.connect('ledger', { derivationPath: "44'/144'/3'/0/0" });
    const storedBefore = await new Storage(storage).loadState();

    await expect(manager.reconnect()).resolves.toEqual(ACCOUNT);

    expect(await new Storage(storage).loadState()).toEqual(storedBefore);
    expect(manager.connected).toBe(true);
  });

  it('replays the wallet-specific connect options (e.g. Ledger derivation path) on reconnect', async () => {
    // Shared storage models persistence surviving a page reload.
    const storage = new MemoryStorageAdapter();
    const received: Array<ConnectOptions | undefined> = [];

    // First session: user picks a non-default derivation path.
    const manager1 = new WalletManager({ adapters: [createRecordingAdapter(received)], storage });
    await manager1.connect('ledger', { derivationPath: "44'/144'/3'/0/0" });

    // Fresh manager + adapter (page reload), same storage.
    const manager2 = new WalletManager({ adapters: [createRecordingAdapter(received)], storage });
    const account = await manager2.reconnect();

    expect(account).toEqual(ACCOUNT);
    // The reconnect must carry the original path, not fall back to the default.
    expect(received[received.length - 1]).toMatchObject({ derivationPath: "44'/144'/3'/0/0" });
  });

  it('reconnects without wallet-specific options when none were provided', async () => {
    const storage = new MemoryStorageAdapter();
    const received: Array<ConnectOptions | undefined> = [];

    const manager1 = new WalletManager({ adapters: [createRecordingAdapter(received)], storage });
    await manager1.connect('ledger');

    const manager2 = new WalletManager({ adapters: [createRecordingAdapter(received)], storage });
    await manager2.reconnect();

    const replayed = received[received.length - 1] as
      | (ConnectOptions & { derivationPath?: string })
      | undefined;
    expect(replayed?.derivationPath).toBeUndefined();
  });

  it('preserves stored state and reports missing configuration during reconnect', async () => {
    const storage = new MemoryStorageAdapter();
    const storedState = {
      walletId: 'deferred-wallet',
      account: ACCOUNT,
      network: NETWORK,
      timestamp: Date.now(),
    };
    await new Storage(storage).saveState(storedState);
    const adapter = {
      ...createFakeAdapter(),
      id: 'deferred-wallet',
      getMissingConfiguration: vi.fn(() => ['credential']),
    };
    const manager = new WalletManager({ adapters: [adapter], storage });

    await expect(manager.reconnect()).rejects.toMatchObject({
      code: WalletErrorCode.CONFIGURATION_REQUIRED,
      message: 'Fake Wallet requires configuration before connecting: credential.',
    });

    expect(adapter.isAvailable).not.toHaveBeenCalled();
    expect(adapter.connect).not.toHaveBeenCalled();
    expect(await new Storage(storage).loadState()).toEqual(storedState);
  });

  it('does not persist arbitrary options for adapters that do not opt in', async () => {
    const storage = new MemoryStorageAdapter();
    const adapter = createRecordingAdapter([]);
    delete (adapter as Partial<typeof adapter>).serializeReconnectOptions;
    const manager = new WalletManager({ adapters: [adapter], storage });

    await manager.connect('ledger', { secret: 'must-not-be-stored' });

    const stored = await new Storage(storage).loadState();
    expect(stored?.connectOptions).toBeUndefined();
  });

  it('rejects and cleans up a restored account that differs from stored state', async () => {
    const storage = new MemoryStorageAdapter();
    await new WalletManager({ adapters: [createRecordingAdapter([])], storage }).connect('ledger', {
      derivationPath: "44'/144'/3'/0/0",
    });

    const restoredAdapter = createRecordingAdapter([], {
      ...ACCOUNT,
      address: 'rDifferentLedgerDevice0000000000000000',
    });
    restoredAdapter.disconnect = vi.fn(async () => {});
    const manager = new WalletManager({ adapters: [restoredAdapter], storage });
    const onConnect = vi.fn();
    manager.on('connect', onConnect);

    await expect(manager.reconnect()).resolves.toBeNull();
    expect(manager.connected).toBe(false);
    expect(restoredAdapter.disconnect).toHaveBeenCalledOnce();
    expect(onConnect).not.toHaveBeenCalled();
    expect(await new Storage(storage).loadState()).toBeNull();
  });

  it('rejects and cleans up a restored network that differs from the requested network', async () => {
    const storage = new MemoryStorageAdapter();
    await new WalletManager({ adapters: [createRecordingAdapter([])], storage }).connect('ledger', {
      network: 'testnet',
    });

    const restoredAdapter = createRecordingAdapter([], { ...ACCOUNT, network: MAINNET });
    restoredAdapter.disconnect = vi.fn(async () => {});
    const manager = new WalletManager({ adapters: [restoredAdapter], storage });

    await expect(manager.reconnect()).resolves.toBeNull();
    expect(manager.connected).toBe(false);
    expect(restoredAdapter.disconnect).toHaveBeenCalledOnce();
    expect(await new Storage(storage).loadState()).toBeNull();
  });

  it('rejects a restored network mismatch for adapters without reconnect options', async () => {
    const storage = new MemoryStorageAdapter();
    await new Storage(storage).saveState({
      walletId: 'fake',
      account: ACCOUNT,
      network: NETWORK,
      requestedNetwork: 'testnet',
      timestamp: Date.now(),
    });
    const adapter = createFakeAdapter();
    adapter.connect = vi.fn(async () => ({ ...ACCOUNT, network: MAINNET }));
    const manager = new WalletManager({ adapters: [adapter], storage });

    await expect(manager.reconnect()).resolves.toBeNull();

    expect(adapter.disconnect).toHaveBeenCalledOnce();
    expect(manager.connected).toBe(false);
    expect(await new Storage(storage).loadState()).toBeNull();
  });

  it('rolls back a connection when reconnect option serialization throws', async () => {
    const storage = new MemoryStorageAdapter();
    const adapter = createRecordingAdapter([]);
    adapter.serializeReconnectOptions = () => {
      throw new Error('serializer failed');
    };
    adapter.disconnect = vi.fn(async () => {});
    const manager = new WalletManager({ adapters: [adapter], storage });

    await expect(manager.connect('ledger')).rejects.toMatchObject({
      message: expect.stringContaining('serializer failed'),
    });
    expect(manager.connected).toBe(false);
    expect(manager.wallet).toBeNull();
    expect(manager.account).toBeNull();
    expect(adapter.disconnect).toHaveBeenCalledOnce();
    expect(await new Storage(storage).loadState()).toBeNull();
  });

  it('keeps the requested network authoritative over malformed adapter options', async () => {
    const storage = new MemoryStorageAdapter();
    const initialAdapter = createRecordingAdapter([]);
    initialAdapter.serializeReconnectOptions = () =>
      ({ network: MAINNET }) as unknown as ReconnectOptions;
    await new WalletManager({ adapters: [initialAdapter], storage }).connect('ledger', {
      network: 'testnet',
    });

    const received: Array<ConnectOptions | undefined> = [];
    const restoredAdapter = createRecordingAdapter(received);
    await new WalletManager({ adapters: [restoredAdapter], storage }).reconnect();

    expect(received.at(-1)?.network).toBe('testnet');
  });

  it('persists the requested network as session policy, not the wallet-reported network', async () => {
    const storage = new MemoryStorageAdapter();
    const adapter = createFakeAdapter();
    const manager = new WalletManager({ adapters: [adapter], storage, network: 'testnet' });
    await manager.connect('fake');

    adapter.emitAdapterEvent('networkChanged', MAINNET);

    await vi.waitFor(async () => {
      expect(await new Storage(storage).loadState()).toMatchObject({
        network: MAINNET,
        requestedNetwork: 'testnet',
      });
    });
  });

  it('does not restore onto the network the wallet switched to after a reload', async () => {
    const storage = new MemoryStorageAdapter();
    const adapter = createFakeAdapter();
    await new WalletManager({ adapters: [adapter], storage, network: 'testnet' }).connect('fake');
    adapter.emitAdapterEvent('networkChanged', MAINNET);
    await vi.waitFor(async () => {
      expect(await new Storage(storage).loadState()).toMatchObject({ network: MAINNET });
    });

    const reloaded = createFakeAdapter();
    reloaded.connect = vi.fn(async () => ({ ...ACCOUNT, network: MAINNET }));
    const manager = new WalletManager({ adapters: [reloaded], storage, network: 'testnet' });

    await expect(manager.reconnect()).resolves.toBeNull();

    expect(reloaded.connect).toHaveBeenCalledExactlyOnceWith({ network: 'testnet' });
    expect(manager.connected).toBe(false);
    expect(await new Storage(storage).loadState()).toBeNull();
  });

  it('restores with the configured network instead of a persisted network or endpoint', async () => {
    const storage = new MemoryStorageAdapter();
    const tampered: NetworkInfo = { ...NETWORK, wss: 'wss://attacker.example' };
    await new Storage(storage).saveState({
      walletId: 'ledger',
      account: { ...ACCOUNT, network: tampered },
      network: tampered,
      requestedNetwork: tampered,
      timestamp: Date.now(),
    });
    const received: Array<ConnectOptions | undefined> = [];
    const manager = new WalletManager({
      adapters: [createRecordingAdapter(received)],
      storage,
      network: 'testnet',
    });

    await expect(manager.reconnect()).resolves.toEqual(ACCOUNT);

    expect(received).toEqual([{ network: 'testnet' }]);
  });

  it('restores without a network when none was requested and adopts the wallet network', async () => {
    const storage = new MemoryStorageAdapter();
    await new WalletManager({ adapters: [createRecordingAdapter([])], storage }).connect('ledger');
    expect((await new Storage(storage).loadState())?.requestedNetwork).toBeUndefined();

    const received: Array<ConnectOptions | undefined> = [];
    const restored = createRecordingAdapter(received, { ...ACCOUNT, network: MAINNET });
    const manager = new WalletManager({ adapters: [restored], storage });

    await expect(manager.reconnect()).resolves.toEqual({ ...ACCOUNT, network: MAINNET });
    expect(received).toEqual([{ network: undefined }]);
  });

  it('restores a version 1 session on the network it was stored with', async () => {
    const storage = new MemoryStorageAdapter();
    await storage.set(
      'wallet-state',
      JSON.stringify({
        version: 1,
        payload: { walletId: 'ledger', account: ACCOUNT, network: NETWORK, timestamp: Date.now() },
      })
    );
    const received: Array<ConnectOptions | undefined> = [];
    const manager = new WalletManager({ adapters: [createRecordingAdapter(received)], storage });

    await expect(manager.reconnect()).resolves.toEqual(ACCOUNT);
    expect(received).toEqual([{ network: 'testnet' }]);
  });
});

describe('WalletManager redirect logins', () => {
  const PAYMENT = { TransactionType: 'Payment' } as SubmittableTransaction;

  /** The wallet on the page its authorization returned to. */
  function returnedLogin(account: AccountInfo = ACCOUNT) {
    return {
      ...createFakeAdapter(),
      id: 'redirect',
      hasPendingConnection: () => true,
      connect: vi.fn<WalletAdapter['connect']>(async () => account),
    };
  }

  /**
   * Start a login that leaves the page: its connect() never settles there, and
   * the authorization returns to the next page load.
   */
  async function leavePageForLogin(
    storage: StorageAdapter,
    options?: ConnectOptions,
    adapters: WalletAdapter[] = []
  ): Promise<WalletManager> {
    const leaving = {
      ...createFakeAdapter(),
      id: 'redirect',
      hasPendingConnection: () => false,
      connect: vi.fn<WalletAdapter['connect']>(() => new Promise<AccountInfo>(() => {})),
    };
    const manager = new WalletManager({ adapters: [...adapters, leaving], storage });
    if (adapters.length > 0) await manager.reconnect();
    void manager.connect('redirect', options).catch(() => undefined);
    await vi.waitFor(() => expect(leaving.connect).toHaveBeenCalledOnce());
    return manager;
  }

  it('completes a first login on the network it was requested on', async () => {
    const storage = new MemoryStorageAdapter();
    await leavePageForLogin(storage, { network: 'testnet' });

    const returned = returnedLogin();
    const manager = new WalletManager({ adapters: [returned], storage });
    await expect(manager.reconnect()).resolves.toEqual(ACCOUNT);

    expect(returned.connect).toHaveBeenCalledExactlyOnceWith({ network: 'testnet' });
    expect(await new Storage(storage).loadState()).toMatchObject({
      walletId: 'redirect',
      requestedNetwork: 'testnet',
    });
    expect(await new Storage(storage).loadPendingConnection()).toBeNull();

    // The network stays the session's: a later switch blocks signing.
    returned.emitAdapterEvent('networkChanged', MAINNET);
    await expect(manager.sign(PAYMENT)).rejects.toMatchObject({
      code: WalletErrorCode.NETWORK_MISMATCH,
    });
    expect(returned.sign).not.toHaveBeenCalled();
  });

  it('refuses a returned login whose wallet is on another network than requested', async () => {
    const storage = new MemoryStorageAdapter();
    await leavePageForLogin(storage, { network: 'testnet' });

    const returned = returnedLogin({ ...ACCOUNT, network: MAINNET });
    const manager = new WalletManager({ adapters: [returned], storage });
    await expect(manager.reconnect()).resolves.toBeNull();

    expect(returned.connect).toHaveBeenCalledExactlyOnceWith({ network: 'testnet' });
    expect(returned.disconnect).toHaveBeenCalledOnce();
    expect(manager.connected).toBe(false);
    await expect(manager.sign(PAYMENT)).rejects.toMatchObject({
      code: WalletErrorCode.NOT_CONNECTED,
    });
    expect(await new Storage(storage).loadState()).toBeNull();
  });

  it('completes a login that replaces a retained session on the network it was requested on', async () => {
    const storage = new MemoryStorageAdapter();
    const stored = createFakeAdapter();
    await new WalletManager({ adapters: [stored], storage }).connect(stored.id);
    const timedOut = {
      ...createFakeAdapter(),
      keepsSessionOnRestoreTimeout: true,
      connect: vi.fn(async () => {
        throw createWalletError.operationTimeout('Session restore');
      }),
    };
    await leavePageForLogin(storage, { network: 'testnet' }, [timedOut]);
    expect((await new Storage(storage).loadState())?.pendingAuthorization).toBe('redirect');

    const retained = createFakeAdapter();
    const returned = returnedLogin();
    const manager = new WalletManager({ adapters: [retained, returned], storage });
    await expect(manager.reconnect()).resolves.toEqual(ACCOUNT);

    expect(manager.wallet).toBe(returned);
    expect(retained.connect).not.toHaveBeenCalled();
    expect(returned.connect).toHaveBeenCalledExactlyOnceWith({ network: 'testnet' });
    expect(await new Storage(storage).loadState()).toMatchObject({
      walletId: 'redirect',
      requestedNetwork: 'testnet',
    });
  });

  it('requests the configured network first, as a restore does', async () => {
    const storage = new MemoryStorageAdapter();
    await leavePageForLogin(storage, { network: 'devnet' });

    const returned = returnedLogin();
    const manager = new WalletManager({ adapters: [returned], storage, network: 'testnet' });
    await expect(manager.reconnect()).resolves.toEqual(ACCOUNT);

    expect(returned.connect).toHaveBeenCalledExactlyOnceWith({ network: 'testnet' });
  });

  it.each([
    ['expired', { walletId: 'redirect', timestamp: Date.now() - TIME.PENDING_CONNECTION_MAX_AGE }],
    ['for another wallet', { walletId: 'other', timestamp: Date.now() }],
    ['absent', null],
  ])('completes without a network when the pending login is %s', async (_reason, attempt) => {
    const storage = new MemoryStorageAdapter();
    if (attempt) {
      await new Storage(storage).savePendingConnection({ ...attempt, requestedNetwork: 'testnet' });
    }

    const returned = returnedLogin({ ...ACCOUNT, network: MAINNET });
    const manager = new WalletManager({ adapters: [returned], storage });
    await expect(manager.reconnect()).resolves.toEqual({ ...ACCOUNT, network: MAINNET });

    expect(returned.connect).toHaveBeenCalledExactlyOnceWith({ network: undefined });
  });

  it('forgets a pending login when it is cancelled', async () => {
    const storage = new MemoryStorageAdapter();
    const manager = await leavePageForLogin(storage, { network: 'testnet' });
    expect(await new Storage(storage).loadPendingConnection()).toMatchObject({
      walletId: 'redirect',
      requestedNetwork: 'testnet',
    });

    await manager.disconnect();

    expect(await new Storage(storage).loadPendingConnection()).toBeNull();
  });

  it('forgets a pending login once a session connects in its place', async () => {
    const storage = new MemoryStorageAdapter();
    const pending = { ...createFakeAdapter(), id: 'redirect', hasPendingConnection: () => false };
    const manager = new WalletManager({ adapters: [pending], storage });

    await manager.connect('redirect', { network: 'testnet' });

    expect(await new Storage(storage).loadPendingConnection()).toBeNull();
    expect(await new Storage(storage).loadState()).toMatchObject({ requestedNetwork: 'testnet' });
  });
});

describe('WalletManager network policy', () => {
  const PAYMENT = { TransactionType: 'Payment' } as SubmittableTransaction;

  async function connectedOnTestnet(options: { configured: boolean } = { configured: true }) {
    const adapter = createFakeAdapter();
    const manager = new WalletManager({
      adapters: [adapter],
      network: options.configured ? 'testnet' : undefined,
    });
    await manager.connect('fake', options.configured ? undefined : { network: 'testnet' });
    const onNetworkChanged = vi.fn();
    const onError = vi.fn();
    manager.on('networkChanged', onNetworkChanged);
    manager.on('error', onError);
    return { adapter, manager, onNetworkChanged, onError };
  }

  async function expectSigningBlocked(
    manager: WalletManager,
    adapter: ReturnType<typeof createFakeAdapter>
  ) {
    const mismatch = {
      code: WalletErrorCode.NETWORK_MISMATCH,
      message: 'Network mismatch. Expected "testnet" but wallet is connected to "mainnet".',
    };
    await expect(manager.sign(PAYMENT)).rejects.toMatchObject(mismatch);
    await expect(manager.signAndSubmit(PAYMENT)).rejects.toMatchObject(mismatch);
    await expect(manager.signMessage('hello')).rejects.toMatchObject(mismatch);
    expect(adapter.sign).not.toHaveBeenCalled();
    expect(adapter.signAndSubmit).not.toHaveBeenCalled();
    expect(adapter.signMessage).not.toHaveBeenCalled();
  }

  it.each([
    ['the configured network', { configured: true }],
    ['a network requested for this connection', { configured: false }],
  ])(
    'blocks signing after the wallet leaves %s and recovers when it returns',
    async (_label, options) => {
      const { adapter, manager, onNetworkChanged, onError } = await connectedOnTestnet(options);
      expect(manager.networkMismatch).toBeNull();

      adapter.emitAdapterEvent('networkChanged', MAINNET);

      expect(manager.connected).toBe(true);
      expect(manager.account?.network).toEqual(MAINNET);
      expect(onNetworkChanged).toHaveBeenCalledWith(MAINNET);
      expect(onError).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ code: WalletErrorCode.NETWORK_MISMATCH })
      );
      expect(manager.networkMismatch).toMatchObject({
        code: WalletErrorCode.NETWORK_MISMATCH,
        message: 'Network mismatch. Expected "testnet" but wallet is connected to "mainnet".',
      });
      await expectSigningBlocked(manager, adapter);

      adapter.emitAdapterEvent('networkChanged', NETWORK);

      expect(manager.networkMismatch).toBeNull();
      await expect(manager.sign(PAYMENT)).resolves.toMatchObject({ hash: '0xhash' });
      await expect(manager.signMessage('hello')).resolves.toMatchObject({ signature: '0xsig' });
      expect(onError).toHaveBeenCalledOnce();

      adapter.emitAdapterEvent('networkChanged', MAINNET);
      await manager.disconnect();
      expect(manager.networkMismatch).toBeNull();
    }
  );

  it('applies the requested network to account events that carry a network', async () => {
    const { adapter, manager, onError } = await connectedOnTestnet();

    adapter.emitAdapterEvent('accountChanged', { ...ACCOUNT, network: MAINNET });

    expect(onError).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ code: WalletErrorCode.NETWORK_MISMATCH })
    );
    await expectSigningBlocked(manager, adapter);
  });

  it('reports one switch once when the wallet emits it as an account and a network change', async () => {
    const { adapter, manager, onNetworkChanged, onError } = await connectedOnTestnet();

    // WalletConnect reports a chain switch through both events.
    adapter.emitAdapterEvent('accountChanged', { ...ACCOUNT, network: MAINNET });
    adapter.emitAdapterEvent('networkChanged', MAINNET);

    expect(onNetworkChanged).toHaveBeenCalledWith(MAINNET);
    expect(onError).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ code: WalletErrorCode.NETWORK_MISMATCH })
    );
    await expectSigningBlocked(manager, adapter);

    // A switch to yet another network is a new mismatch.
    const devnet: NetworkInfo = { id: 'devnet', name: 'Devnet', wss: 'wss://devnet' };
    adapter.emitAdapterEvent('networkChanged', devnet);
    expect(onError).toHaveBeenCalledTimes(2);
    expect(onError).toHaveBeenLastCalledWith(
      expect.objectContaining({
        message: 'Network mismatch. Expected "testnet" but wallet is connected to "devnet".',
      })
    );
  });

  it('applies the requested network to live account refreshes', async () => {
    const { adapter, manager, onNetworkChanged, onError } = await connectedOnTestnet();
    adapter.fetchAccount = vi.fn(async () => ({ ...ACCOUNT, network: MAINNET }));

    await expect(manager.fetchAccount()).resolves.toEqual({ ...ACCOUNT, network: MAINNET });

    expect(onNetworkChanged).toHaveBeenCalledWith(MAINNET);
    expect(onError).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ code: WalletErrorCode.NETWORK_MISMATCH })
    );
    await expectSigningBlocked(manager, adapter);
  });

  it('keeps adopting wallet network changes when no network was requested', async () => {
    const adapter = createFakeAdapter();
    const manager = new WalletManager({ adapters: [adapter] });
    await manager.connect('fake');
    const onNetworkChanged = vi.fn();
    const onError = vi.fn();
    manager.on('networkChanged', onNetworkChanged);
    manager.on('error', onError);

    adapter.emitAdapterEvent('networkChanged', MAINNET);

    expect(onNetworkChanged).toHaveBeenCalledWith(MAINNET);
    expect(onError).not.toHaveBeenCalled();
    await expect(manager.sign(PAYMENT)).resolves.toMatchObject({ hash: '0xhash' });
  });
});
