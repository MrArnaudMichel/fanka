import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * A faked Supabase client's `auth` namespace. `emit` stands in for a real
 * `onAuthStateChange` event (sign-in, sign-out, a token refresh) so tests
 * can drive `useAuth()`'s `user` ref without a network call.
 */
type FakeSession = { user: { id: string; email: string; user_metadata?: { display_name?: string } } } | null;
type FakeAuthError = { message: string } | null;

const { authStub, rpc, forgetSyncedAccount, getSupabaseClient } = vi.hoisted(() => {
  const listeners: ((event: string, session: FakeSession) => void)[] = [];
  const authStub = {
    getSession: vi.fn(async (): Promise<{ data: { session: FakeSession }; error: FakeAuthError }> => ({
      data: { session: null },
      error: null,
    })),
    onAuthStateChange: vi.fn((cb: (event: string, session: FakeSession) => void) => {
      listeners.push(cb);
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    }),
    signInWithOtp: vi.fn(async (): Promise<{ error: FakeAuthError }> => ({ error: null })),
    signOut: vi.fn(async (): Promise<{ error: FakeAuthError }> => ({ error: null })),
    updateUser: vi.fn(async (attrs: { data: { display_name: string } }): Promise<{ data: { user: unknown }; error: FakeAuthError }> => ({
      data: { user: { id: 'u1', email: 'arnaud@example.com', user_metadata: { display_name: attrs.data.display_name } } },
      error: null,
    })),
    signInWithIdToken: vi.fn(async (_c: unknown): Promise<{ error: FakeAuthError }> => ({ error: null })),
    signInWithOAuth: vi.fn(async (_c: unknown): Promise<{ error: FakeAuthError }> => ({ error: null })),
    exchangeCodeForSession: vi.fn(async (): Promise<{ error: FakeAuthError }> => ({ error: null })),
    emit(event: string, session: FakeSession) {
      for (const cb of listeners) cb(event, session);
    },
  };
  const rpc = vi.fn(async (_fn: string): Promise<{ error: FakeAuthError }> => ({ error: null }));
  const forgetSyncedAccount = vi.fn(async (): Promise<void> => {});
  const getSupabaseClient = vi.fn(() => ({ auth: authStub, rpc }));
  return { authStub, rpc, forgetSyncedAccount, getSupabaseClient };
});

vi.mock('~/utils/supabaseClient', () => ({ getSupabaseClient, googleWebClientId: () => 'web-client-id' }));
vi.mock('~core/sync/engine', () => ({ forgetSyncedAccount }));
const { platform, socialLogin } = vi.hoisted(() => ({
  platform: { native: false },
  socialLogin: {
    initialize: vi.fn(async (): Promise<void> => {}),
    login: vi.fn(async (_options: unknown): Promise<unknown> => ({ provider: 'google', result: { responseType: 'online', idToken: 'google-id-token' } })),
  },
}));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => platform.native } }));
vi.mock('@capgo/capacitor-social-login', () => ({ SocialLogin: socialLogin }));
const { syncNow, syncStatus } = vi.hoisted(() => ({ syncNow: vi.fn(async (): Promise<void> => {}), syncStatus: { value: 'idle' } }));
vi.mock('~/composables/useSync', () => ({ useSync: () => ({ syncNow, status: syncStatus }) }));

/** Lets queued promise callbacks (the faked async client calls) settle. */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

// Module-scope state (`user`/`loading`/`error`, and the one `onAuthStateChange`
// subscription registered on the first call) is shared across tests in this
// file, the same convention `test/composables/useSeedStatus.test.ts` uses —
// each test leaves things in a state the next one can build on.
afterEach(() => {
  vi.restoreAllMocks();
});

describe('useAuth', () => {
  it('starts signed out and resolves the initial session without throwing', async () => {
    const { useAuth } = await import('~/composables/useAuth');
    const { user, loading } = useAuth();
    await flush();

    expect(user.value).toBeNull();
    expect(loading.value).toBe(false);
    expect(authStub.getSession).toHaveBeenCalledTimes(1);
  });

  it('rejects an obviously invalid email locally, without calling the network', async () => {
    const { useAuth } = await import('~/composables/useAuth');
    const { signIn, error } = useAuth();
    authStub.signInWithOtp.mockClear();

    await signIn('not-an-email');

    expect(error.value).toBe('Enter a valid email address.');
    expect(authStub.signInWithOtp).not.toHaveBeenCalled();
  });

  it('sends a magic link for a valid email and clears any previous error', async () => {
    const { useAuth } = await import('~/composables/useAuth');
    const { signIn, error } = useAuth();
    authStub.signInWithOtp.mockClear();
    authStub.signInWithOtp.mockResolvedValueOnce({ error: null });

    await signIn('  learner@example.com  ');

    expect(authStub.signInWithOtp).toHaveBeenCalledWith({
      email: 'learner@example.com',
      options: { emailRedirectTo: expect.any(String) },
    });
    expect(error.value).toBe('');
  });

  it('surfaces a rejection Supabase itself returns, rather than crashing', async () => {
    const { useAuth } = await import('~/composables/useAuth');
    const { signIn, error } = useAuth();
    authStub.signInWithOtp.mockResolvedValueOnce({ error: { message: 'Email rate limit exceeded' } });

    await signIn('learner@example.com');

    expect(error.value).toBe('Email rate limit exceeded');
  });

  it('updates the user ref when the underlying client reports a sign-in', async () => {
    const { useAuth } = await import('~/composables/useAuth');
    const { user } = useAuth();

    authStub.emit('SIGNED_IN', { user: { id: 'u1', email: 'learner@example.com' } });
    await flush();

    expect(user.value).toMatchObject({ id: 'u1' });

    // Leave signed out for any test file that reuses this module elsewhere.
    authStub.emit('SIGNED_OUT', null);
    await flush();
  });

  it('signOut clears the session but never touches local data, and never throws on failure', async () => {
    const { useAuth } = await import('~/composables/useAuth');
    const { signOut, error } = useAuth();
    authStub.signOut.mockRejectedValueOnce(new Error('network down'));

    await expect(signOut()).resolves.toBeUndefined();
    expect(error.value).toBe('network down');
  });
});

describe('profile', () => {
  it('falls back to the email local part without a display name', async () => {
    const { useAuth } = await import('~/composables/useAuth');
    const auth = useAuth();
    authStub.emit('SIGNED_IN', { user: { id: 'u1', email: 'arnaud@example.com' } });
    expect(auth.displayName.value).toBe('arnaud');
  });

  it('saves a trimmed display name and shows it', async () => {
    const { useAuth } = await import('~/composables/useAuth');
    const auth = useAuth();
    authStub.emit('SIGNED_IN', { user: { id: 'u1', email: 'arnaud@example.com' } });
    expect(await auth.updateProfile('  Arnaud  ')).toBe(true);
    expect(authStub.updateUser).toHaveBeenCalledWith({ data: { display_name: 'Arnaud' } });
    expect(auth.displayName.value).toBe('Arnaud');
  });

  it('reports a failed update in error and returns false', async () => {
    const { useAuth } = await import('~/composables/useAuth');
    const auth = useAuth();
    authStub.updateUser.mockResolvedValueOnce({ data: { user: null }, error: { message: 'Network down' } });
    expect(await auth.updateProfile('X')).toBe(false);
    expect(auth.error.value).toBe('Network down');
  });
});

describe('deleteAccount', () => {
  it('deletes the account, signs out locally and forgets the sync state', async () => {
    const { useAuth } = await import('~/composables/useAuth');
    const auth = useAuth();
    authStub.emit('SIGNED_IN', { user: { id: 'u1', email: 'arnaud@example.com' } });
    rpc.mockClear();
    authStub.signOut.mockClear();
    forgetSyncedAccount.mockClear();

    expect(await auth.deleteAccount()).toBe(true);

    expect(rpc).toHaveBeenCalledWith('delete_my_account');
    expect(authStub.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(forgetSyncedAccount).toHaveBeenCalledTimes(1);
    expect(auth.user.value).toBeNull();
    expect(auth.error.value).toBe('');
  });

  it('changes nothing locally when the server refuses', async () => {
    const { useAuth } = await import('~/composables/useAuth');
    const auth = useAuth();
    authStub.emit('SIGNED_IN', { user: { id: 'u1', email: 'arnaud@example.com' } });
    rpc.mockResolvedValueOnce({ error: { message: 'JWT expired' } });
    authStub.signOut.mockClear();
    forgetSyncedAccount.mockClear();

    expect(await auth.deleteAccount()).toBe(false);

    expect(auth.error.value).toBe('JWT expired');
    expect(authStub.signOut).not.toHaveBeenCalled();
    expect(forgetSyncedAccount).not.toHaveBeenCalled();
    expect(auth.user.value).toMatchObject({ id: 'u1' });
  });

  it('changes nothing locally when the network call throws', async () => {
    const { useAuth } = await import('~/composables/useAuth');
    const auth = useAuth();
    rpc.mockRejectedValueOnce(new Error('Failed to fetch'));
    forgetSyncedAccount.mockClear();
    vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(await auth.deleteAccount()).toBe(false);

    expect(auth.error.value).toBe('Failed to fetch');
    expect(forgetSyncedAccount).not.toHaveBeenCalled();
  });

  it('still reports success when the local sign-out fails after the server deleted the account', async () => {
    const { useAuth } = await import('~/composables/useAuth');
    const auth = useAuth();
    authStub.emit('SIGNED_IN', { user: { id: 'u1', email: 'arnaud@example.com' } });
    authStub.signOut.mockRejectedValueOnce(new Error('storage locked'));
    forgetSyncedAccount.mockClear();
    vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(await auth.deleteAccount()).toBe(true);

    expect(auth.user.value).toBeNull();
    expect(forgetSyncedAccount).toHaveBeenCalledTimes(1);
  });

  it('ignores a second call while the first is running', async () => {
    const { useAuth } = await import('~/composables/useAuth');
    const auth = useAuth();
    rpc.mockClear();
    let release!: () => void;
    rpc.mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve({ error: null }))));

    const first = auth.deleteAccount();
    expect(auth.deleting.value).toBe(true);
    expect(await auth.deleteAccount()).toBe(false);
    release();
    expect(await first).toBe(true);

    expect(rpc).toHaveBeenCalledTimes(1);
    expect(auth.deleting.value).toBe(false);
  });
});

describe('tester decks', () => {
  type Rpc = (fn: string) => Promise<{ data?: unknown; error: FakeAuthError }>;
  const imported = { tester: true, imported: true, decks: 2, cards: 40, bundles: ['taiwan'] };

  it('claims once per signed-in user, not on every auth event', async () => {
    const { useAuth } = await import('~/composables/useAuth');
    useAuth();
    rpc.mockClear();
    (rpc as unknown as { mockImplementation: (f: Rpc) => void }).mockImplementation(async () => ({ data: { tester: false }, error: null }));

    authStub.emit('SIGNED_IN', { user: { id: 't1', email: 'tester@example.com' } });
    authStub.emit('TOKEN_REFRESHED', { user: { id: 't1', email: 'tester@example.com' } });
    authStub.emit('SIGNED_IN', { user: { id: 't1', email: 'tester@example.com' } });
    await vi.waitFor(() => expect(rpc).toHaveBeenCalled());
    await flush();

    expect(rpc.mock.calls.filter(([fn]) => fn === 'claim_tester_decks')).toHaveLength(1);
  });

  it("pushes the tester's own changes before claiming, so the copy never overwrites them", async () => {
    const { useAuth } = await import('~/composables/useAuth');
    useAuth();
    const order: string[] = [];
    syncNow.mockImplementation(async () => {
      order.push('sync');
    });
    (rpc as unknown as { mockImplementation: (f: Rpc) => void }).mockImplementation(async (fn) => {
      order.push(fn);
      return { data: imported, error: null };
    });

    authStub.emit('SIGNED_IN', { user: { id: 't6', email: 'tester@example.com' } });
    await vi.waitFor(() => expect(order).toEqual(['sync', 'claim_tester_decks', 'sync']));
    syncNow.mockImplementation(async () => {});
  });

  it('does not claim while the first sync failed, and claims on the next sign-in event', async () => {
    const { useAuth } = await import('~/composables/useAuth');
    useAuth();
    rpc.mockClear();
    syncStatus.value = 'offline';

    authStub.emit('SIGNED_IN', { user: { id: 't7', email: 'tester@example.com' } });
    await flush();
    await flush();
    expect(rpc).not.toHaveBeenCalled();

    syncStatus.value = 'idle';
    (rpc as unknown as { mockImplementation: (f: Rpc) => void }).mockImplementation(async () => ({ data: { tester: false }, error: null }));
    authStub.emit('TOKEN_REFRESHED', { user: { id: 't7', email: 'tester@example.com' } });
    await vi.waitFor(() => expect(rpc).toHaveBeenCalledWith('claim_tester_decks'));
  });

  it('exposes what was imported and syncs it down', async () => {
    const { useAuth } = await import('~/composables/useAuth');
    const { tester } = useAuth();
    syncNow.mockClear();
    (rpc as unknown as { mockImplementation: (f: Rpc) => void }).mockImplementation(async () => ({ data: imported, error: null }));

    authStub.emit('SIGNED_IN', { user: { id: 't2', email: 'tester@example.com' } });
    await flush();

    await vi.waitFor(() => expect(tester.value).toEqual(imported));
    await vi.waitFor(() => expect(syncNow).toHaveBeenCalledTimes(2));
  });

  it('syncs only the once, before the claim, when nothing was imported', async () => {
    const { useAuth } = await import('~/composables/useAuth');
    const { tester } = useAuth();
    syncNow.mockClear();
    (rpc as unknown as { mockImplementation: (f: Rpc) => void }).mockImplementation(async () => ({ data: { tester: true, imported: false }, error: null }));

    authStub.emit('SIGNED_IN', { user: { id: 't3', email: 'tester@example.com' } });
    await flush();

    await vi.waitFor(() => expect(tester.value).toEqual({ tester: true, imported: false, decks: 0, cards: 0, bundles: [] }));
    expect(syncNow).toHaveBeenCalledTimes(1);
  });

  it('a failed claim never blocks sign-in', async () => {
    const { useAuth } = await import('~/composables/useAuth');
    const { user, tester, error } = useAuth();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    (rpc as unknown as { mockImplementation: (f: Rpc) => void }).mockImplementation(async () => {
      throw new Error('offline');
    });

    authStub.emit('SIGNED_IN', { user: { id: 't4', email: 'tester@example.com' } });
    await flush();

    expect(user.value).toMatchObject({ id: 't4' });
    expect(tester.value).toBeNull();
    expect(error.value).toBe('');
  });

  it('forgets the tester status on sign-out', async () => {
    const { useAuth } = await import('~/composables/useAuth');
    const { tester } = useAuth();
    (rpc as unknown as { mockImplementation: (f: Rpc) => void }).mockImplementation(async () => ({ data: imported, error: null }));
    authStub.emit('SIGNED_IN', { user: { id: 't5', email: 'tester@example.com' } });
    await vi.waitFor(() => expect(tester.value).toEqual(imported));

    authStub.emit('SIGNED_OUT', null);
    await flush();

    expect(tester.value).toBeNull();
  });
});

describe('signInWithGoogle', () => {
  afterEach(() => {
    platform.native = false;
  });

  it('on Android, signs in with the Google id token and the raw nonce whose hash Google saw', async () => {
    platform.native = true;
    const { useAuth } = await import('~/composables/useAuth');
    const { signInWithGoogle, error } = useAuth();

    await signInWithGoogle();

    const options = (socialLogin.login.mock.calls.at(-1)![0] as { provider: string; options: { nonce: string } });
    expect(options.provider).toBe('google');
    const call = authStub.signInWithIdToken.mock.calls.at(-1)![0] as { provider: string; token: string; nonce: string };
    expect(call).toMatchObject({ provider: 'google', token: 'google-id-token' });
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(call.nonce));
    const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    expect(options.options.nonce).toBe(hex);
    expect(error.value).toBe('');
  });

  it('on the web, goes through Supabase OAuth back to this page', async () => {
    const { useAuth } = await import('~/composables/useAuth');
    const { signInWithGoogle } = useAuth();

    await signInWithGoogle();

    expect(authStub.signInWithOAuth).toHaveBeenCalledWith({ provider: 'google', options: { redirectTo: window.location.origin } });
  });

  it('a cancelled Google sign-in is not an error', async () => {
    platform.native = true;
    const { useAuth } = await import('~/composables/useAuth');
    const { signInWithGoogle, error } = useAuth();
    authStub.signInWithIdToken.mockClear();
    socialLogin.login.mockRejectedValueOnce(Object.assign(new Error('User cancelled'), { code: 'USER_CANCELLED' }));

    await signInWithGoogle();

    expect(error.value).toBe('');
    expect(authStub.signInWithIdToken).not.toHaveBeenCalled();
  });

  it('reports a Google failure that is not a cancel', async () => {
    platform.native = true;
    const { useAuth } = await import('~/composables/useAuth');
    const { signInWithGoogle, error } = useAuth();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    socialLogin.login.mockRejectedValueOnce(new Error('Developer console is not set up correctly'));

    await signInWithGoogle();

    expect(error.value).toBe('Developer console is not set up correctly');
  });
});
