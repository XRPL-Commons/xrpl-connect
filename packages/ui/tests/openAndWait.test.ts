import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import '../src/register';
import { MemoryStorageAdapter, WalletManager } from '@xrpl-connect/core';
import type { AccountInfo, NetworkInfo, WalletAdapter } from '@xrpl-connect/core';

const NETWORK: NetworkInfo = { id: 'testnet', name: 'Testnet', wss: 'wss://example' };
const ACCOUNT: AccountInfo = { address: 'rTestAddress00000000000000000000000', network: NETWORK };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function fakeAdapter(
  id = 'fake',
  account: AccountInfo = ACCOUNT,
  isAvailable: WalletAdapter['isAvailable'] = async () => true
): WalletAdapter {
  return {
    id,
    name: `Fake Wallet ${id}`,
    isAvailable,
    connect: async () => account,
    disconnect: async () => {},
    getAccount: async () => account,
    getNetwork: async () => NETWORK,
    sign: async () => ({ hash: '' }),
    signAndSubmit: async () => ({ hash: '' }),
    signMessage: async () => ({ message: '', signature: '', publicKey: '' }),
  };
}

function createManager(adapters: WalletAdapter[]): WalletManager {
  return new WalletManager({ adapters, storage: new MemoryStorageAdapter() });
}

function mountConnector(manager: WalletManager) {
  const element = document.createElement('xrpl-wallet-connector');
  document.body.appendChild(element);
  element.setWalletManager(manager);
  return element;
}

async function flushPromises(): Promise<void> {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
}

describe('<xrpl-wallet-connector>.openAndWait()', () => {
  afterEach(() => {
    document
      .querySelectorAll(
        'xrpl-wallet-connector, [data-xrpl-overlay-portal], [data-xrpl-account-modal-portal]'
      )
      .forEach((element) => element.remove());
  });

  it('resolves with the account once a wallet connects', async () => {
    const manager = createManager([fakeAdapter()]);
    const element = mountConnector(manager);

    const pending = element.openAndWait();
    await manager.connect('fake');

    await expect(pending).resolves.toEqual(ACCOUNT);
  });

  it('rejects when the modal closes and does not emit a late open event', async () => {
    const availability = deferred<boolean>();
    const isAvailable = vi.fn<WalletAdapter['isAvailable']>(() => availability.promise);
    const element = mountConnector(createManager([fakeAdapter('fake', ACCOUNT, isAvailable)]));
    const onOpen = vi.fn();
    element.addEventListener('open', onOpen);

    const pending = element.openAndWait();
    element.close();
    await expect(pending).rejects.toThrow(/closed/i);

    availability.resolve(true);
    await flushPromises();
    expect(onOpen).toHaveBeenCalledOnce();
    expect(document.body.style.overflow).toBe('');
  });

  it('resolves immediately when a wallet is already connected', async () => {
    const manager = createManager([fakeAdapter()]);
    await manager.connect('fake');
    const element = mountConnector(manager);

    await expect(element.openAndWait()).resolves.toEqual(ACCOUNT);
  });

  it('rejects immediately when no WalletManager has been set', async () => {
    const element = document.createElement('xrpl-wallet-connector');
    document.body.appendChild(element);

    await expect(element.openAndWait()).rejects.toThrow(/WalletManager/i);
  });

  it('follows a replacement manager and ignores the detached manager', async () => {
    const oldAccount = { ...ACCOUNT, address: 'rOldManager' };
    const newAccount = { ...ACCOUNT, address: 'rNewManager' };
    const oldManager = createManager([fakeAdapter('old', oldAccount)]);
    const newManager = createManager([fakeAdapter('new', newAccount)]);
    const element = mountConnector(oldManager);

    const pending = element.openAndWait();
    element.setWalletManager(newManager);
    expect(oldManager.listenerCount('connect')).toBe(0);
    await newManager.connect('new');

    await expect(pending).resolves.toEqual(newAccount);
    await oldManager.connect('old');
    expect(oldManager.listenerCount('connect')).toBe(0);
  });

  it('resolves when the replacement manager is already connected', async () => {
    const replacementAccount = { ...ACCOUNT, address: 'rReplacement' };
    const oldManager = createManager([fakeAdapter('old')]);
    const replacement = createManager([fakeAdapter('replacement', replacementAccount)]);
    await replacement.connect('replacement');
    const element = mountConnector(oldManager);

    const pending = element.openAndWait();
    element.setWalletManager(replacement);

    await expect(pending).resolves.toEqual(replacementAccount);
  });

  it('rejects on unmount, releases handlers, and works after remount', async () => {
    const manager = createManager([fakeAdapter()]);
    const element = mountConnector(manager);
    const pending = element.openAndWait();

    element.remove();

    await expect(pending).rejects.toThrow(/disconnected/i);
    expect(manager.listenerCount('connect')).toBe(0);

    document.body.appendChild(element);
    const resumed = element.openAndWait();
    expect(manager.listenerCount('connect')).toBe(1);
    await manager.connect('fake');
    await expect(resumed).resolves.toEqual(ACCOUNT);
  });

  it('coalesces concurrent waits into one modal open and resolves all callers', async () => {
    const availability = deferred<boolean>();
    const isAvailable = vi
      .fn<WalletAdapter['isAvailable']>()
      .mockReturnValueOnce(availability.promise)
      .mockResolvedValue(true);
    const manager = createManager([fakeAdapter('fake', ACCOUNT, isAvailable)]);
    const element = mountConnector(manager);
    const onOpen = vi.fn();
    element.addEventListener('open', onOpen);

    const first = element.openAndWait();
    const second = element.openAndWait();
    expect(isAvailable).toHaveBeenCalledTimes(1);

    availability.resolve(true);
    await flushPromises();
    expect(onOpen).toHaveBeenCalledTimes(1);
    await manager.connect('fake');

    await expect(first).resolves.toEqual(ACCOUNT);
    await expect(second).resolves.toEqual(ACCOUNT);
  });

  it('selects a targeted login method once while coalescing same-method waits', async () => {
    vi.useFakeTimers();
    try {
      const getLoginMethods = vi.fn<NonNullable<WalletAdapter['getLoginMethods']>>(async () => [
        { id: 'email', label: 'Email', connectOptions: { loginMethod: 'email' } },
      ]);
      const connect = vi.fn(async () => ACCOUNT);
      const adapter = { ...fakeAdapter('privy'), getLoginMethods, connect };
      const element = mountConnector(createManager([adapter]));
      const socialLoginIds: unknown[] = [];
      for (const type of ['connecting', 'connected']) {
        element.addEventListener(type, (event) => {
          const id = (event as CustomEvent<{ socialLoginId?: string }>).detail?.socialLoginId;
          if (id !== undefined) socialLoginIds.push(id);
        });
      }

      const first = element.openAndWait({ loginMethod: 'email' });
      const second = element.openAndWait({ loginMethod: 'email' });
      await vi.advanceTimersByTimeAsync(1000);
      await flushPromises();

      expect(getLoginMethods).toHaveBeenCalledOnce();
      expect(connect).toHaveBeenCalledOnce();
      // The same id the chooser reports for this discovered method.
      expect(socialLoginIds.length).toBeGreaterThan(0);
      expect(new Set(socialLoginIds)).toEqual(new Set(['discovered:privy:email']));
      await expect(first).resolves.toEqual(ACCOUNT);
      await expect(second).resolves.toEqual(ACCOUNT);
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels targeted discovery when the modal closes or the user opens the picker', async () => {
    const methods = deferred<readonly { id: string; label: string }[]>();
    const getLoginMethods = vi.fn(() => methods.promise);
    const connect = vi.fn(async () => ACCOUNT);
    const adapter = { ...fakeAdapter('privy'), getLoginMethods, connect };
    const element = mountConnector(createManager([adapter]));

    const pending = element.openAndWait({ loginMethod: 'email' });
    await flushPromises();
    (element as unknown as { showWalletList(): void }).showWalletList();
    methods.resolve([{ id: 'email', label: 'Email' }]);
    await flushPromises();

    expect(connect).not.toHaveBeenCalled();
    element.close();
    await expect(pending).rejects.toThrow(/closed/i);
  });

  it('restarts targeted discovery for a replacement manager without starting the old wallet', async () => {
    vi.useFakeTimers();
    try {
      const oldMethods = deferred<readonly { id: string; label: string }[]>();
      const oldConnect = vi.fn(async () => ({ ...ACCOUNT, address: 'rOld' }));
      const oldAdapter = {
        ...fakeAdapter('old', { ...ACCOUNT, address: 'rOld' }),
        getLoginMethods: vi.fn(() => oldMethods.promise),
        connect: oldConnect,
      };
      const newConnect = vi.fn(async () => ({ ...ACCOUNT, address: 'rNew' }));
      const newAdapter = {
        ...fakeAdapter('new', { ...ACCOUNT, address: 'rNew' }),
        getLoginMethods: vi.fn(async () => [{ id: 'email', label: 'Email' }]),
        connect: newConnect,
      };
      const element = mountConnector(createManager([oldAdapter]));
      const pending = element.openAndWait({ loginMethod: 'email' });
      await flushPromises();

      element.setWalletManager(createManager([newAdapter]));
      await vi.advanceTimersByTimeAsync(1000);
      await flushPromises();
      await expect(pending).resolves.toEqual({ ...ACCOUNT, address: 'rNew' });
      expect(newConnect).toHaveBeenCalledOnce();

      oldMethods.resolve([{ id: 'email', label: 'Email' }]);
      await flushPromises();
      expect(oldConnect).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses a targeted login method while another connection is in progress', async () => {
    const pendingConnect = deferred<AccountInfo>();
    const other = { ...fakeAdapter('other'), connect: () => pendingConnect.promise };
    const getLoginMethods = vi.fn(async () => [{ id: 'email', label: 'Email' }]);
    const privy = { ...fakeAdapter('privy'), getLoginMethods };
    const manager = createManager([other, privy]);
    const element = mountConnector(manager);

    const connecting = manager.connect('other');
    await expect(element.openAndWait({ loginMethod: 'email' })).rejects.toThrow(/in progress/i);
    expect(getLoginMethods).not.toHaveBeenCalled();

    pendingConnect.resolve(ACCOUNT);
    await connecting;
  });

  it('accepts a different login method after the requested one failed', async () => {
    vi.useFakeTimers();
    try {
      const getLoginMethods = vi.fn(async () => [
        { id: 'google', label: 'Google', connectOptions: { loginMethod: 'google' } },
        { id: 'email', label: 'Email', connectOptions: { loginMethod: 'email' } },
      ]);
      const connect = vi
        .fn<WalletAdapter['connect']>()
        .mockRejectedValueOnce(new Error('OAuth prompt was closed'))
        .mockResolvedValue(ACCOUNT);
      const adapter = { ...fakeAdapter('privy'), getLoginMethods, connect };
      const element = mountConnector(createManager([adapter]));

      const google = element.openAndWait({ loginMethod: 'google' });
      await vi.advanceTimersByTimeAsync(1000);
      await flushPromises();
      expect(connect).toHaveBeenCalledOnce();

      const email = element.openAndWait({ loginMethod: 'email' });
      await vi.advanceTimersByTimeAsync(1000);
      await flushPromises();
      expect(connect).toHaveBeenLastCalledWith(expect.objectContaining({ loginMethod: 'email' }));
      await expect(email).resolves.toEqual(ACCOUNT);
      await expect(google).resolves.toEqual(ACCOUNT);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects a requested social login whose adapter cannot start it', async () => {
    const connect = vi.fn(async () => ACCOUNT);
    const privy = {
      ...fakeAdapter('privy'),
      connect,
      getMissingConfiguration: () => ['appId'],
    };
    const element = mountConnector(createManager([privy]));
    element.socialLogins = [{ id: 'google', label: 'Google', adapterId: 'privy' }];

    await expect(element.openAndWait({ loginMethod: 'google' })).rejects.toThrow(
      'Sign-in method "google" is not available.'
    );
    expect(connect).not.toHaveBeenCalled();
  });

  it('keeps callers that did not request a failed login method waiting', async () => {
    const adapter = {
      ...fakeAdapter('privy'),
      getLoginMethods: async () => [{ id: 'email', label: 'Email' }],
    };
    const manager = createManager([adapter]);
    const element = mountConnector(manager);

    const plain = element.openAndWait();
    await expect(element.openAndWait({ loginMethod: 'gogle' })).rejects.toThrow(/not available/i);
    let settled = false;
    void plain.then(
      () => (settled = true),
      () => (settled = true)
    );
    await flushPromises();
    expect(settled).toBe(false);

    await manager.connect('privy');
    await expect(plain).resolves.toEqual(ACCOUNT);
  });

  it('rejects an ambiguous login label instead of choosing an adapter arbitrarily', async () => {
    const first = {
      ...fakeAdapter('first'),
      getLoginMethods: async () => [{ id: 'first-email', label: 'Email' }],
    };
    const second = {
      ...fakeAdapter('second'),
      getLoginMethods: async () => [{ id: 'second-email', label: 'Email' }],
    };
    const element = mountConnector(createManager([first, second]));

    await expect(element.openAndWait({ loginMethod: 'Email' })).rejects.toThrow(/ambiguous/i);
  });

  it('resolves a connection that completes while availability is still pending', async () => {
    const availability = deferred<boolean>();
    const isAvailable = vi
      .fn<WalletAdapter['isAvailable']>()
      .mockReturnValueOnce(availability.promise)
      .mockResolvedValue(true);
    const manager = createManager([fakeAdapter('fake', ACCOUNT, isAvailable)]);
    const element = mountConnector(manager);
    const onOpen = vi.fn();
    element.addEventListener('open', onOpen);

    const pending = element.openAndWait();
    await manager.connect('fake');
    await expect(pending).resolves.toEqual(ACCOUNT);

    availability.resolve(true);
    await flushPromises();
    expect(onOpen).toHaveBeenCalledOnce();
    expect(document.body.style.overflow).toBe('');
  });
});
