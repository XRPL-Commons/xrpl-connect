import { test, afterEach } from 'vite-plus/test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Wallet, decode } from 'xrpl';
import { sign } from 'ripple-keypairs';
import { MemoryStorageAdapter, WalletManager, STANDARD_NETWORKS } from '@xrpl-connect/core';
import { OndexAdapter } from '../src/index';

const originalWindow = globalThis.window;
afterEach(() => {
  if (originalWindow) globalThis.window = originalWindow;
  else delete globalThis.window;
});

const wallet = Wallet.generate();
const address = wallet.classicAddress;
const payment = {
  TransactionType: 'Payment',
  Account: address,
  Destination: Wallet.generate().classicAddress,
  Amount: '1',
};
const location = new URL('https://app.example/');
function respond({ method, params }) {
  if (method === 'ondex_signIn') {
    return {
      ...params,
      signature: sign(params.messageHex, wallet.privateKey),
      publicKey: wallet.publicKey,
    };
  }
  assert.equal(method, 'xrpl_signTransaction');
  assert.equal(params.autofill, true);
  const signed = wallet.sign({
    ...params.tx_json,
    Fee: '12',
    Sequence: 4,
    LastLedgerSequence: 900,
  });
  return {
    ...signed,
    tx_json: decode(signed.tx_blob),
    ...(params.submit ? { engine_result: 'tesSUCCESS' } : {}),
  };
}
function extension(chainId = 'xrpl:0', answer = respond) {
  const calls = [];
  let authorized = false;
  const provider = Object.assign(new EventEmitter(), {
    isOndex: true,
    calls,
    async request(request) {
      calls.push(request.method);
      if (request.method === 'ondex_getNetwork') return { chainId };
      if (request.method === 'xrpl_requestAccounts') {
        authorized = true;
        return { accounts: [address] };
      }
      if (request.method === 'xrpl_getAccounts') return authorized ? [address] : [];
      if (request.method === 'ondex_disconnect') return;
      return answer(request);
    },
  });
  globalThis.window = { location, ondex: provider };
  return provider;
}
function mobile(chain = 'xrpl:0') {
  globalThis.window = { location };
  const session = {
    topic: 'fixture',
    expiry: Date.now() / 1000 + 60,
    self: { metadata: { url: location.origin } },
    namespaces: {
      xrpl: {
        accounts: [chain + ':' + address],
        chains: [chain],
        methods: ['xrpl_signTransaction', 'ondex_signIn'],
      },
    },
  };
  return Object.assign(new EventEmitter(), {
    events: new EventEmitter(),
    session: { get: () => session, getAll: () => [session] },
    closed: [],
    core: { pairing: { disconnect: async () => {} } },
    connect: async ({ requiredNamespaces }) => {
      assert.deepEqual(requiredNamespaces.xrpl.chains, [chain]);
      assert.deepEqual(requiredNamespaces.xrpl.methods, session.namespaces.xrpl.methods);
      return { uri: 'wc:fixture@2?relay-protocol=irn', approval: async () => session };
    },
    disconnect: async function ({ topic }) {
      this.closed.push(topic);
    },
    request: async ({ request, chainId }) => {
      assert.equal(chainId, chain);
      const result = respond(request);
      if (result.tx_json) result.tx_json.hash = result.hash;
      return result;
    },
  });
}
function manager(adapter, storage = new MemoryStorageAdapter()) {
  return new WalletManager({ adapters: [adapter], storage });
}

test('loads without browser globals', async () => {
  delete globalThis.window;
  assert.equal(await new OndexAdapter().isAvailable(), false);
});
for (const [network, info] of Object.entries(STANDARD_NETWORKS)) {
  test(network + ' WalletManager with the injected extension', async () => {
    const provider = extension(info.walletConnectId);
    const adapter = new OndexAdapter();
    const api = manager(adapter);
    assert.equal((await api.connect('ondex', { network })).address, address);
    assert.equal((await api.sign(payment)).signerAddress, address);
    assert.ok((await api.signAndSubmit(payment)).hash);
    await api.disconnect();
    assert.ok(provider.calls.includes('ondex_disconnect'));
    assert.equal(provider.listenerCount('accountsChanged'), 0);
  });
  test(network + ' QR, link, sign, submit and expire', async () => {
    const client = mobile(info.walletConnectId);
    const adapter = new OndexAdapter({ client });
    const prompts = [];
    adapter.onAuthPrompt((prompt) => prompts.push(prompt));
    const api = manager(adapter);
    await api.connect('ondex', { network });
    assert.equal(new URL(prompts[0].url).searchParams.get('uri'), prompts[0].qrCode);
    assert.match(adapter.getDeepLinkURI(prompts[0].qrCode), /^ondex:\/\/wc\?uri=/);
    assert.equal(prompts.at(-1), null);
    assert.ok((await api.sign(payment)).hash);
    assert.ok((await api.signAndSubmit(payment)).hash);
    client.events.emit('session_expire', { topic: 'fixture' });
    assert.equal(await adapter.getAccount(), null);
    assert.equal(client.events.listenerCount('session_event'), 0);
  });
}
test('restores the same approved extension account without prompting', async () => {
  const provider = extension();
  const storage = new MemoryStorageAdapter();
  await manager(new OndexAdapter(), storage).connect('ondex');
  const second = manager(new OndexAdapter(), storage);
  assert.equal((await second.reconnect()).address, address);
  assert.equal(provider.calls.filter((name) => name === 'xrpl_requestAccounts').length, 1);
});
test('restores a matching mobile session without issuing another pairing', async () => {
  const client = mobile();
  const storage = new MemoryStorageAdapter();
  await manager(new OndexAdapter({ client }), storage).connect('ondex');
  client.connect = async () => assert.fail('unexpected pairing');
  assert.equal((await manager(new OndexAdapter({ client }), storage).reconnect()).address, address);
});
test('rejects mismatched networks and account changes', async () => {
  const provider = extension();
  const adapter = new OndexAdapter();
  await assert.rejects(adapter.connect({ network: 'testnet' }));
  await adapter.connect();
  provider.emit('accountsChanged', []);
  await assert.rejects(adapter.sign(payment));
  await adapter.connect();
  provider.emit('chainChanged', 'xrpl:1');
  assert.equal(await adapter.getAccount(), null);
});
test('checks domain-bound authentication for both transports', async () => {
  const challenge = {
    nonce: 'test_challenge',
    issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  };
  for (const transport of ['extension', 'mobile']) {
    const client = transport === 'mobile' ? mobile() : undefined;
    if (!client) extension();
    const adapter = new OndexAdapter({ client });
    await adapter.connect();
    assert.equal((await adapter.signIn(challenge)).domain, location.hostname);
    await assert.rejects(adapter.signMessage('unbound'));
    await adapter.disconnect();
  }
  extension('xrpl:0', (req) => ({ ...respond(req), nonce: 'other_nonce' }));
  const adapter = new OndexAdapter();
  await adapter.connect();
  await assert.rejects(adapter.signIn(challenge));
});
test('cancel closes late session approval', async () => {
  const client = mobile();
  const adapter = new OndexAdapter({ client });
  adapter.onAuthPrompt((prompt) => prompt?.cancel());
  await assert.rejects(adapter.connect());
  assert.deepEqual(client.closed, ['fixture']);
  assert.equal(await adapter.getAccount(), null);
});
test('rejects inconsistent results and retains the transaction hash for reconciliation', async () => {
  for (const change of [
    { hash: '0'.repeat(64) },
    { engine_result: 'tecFAILED_PROCESSING' },
    { txResult: 'tecFAILED_PROCESSING' },
  ]) {
    extension('xrpl:0', (req) => ({ ...respond(req), ...change }));
    const adapter = new OndexAdapter();
    await adapter.connect();
    await assert.rejects(adapter.signAndSubmit(payment), (error) => Boolean(error.transactionHash));
  }
});
test('rejects changes to the requested ledger fields', async () => {
  extension();
  const adapter = new OndexAdapter();
  await adapter.connect();
  for (const field of [{ Fee: '11' }, { Sequence: 2 }, { LastLedgerSequence: 901 }]) {
    await assert.rejects(adapter.signAndSubmit({ ...payment, ...field }));
  }
});
test('reports user cancellation and blocks unsupported multisigning before dispatch', async () => {
  const provider = extension('xrpl:0', () => {
    throw Object.assign(new Error(), { code: 'USER_REJECTED' });
  });
  const adapter = new OndexAdapter();
  await adapter.connect();
  await assert.rejects(adapter.sign({ ...payment, SigningPubKey: '' }));
  assert.equal(provider.calls.includes('xrpl_signTransaction'), false);
  await assert.rejects(adapter.sign(payment), { code: 'SIGN_REJECTED' });
});

test('ignores events from other sessions and drops revoked mobile grants', async () => {
  const client = mobile();
  const adapter = new OndexAdapter({ client });
  await adapter.connect();
  const params = { chainId: 'xrpl:0', event: { name: 'accountsChanged', data: [] } };
  client.events.emit('session_event', { topic: 'unrelated', params });
  assert.equal((await adapter.getAccount()).address, address);
  client.events.emit('session_event', { topic: 'fixture', params });
  assert.equal(await adapter.getAccount(), null);
  await assert.rejects(adapter.sign(payment));
});

test('rejects a session update removing the approved signing method', async () => {
  const client = mobile();
  const adapter = new OndexAdapter({ client });
  await adapter.connect();
  const { xrpl } = client.session.get().namespaces;
  client.events.emit('session_update', {
    topic: 'fixture',
    params: { namespaces: { xrpl: { ...xrpl, methods: ['ondex_signIn'] } } },
  });
  assert.equal(await adapter.getAccount(), null);
});

test('never restores an ambiguous, foreign or expired mobile session', async () => {
  const client = mobile();
  const adapter = new OndexAdapter({ client });
  const session = client.session.get();
  const restore = { restoreTransport: 'mobile', restoreAddress: address, skipRequestAccess: true };
  for (const sessions of [
    [session, session],
    [{ ...session, self: { metadata: { url: 'https://other.example' } } }],
    [{ ...session, expiry: 1 }],
  ]) {
    client.session.getAll = () => sessions;
    await assert.rejects(adapter.connect(restore));
    assert.equal(await adapter.getAccount(), null);
  }
});
