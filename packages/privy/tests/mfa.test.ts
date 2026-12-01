import { describe, expect, it, vi } from 'vite-plus/test';
import { PrivyMfaController } from '../src/mfa';

type Deferred = {
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
};

function deferred(): Deferred {
  return { resolve: vi.fn(), reject: vi.fn() };
}

function credential(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const bytes = new Uint8Array([1, 2, 3]).buffer;
  return {
    id: 'credential-id',
    rawId: bytes,
    type: 'public-key',
    response: {
      clientDataJSON: bytes,
      authenticatorData: bytes,
      signature: bytes,
      userHandle: null,
      ...overrides,
    },
    getClientExtensionResults: () => ({}),
  };
}

function clientFixture() {
  let listener: (() => void) | undefined;
  const rootPromise = { current: null as Deferred | null };
  const submitPromise = { current: null as Deferred | null };
  const passkey = {
    generateRegistrationOptions: vi.fn(function (this: unknown, relyingParty?: string) {
      expect(this).toBe(passkey);
      return Promise.resolve({
        options: {
          challenge: 'AQI',
          rp: { name: 'Wallet', id: 'wallet.example' },
          user: { id: 'AwQ', name: 'user@example.com', display_name: 'User' },
          pub_key_cred_params: [{ alg: -7 }],
          relying_party: relyingParty,
        },
      });
    }),
    linkWithPasskey: vi.fn(function (this: unknown, response: unknown, relyingParty?: string) {
      expect(this).toBe(passkey);
      expect(relyingParty).toBe('https://wallet.example');
      expect(response).toMatchObject({ id: 'credential-id', type: 'public-key' });
      return Promise.resolve({});
    }),
  };
  const mfaPasskey = {
    generateAuthenticationOptions: vi.fn(function (this: unknown, args: Record<string, unknown>) {
      expect(this).toBe(mfaPasskey);
      expect(args).toEqual({ relying_party: 'https://wallet.example' });
      return Promise.resolve({
        options: {
          challenge: 'AQI',
          rp_id: 'wallet.example',
          user_verification: 'required',
        },
      });
    }),
  };
  const client = {
    auth: { passkey },
    mfa: {
      passkey: mfaPasskey,
      submitEnrollMfa: vi.fn().mockResolvedValue(undefined),
    },
    user: {
      get: vi.fn().mockResolvedValue({
        user: {
          linked_accounts: [{ type: 'passkey', credential_id: 'credential-id' }],
          mfa_methods: [{ type: 'passkey' }],
        },
      }),
    },
    mfaPromises: {
      rootPromise,
      submitPromise,
      on: vi.fn((_event: 'mfaRequired', callback: () => void) => {
        listener = callback;
      }),
      off: vi.fn(),
    },
  };
  return {
    client,
    rootPromise,
    submitPromise,
    emitMfaRequired(): void {
      if (!listener) throw new Error('MFA listener was not attached');
      listener();
    },
  };
}

describe('Privy transaction MFA', () => {
  it('captures the deferred assigned after js-sdk-core emits and preserves method receivers', async () => {
    const fixture = clientFixture();
    const prompts: Array<Record<string, unknown> | null> = [];
    const controller = new PrivyMfaController(
      'prompt',
      (prompt) => {
        prompts.push(prompt as Record<string, unknown> | null);
        return true;
      },
      () => 'https://wallet.example',
      1_000
    );
    controller.attach(fixture.client);
    const invocation = controller.beginInvocation();

    const challenge = deferred();
    fixture.emitMfaRequired();
    // The pinned SDK emits before assigning rootPromise.current.
    fixture.rootPromise.current = challenge;

    await vi.waitFor(() => expect(prompts.some((prompt) => prompt !== null)).toBe(true));
    const prompt = prompts[0];
    expect(prompt?.kind).toBe('mfa');
    const get = vi.fn().mockResolvedValue(credential());
    vi.stubGlobal('navigator', { credentials: { get } });
    await (prompt?.submit as (values: Record<string, string>) => Promise<void>)({});

    await vi.waitFor(() =>
      expect(challenge.resolve).toHaveBeenCalledWith(
        expect.objectContaining({
          mfaMethod: 'passkey',
          relyingParty: 'https://wallet.example',
          mfaCode: expect.objectContaining({
            raw_id: 'AQID',
            response: expect.objectContaining({ client_data_json: 'AQID' }),
          }),
        })
      )
    );
    expect(get).toHaveBeenCalledWith(
      expect.objectContaining({
        publicKey: expect.objectContaining({
          challenge: expect.any(Uint8Array),
          rpId: 'wallet.example',
        }),
      })
    );
    // A bad assertion makes js-sdk-core install a replacement root deferred
    // without another event; the enclosing request must be able to reject it.
    const retry = deferred();
    fixture.rootPromise.current = retry;
    controller.abandonInvocation(invocation);
    expect(retry.reject).toHaveBeenCalledWith(expect.objectContaining({ reason: 'mfa_timeout' }));
    controller.finishInvocation(invocation);
    vi.unstubAllGlobals();
  });

  it('keeps the timeout reason when a pending challenge is abandoned', async () => {
    const fixture = clientFixture();
    fixture.client.mfa.passkey.generateAuthenticationOptions.mockImplementation(
      () => new Promise(() => undefined)
    );
    const controller = new PrivyMfaController(
      'prompt',
      () => true,
      () => 'https://wallet.example',
      1_000
    );
    controller.attach(fixture.client);
    const invocation = controller.beginInvocation();

    const challenge = deferred();
    fixture.emitMfaRequired();
    fixture.rootPromise.current = challenge;
    await vi.waitFor(() =>
      expect(fixture.client.mfa.passkey.generateAuthenticationOptions).toHaveBeenCalled()
    );

    controller.abandonInvocation(invocation);
    // Let the aborted challenge settle before the signing request reads its reason.
    await vi.waitFor(() => expect(challenge.reject).toHaveBeenCalledTimes(2));
    for (const [error] of vi.mocked(challenge.reject).mock.calls) {
      expect(error).toMatchObject({ reason: 'mfa_timeout', code: 'OPERATION_TIMEOUT' });
    }
    expect(controller.finishInvocation(invocation)).toBe('mfa_timeout');
  });

  it('rejects an MFA event that arrives after its signing request timed out without showing a prompt', async () => {
    const fixture = clientFixture();
    const prompts: Array<Record<string, unknown> | null> = [];
    const controller = new PrivyMfaController(
      'prompt',
      (prompt) => {
        prompts.push(prompt as Record<string, unknown> | null);
        return true;
      },
      () => 'https://wallet.example',
      1_000
    );
    controller.attach(fixture.client);
    const invocation = controller.beginInvocation();
    controller.abandonInvocation(invocation);

    const challenge = deferred();
    fixture.emitMfaRequired();
    fixture.rootPromise.current = challenge;

    await vi.waitFor(() =>
      expect(challenge.reject).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'mfa_timeout' })
      )
    );
    expect(prompts.filter((prompt) => prompt !== null)).toHaveLength(0);
    controller.finishInvocation(invocation);
  });

  it('turns a pinned SDK invalid assertion retry into an immediate structured MFA failure', async () => {
    const fixture = clientFixture();
    const prompts: Array<Record<string, unknown> | null> = [];
    const controller = new PrivyMfaController(
      'prompt',
      (prompt) => {
        prompts.push(prompt as Record<string, unknown> | null);
        return true;
      },
      () => 'https://wallet.example',
      1_000
    );
    controller.attach(fixture.client);
    const invocation = controller.beginInvocation();
    const challenge = deferred();
    fixture.emitMfaRequired();
    fixture.rootPromise.current = challenge;
    await vi.waitFor(() => expect(prompts.some((prompt) => prompt !== null)).toBe(true));

    vi.stubGlobal('navigator', { credentials: { get: vi.fn().mockResolvedValue(credential()) } });
    fixture.submitPromise.current = deferred();
    const prompt = prompts.find((value) => value !== null);
    await (prompt?.submit as () => Promise<void>)();
    await vi.waitFor(() => expect(challenge.resolve).toHaveBeenCalledOnce());

    const replacement = deferred();
    const invalid = Object.assign(new Error('MFA verification failed'), {
      type: 'missing_or_invalid_mfa',
    });
    const submit = fixture.submitPromise.current!;
    submit.reject(invalid);
    // The real SDK installs this replacement synchronously after rejecting its
    // submit deferred and does not emit another mfaRequired event.
    fixture.rootPromise.current = replacement;

    await vi.waitFor(() =>
      expect(replacement.reject).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'mfa_required' })
      )
    );
    expect(prompts.filter((value) => value !== null)).toHaveLength(1);
    expect(controller.finishInvocation(invocation)).toBe('mfa_required');
    vi.unstubAllGlobals();
  });

  it.each([
    ['submitted', () => undefined],
    ['rejected', () => new Error('enrollment failed')],
  ])(
    'releases a challenge outside a signature once its submission is %s',
    async (_label, outcome) => {
      const fixture = clientFixture();
      const prompts: Array<Record<string, unknown> | null> = [];
      const controller = new PrivyMfaController(
        'prompt',
        (prompt) => {
          prompts.push(prompt as Record<string, unknown> | null);
          return true;
        },
        () => 'https://wallet.example',
        1_000
      );
      controller.attach(fixture.client);
      vi.stubGlobal('navigator', {
        credentials: { get: vi.fn().mockResolvedValue(credential()) },
      });

      // A challenge raised by passkey enrollment has no signing invocation.
      const challenge = deferred();
      fixture.emitMfaRequired();
      fixture.rootPromise.current = challenge;
      await vi.waitFor(() => expect(prompts.some((prompt) => prompt !== null)).toBe(true));
      const enrollPrompt = prompts.find((value) => value !== null);
      expect(enrollPrompt?.description).toMatch(/confirm this change/);
      fixture.submitPromise.current = deferred();
      await (enrollPrompt?.submit as () => Promise<void>)();
      await vi.waitFor(() => expect(challenge.resolve).toHaveBeenCalledOnce());
      const error = outcome();
      if (error) fixture.submitPromise.current!.reject(error);
      else fixture.submitPromise.current!.resolve(undefined);

      // The next signature gets its own challenge instead of mfa_required.
      prompts.length = 0;
      const invocation = controller.beginInvocation();
      const signing = deferred();
      fixture.emitMfaRequired();
      fixture.rootPromise.current = signing;
      await vi.waitFor(() => expect(prompts.some((prompt) => prompt !== null)).toBe(true));
      expect(prompts.find((value) => value !== null)?.description).toMatch(/transaction/);
      expect(signing.reject).not.toHaveBeenCalled();
      controller.abandonInvocation(invocation);
      controller.finishInvocation(invocation);
      vi.unstubAllGlobals();
    }
  );

  it('pauses and ends an enrollment challenge with the enrollment call that raised it', async () => {
    const fixture = clientFixture();
    const prompts: Array<Record<string, unknown> | null> = [];
    const controller = new PrivyMfaController(
      'prompt',
      (prompt) => {
        prompts.push(prompt as Record<string, unknown> | null);
        return true;
      },
      () => 'https://wallet.example',
      1_000
    );
    controller.attach(fixture.client);
    const challenge = deferred();
    fixture.client.mfa.submitEnrollMfa.mockImplementation(() => {
      // Privy asks for MFA while it handles the enrollment request.
      fixture.emitMfaRequired();
      fixture.rootPromise.current = challenge;
      return new Promise(() => undefined);
    });
    const operation = new AbortController();
    const userAction = vi.fn();
    const stop = controller.onUserAction(operation.signal, userAction);

    const enrolling = controller.enrollPasskey({ signal: operation.signal });
    await vi.waitFor(() => expect(prompts.some((prompt) => prompt !== null)).toBe(true));
    // The enrollment's own timer pauses while the user answers.
    expect(userAction).toHaveBeenCalledWith(true);

    // The enrollment call timed out or was cancelled: its prompt must close.
    operation.abort();
    await expect(enrolling).rejects.toMatchObject({ reason: 'mfa_cancelled' });
    await vi.waitFor(() =>
      expect(challenge.reject).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'mfa_cancelled' })
      )
    );
    expect(prompts.at(-1)).toBeNull();
    expect(userAction).toHaveBeenLastCalledWith(false);
    stop();
  });

  it('runs overlapping link and enroll requests one at a time so each challenge has one owner', async () => {
    const fixture = clientFixture();
    const prompts: Array<Record<string, unknown> | null> = [];
    const controller = new PrivyMfaController(
      'prompt',
      (prompt) => {
        prompts.push(prompt as Record<string, unknown> | null);
        return true;
      },
      () => 'https://wallet.example',
      1_000
    );
    controller.attach(fixture.client);
    const challenge = deferred();
    let finishLink!: () => void;
    fixture.client.auth.passkey.linkWithPasskey.mockImplementationOnce(() => {
      // Privy asks for MFA while it links the passkey.
      fixture.emitMfaRequired();
      fixture.rootPromise.current = challenge;
      return new Promise((resolve) => {
        finishLink = () => resolve({});
      });
    });
    const link = new AbortController();
    const enroll = new AbortController();
    const linkActions = vi.fn();
    const stopLink = controller.onUserAction(link.signal, linkActions);
    const create = vi
      .fn()
      .mockResolvedValue(credential({ attestationObject: new Uint8Array([4, 5, 6]).buffer }));

    const linking = controller.linkPasskey({ credentials: { create }, signal: link.signal });
    await vi.waitFor(() => expect(prompts.some((prompt) => prompt !== null)).toBe(true));
    const enrolling = controller.enrollPasskey({ signal: enroll.signal });
    await new Promise((resolve) => setTimeout(resolve, 0));

    // The enrollment request waits for the link request instead of overlapping it.
    expect(fixture.client.mfa.submitEnrollMfa).not.toHaveBeenCalled();
    // The challenge belongs to the link call: its timer pauses, and ending the
    // enrollment call does not close the link call's prompt.
    expect(linkActions).toHaveBeenCalledWith(true);
    enroll.abort();
    await expect(enrolling).rejects.toMatchObject({ reason: 'mfa_cancelled' });
    expect(challenge.reject).not.toHaveBeenCalled();

    link.abort();
    await expect(linking).rejects.toMatchObject({ reason: 'mfa_cancelled' });
    await vi.waitFor(() => expect(challenge.reject).toHaveBeenCalled());
    finishLink();
    stopLink();
  });

  it('cancels only the challenge owned by the timed-out operation', async () => {
    const fixture = clientFixture();
    fixture.client.mfa.passkey.generateAuthenticationOptions.mockImplementation(
      () => new Promise(() => undefined)
    );
    const controller = new PrivyMfaController(
      'prompt',
      () => true,
      () => 'https://wallet.example',
      1_000
    );
    controller.attach(fixture.client);
    const scope = {};
    const invocation = controller.beginInvocation(scope);
    const challenge = deferred();
    fixture.emitMfaRequired();
    fixture.rootPromise.current = challenge;
    await vi.waitFor(() =>
      expect(fixture.client.mfa.passkey.generateAuthenticationOptions).toHaveBeenCalled()
    );

    controller.cancelActiveFor({});
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(challenge.reject).not.toHaveBeenCalled();
    controller.cancelActiveFor(scope);
    await vi.waitFor(() =>
      expect(challenge.reject).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'mfa_timeout' })
      )
    );
    controller.finishInvocation(invocation);
  });

  it('reports no MFA reason once the user completed the challenge', async () => {
    const fixture = clientFixture();
    const prompts: Array<Record<string, unknown> | null> = [];
    const controller = new PrivyMfaController(
      'prompt',
      (prompt) => {
        prompts.push(prompt as Record<string, unknown> | null);
        return true;
      },
      () => 'https://wallet.example',
      1_000
    );
    controller.attach(fixture.client);
    const invocation = controller.beginInvocation();
    const challenge = deferred();
    fixture.emitMfaRequired();
    fixture.rootPromise.current = challenge;
    await vi.waitFor(() => expect(prompts.some((prompt) => prompt !== null)).toBe(true));

    vi.stubGlobal('navigator', { credentials: { get: vi.fn().mockResolvedValue(credential()) } });
    await (prompts.find((value) => value !== null)?.submit as () => Promise<void>)();
    await vi.waitFor(() => expect(challenge.resolve).toHaveBeenCalledOnce());

    // A later wallet API failure is not an MFA failure.
    expect(controller.finishInvocation(invocation)).toBeUndefined();
    vi.unstubAllGlobals();
  });

  it('pauses only the operation that owns the passkey interaction', async () => {
    const fixture = clientFixture();
    const prompts: Array<Record<string, unknown> | null> = [];
    const controller = new PrivyMfaController(
      'prompt',
      (prompt) => {
        prompts.push(prompt as Record<string, unknown> | null);
        return true;
      },
      () => 'https://wallet.example',
      1_000
    );
    controller.attach(fixture.client);
    const signing = {};
    const unrelated = {};
    const signingPauses: boolean[] = [];
    const unrelatedPauses: boolean[] = [];
    controller.onUserAction(signing, (active) => signingPauses.push(active));
    controller.onUserAction(unrelated, (active) => unrelatedPauses.push(active));

    const invocation = controller.beginInvocation(signing);
    const challenge = deferred();
    fixture.emitMfaRequired();
    fixture.rootPromise.current = challenge;
    await vi.waitFor(() => expect(prompts.some((prompt) => prompt !== null)).toBe(true));
    (prompts.find((value) => value !== null)?.cancel as () => void)();
    await vi.waitFor(() => expect(challenge.reject).toHaveBeenCalled());

    expect(signingPauses).toEqual([true, false]);
    expect(unrelatedPauses).toEqual([]);
    expect(controller.finishInvocation(invocation)).toBe('mfa_cancelled');
  });

  it('reports mfa_required when MFA is disabled for the signing invocation', async () => {
    const fixture = clientFixture();
    const controller = new PrivyMfaController(
      'none',
      () => false,
      () => 'https://wallet.example',
      1_000
    );
    controller.attach(fixture.client);
    const invocation = controller.beginInvocation();
    const challenge = deferred();
    fixture.emitMfaRequired();
    fixture.rootPromise.current = challenge;
    await vi.waitFor(() => expect(challenge.reject).toHaveBeenCalled());
    expect(controller.finishInvocation(invocation)).toBe('mfa_required');
  });

  it('rejects a deferred assigned after an active challenge is abandoned', async () => {
    const fixture = clientFixture();
    const controller = new PrivyMfaController(
      'prompt',
      () => true,
      () => 'https://wallet.example',
      1_000
    );
    controller.attach(fixture.client);
    const invocation = controller.beginInvocation();
    fixture.emitMfaRequired();
    controller.abandonInvocation(invocation);

    const challenge = deferred();
    fixture.rootPromise.current = challenge;
    await vi.waitFor(() =>
      expect(challenge.reject).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'mfa_timeout' })
      )
    );
    controller.finishInvocation(invocation);
  });

  it('allows a new invocation after the abandoned SDK deferred has been rejected', async () => {
    const fixture = clientFixture();
    const prompts: Array<Record<string, unknown> | null> = [];
    const controller = new PrivyMfaController(
      'prompt',
      (prompt) => {
        prompts.push(prompt as Record<string, unknown> | null);
        return true;
      },
      () => 'https://wallet.example',
      1_000
    );
    controller.attach(fixture.client);

    const oldInvocation = controller.beginInvocation();
    controller.abandonInvocation(oldInvocation);
    const oldChallenge = deferred();
    fixture.emitMfaRequired();
    fixture.rootPromise.current = oldChallenge;
    await vi.waitFor(() => expect(oldChallenge.reject).toHaveBeenCalled());
    controller.finishInvocation(oldInvocation);

    const newInvocation = controller.beginInvocation();
    const newChallenge = deferred();
    fixture.emitMfaRequired();
    fixture.rootPromise.current = newChallenge;
    await vi.waitFor(() => expect(prompts.filter((prompt) => prompt !== null)).toHaveLength(1));
    const get = vi.fn().mockResolvedValue(credential());
    vi.stubGlobal('navigator', { credentials: { get } });
    await (prompts.find((prompt) => prompt !== null)?.submit as () => Promise<void>)();
    await vi.waitFor(() => expect(newChallenge.resolve).toHaveBeenCalled());
    expect(oldChallenge.resolve).not.toHaveBeenCalled();
    controller.finishInvocation(newInvocation);
    vi.unstubAllGlobals();
  });

  it('rejects the SDK deferred and aborts native WebAuthn when the prompt is cancelled', async () => {
    const fixture = clientFixture();
    const prompts: Array<Record<string, unknown> | null> = [];
    const controller = new PrivyMfaController(
      'prompt',
      (prompt) => {
        prompts.push(prompt as Record<string, unknown> | null);
        return true;
      },
      () => 'https://wallet.example',
      1_000
    );
    controller.attach(fixture.client);
    const challenge = deferred();
    fixture.emitMfaRequired();
    fixture.rootPromise.current = challenge;
    await vi.waitFor(() => expect(prompts).toHaveLength(1));

    let nativeSignal: AbortSignal | undefined;
    const get = vi.fn(({ signal }: { signal?: AbortSignal }) => {
      nativeSignal = signal;
      return new Promise<never>(() => undefined);
    });
    vi.stubGlobal('navigator', { credentials: { get } });
    const submitting = (prompts[0]?.submit as (values: Record<string, string>) => Promise<void>)(
      {}
    );
    await vi.waitFor(() => expect(get).toHaveBeenCalled());
    (prompts[0]?.cancel as () => void)();
    await submitting;

    expect(nativeSignal?.aborted).toBe(true);
    await vi.waitFor(() =>
      expect(challenge.reject).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'mfa_cancelled' })
      )
    );
    vi.unstubAllGlobals();
  });

  it('reports a bounded prompt timeout separately from user cancellation', async () => {
    const fixture = clientFixture();
    const prompts: Array<Record<string, unknown> | null> = [];
    const controller = new PrivyMfaController(
      'prompt',
      (prompt) => {
        prompts.push(prompt as Record<string, unknown> | null);
        return true;
      },
      () => 'https://wallet.example',
      20
    );
    controller.attach(fixture.client);
    const challenge = deferred();
    fixture.emitMfaRequired();
    fixture.rootPromise.current = challenge;
    await vi.waitFor(() => expect(prompts.some((prompt) => prompt !== null)).toBe(true));
    await vi.waitFor(() =>
      expect(challenge.reject).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'mfa_timeout' })
      )
    );
  });

  it('fails closed without a prompt subscriber and supports link/enroll/status', async () => {
    const fixture = clientFixture();
    const controller = new PrivyMfaController(
      'none',
      () => false,
      () => 'https://wallet.example',
      1_000
    );
    controller.attach(fixture.client);
    const challenge = deferred();
    fixture.emitMfaRequired();
    fixture.rootPromise.current = challenge;
    await vi.waitFor(() =>
      expect(challenge.reject).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'mfa_required' })
      )
    );

    const create = vi
      .fn()
      .mockResolvedValue(credential({ attestationObject: new Uint8Array([4, 5, 6]).buffer }));
    const linked = await controller.linkPasskey({ credentials: { create } });
    expect(linked.credentialId).toBe('credential-id');
    expect(create).toHaveBeenCalledOnce();
    const status = await controller.status();
    expect(status).toEqual({ credentialIds: ['credential-id'], enrolled: true });
    await expect(controller.enrollPasskey()).resolves.toEqual(status);
    expect(fixture.client.mfa.submitEnrollMfa).toHaveBeenCalledWith({
      method: 'passkey',
      credentialIds: ['credential-id'],
    });
  });

  it('links a passkey against the relying party Privy registered it for', async () => {
    const fixture = clientFixture();
    const passkey = fixture.client.auth.passkey;
    const registration = await passkey.generateRegistrationOptions();
    passkey.generateRegistrationOptions.mockResolvedValueOnce({
      ...registration,
      relying_party: 'https://example.com',
    });
    const relyingParties: unknown[] = [];
    passkey.linkWithPasskey.mockImplementationOnce((_response: unknown, relyingParty?: string) => {
      relyingParties.push(relyingParty);
      return Promise.resolve({});
    });
    const controller = new PrivyMfaController(
      'prompt',
      () => true,
      () => 'https://wallet.example',
      1_000
    );
    controller.attach(fixture.client);
    const create = vi
      .fn()
      .mockResolvedValue(credential({ attestationObject: new Uint8Array([4, 5, 6]).buffer }));

    await controller.linkPasskey({ credentials: { create } });
    expect(relyingParties).toEqual(['https://example.com']);
  });
});
