import { Capacitor } from '@capacitor/core';
import type { AuthUser } from '@supabase/supabase-js';
import type { Bundle } from '~core/chinese/script';
import { forgetSyncedAccount } from '~core/sync/engine';
import { getSupabaseClient, googleWebClientId } from '~/utils/supabaseClient';

const user = ref<AuthUser | null>(null);
const loading = ref(true);
const error = ref('');
const deleting = ref(false);

/** What `claim_tester_decks` (supabase/migrations/0006) answered for the signed-in account. */
export interface TesterStatus {
  tester: boolean;
  imported: boolean;
  decks: number;
  cards: number;
  bundles: Bundle[];
}

const tester = ref<TesterStatus | null>(null);
/** Accounts already claimed for during this app load; the server keeps its own record across loads. */
const claimedFor = new Set<string>();

/** The name Account and the sidebar show: the profile's, else the email's local part. */
const displayName = computed(() => {
  const named = (user.value?.user_metadata?.display_name as string | undefined)?.trim();
  if (named) return named;
  return user.value?.email?.split('@')[0] ?? '';
});

let initPromise: Promise<void> | null = null;

function toStatus(data: unknown): TesterStatus {
  const raw = (data ?? {}) as Partial<TesterStatus>;
  return {
    tester: raw.tester === true,
    imported: raw.imported === true,
    decks: raw.decks ?? 0,
    cards: raw.cards ?? 0,
    bundles: raw.bundles ?? [],
  };
}

/**
 * Asks the server to copy the source decks into a tester's account, once per
 * account per app load; the server itself copies at most once ever.
 *
 * A sync runs first and is awaited: whatever this device studied before
 * signing in must be on the server before the copy, so the copy's
 * `on conflict do nothing` keeps it. Claimed first, the copies (stamped
 * later) would win the next pull and reset those cards to new. When the
 * claim copied something, a second sync brings it down. A failure is logged
 * only: signing in never depends on it.
 */
async function claimTesterDecks(userId: string): Promise<void> {
  if (claimedFor.has(userId)) return;
  claimedFor.add(userId);
  tester.value = null;
  try {
    // Imported here, not at the top: useSync imports this module.
    const { useSync } = await import('~/composables/useSync');
    const sync = useSync();
    await sync.syncNow();
    if (sync.status.value !== 'idle') {
      // Offline or failed: this device's changes are not on the server yet.
      // Try again on the next auth event (a token refresh, the next launch).
      claimedFor.delete(userId);
      return;
    }
    const { data, error: rpcError } = await getSupabaseClient().rpc('claim_tester_decks');
    if (rpcError) throw rpcError;
    tester.value = toStatus(data);
    if (tester.value.imported) await sync.syncNow();
  } catch (err) {
    console.error('useAuth: could not claim the tester decks', err);
  }
}

function onSession(next: AuthUser | null): void {
  user.value = next;
  if (next) void claimTesterDecks(next.id);
  else tester.value = null;
}

let googleReady: Promise<void> | null = null;

/** Sets the plugin up once, with the web client id: on Android its id token is minted for that client. */
async function socialLogin() {
  const { SocialLogin } = await import('@capgo/capacitor-social-login');
  googleReady ??= SocialLogin.initialize({ google: { webClientId: googleWebClientId() } }).catch((err: unknown) => {
    googleReady = null;
    throw err;
  });
  await googleReady;
  return SocialLogin;
}

/**
 * A random nonce and its SHA-256 hex. Google puts the hash in the id token;
 * Supabase is given the raw value, hashes it and compares, so a stolen token
 * cannot be replayed with another nonce.
 */
async function makeNonce(): Promise<{ raw: string; hashed: string }> {
  const raw = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
  const hashed = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return { raw, hashed };
}

function isCancel(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === 'USER_CANCELLED';
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Where the magic link redirects back to. On Android it is the
 * `fanka://auth` deep link (`android/app/src/main/AndroidManifest.xml`'s
 * intent filter, handled by `app/plugins/deep-link.client.ts`); everywhere
 * else — `npm run dev`, the Vercel build — it is the page's own origin,
 * which `getSupabaseClient()`'s `detectSessionInUrl` picks up on load.
 */
function redirectTarget(): string {
  if (Capacitor.isNativePlatform()) return 'fanka://auth';
  return typeof window === 'undefined' ? '' : window.location.origin;
}

/**
 * Registers the auth-state listener before the first `getSession()` read
 * settles (Supabase's own recommended order), so an event that lands during
 * that first read — e.g. an immediate token refresh — is never missed.
 * Runs once per app load; every `useAuth()` call after the first shares this
 * same promise and listener, the same singleton pattern as
 * `useSettings`/`useSeedStatus`.
 */
function ensureInitialized(): Promise<void> {
  if (initPromise) return initPromise;
  const client = getSupabaseClient();
  client.auth.onAuthStateChange((_event, session) => {
    onSession(session?.user ?? null);
  });
  initPromise = client.auth
    .getSession()
    .then(({ data, error: sessionError }) => {
      if (sessionError) console.error('useAuth: failed to read the initial session', sessionError);
      onSession(data.session?.user ?? null);
    })
    .catch((err: unknown) => {
      console.error('useAuth: failed to read the initial session', err);
    })
    .finally(() => {
      loading.value = false;
    });
  return initPromise;
}

/**
 * Sign-in state for the whole app, shared through the same module-scope
 * singleton pattern as `useSettings`/`useSeedStatus`. Sync is optional — the
 * app works fully offline while `user` is null — so `signIn`/`signOut`/the
 * deep-link exchange never throw: every failure lands in `error` instead, for
 * a page to show without its own try/catch.
 */
export function useAuth() {
  if (import.meta.client) void ensureInitialized();

  async function signIn(email: string): Promise<void> {
    error.value = '';
    const trimmed = email.trim();
    if (!EMAIL_RE.test(trimmed)) {
      error.value = 'Enter a valid email address.';
      return;
    }
    loading.value = true;
    try {
      const client = getSupabaseClient();
      const { error: signInError } = await client.auth.signInWithOtp({
        email: trimmed,
        options: { emailRedirectTo: redirectTarget() },
      });
      if (signInError) error.value = signInError.message;
    } catch (err) {
      console.error('useAuth: sign-in failed', err);
      error.value = err instanceof Error ? err.message : 'Sign-in failed';
    } finally {
      loading.value = false;
    }
  }

  /**
   * Google sign-in. On Android the system account picker hands back an id
   * token for Supabase; on the web Supabase's own OAuth redirect does it all.
   * Closing the picker is not an error. Never throws: a failure lands in `error`.
   */
  async function signInWithGoogle(): Promise<void> {
    error.value = '';
    loading.value = true;
    try {
      const client = getSupabaseClient();
      if (!Capacitor.isNativePlatform()) {
        const { error: oauthError } = await client.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: redirectTarget() } });
        if (oauthError) error.value = oauthError.message;
        return;
      }
      const nonce = await makeNonce();
      const plugin = await socialLogin();
      const response = await plugin.login({ provider: 'google', options: { nonce: nonce.hashed } });
      const idToken = (response.result as { idToken?: string | null }).idToken;
      if (!idToken) throw new Error('Google returned no sign-in token.');
      const { error: tokenError } = await client.auth.signInWithIdToken({ provider: 'google', token: idToken, nonce: nonce.raw });
      if (tokenError) error.value = tokenError.message;
    } catch (err) {
      if (isCancel(err)) return;
      console.error('useAuth: Google sign-in failed', err);
      error.value = err instanceof Error ? err.message : 'Google sign-in failed';
    } finally {
      loading.value = false;
    }
  }

  /** Clears the Supabase session only — local decks/cards/reviews are untouched, so signing out never loses data. */
  async function signOut(): Promise<void> {
    error.value = '';
    try {
      const client = getSupabaseClient();
      const { error: signOutError } = await client.auth.signOut();
      if (signOutError) error.value = signOutError.message;
    } catch (err) {
      console.error('useAuth: sign-out failed', err);
      error.value = err instanceof Error ? err.message : 'Sign-out failed';
    }
  }

  /**
   * Deletes the account and everything synced to it (`delete_my_account`,
   * supabase/migrations/0003). Local decks, cards and reviews stay; the
   * learner carries on signed out. Once the server call succeeds the account
   * is gone, so a failing local clean-up is logged, never reported as a
   * failed deletion.
   */
  async function deleteAccount(): Promise<boolean> {
    if (deleting.value) return false;
    deleting.value = true;
    error.value = '';
    try {
      const client = getSupabaseClient();
      const { error: rpcError } = await client.rpc('delete_my_account');
      if (rpcError) {
        error.value = rpcError.message;
        return false;
      }
      try {
        await client.auth.signOut({ scope: 'local' });
      } catch (err) {
        console.error('useAuth: local sign-out after account deletion failed', err);
      }
      user.value = null;
      try {
        await forgetSyncedAccount();
      } catch (err) {
        console.error('useAuth: failed to forget the sync state after account deletion', err);
      }
      return true;
    } catch (err) {
      console.error('useAuth: account deletion failed', err);
      error.value = err instanceof Error ? err.message : 'Account deletion failed';
      return false;
    } finally {
      deleting.value = false;
    }
  }

  /**
   * Android only: hands the `code` query param from the `fanka://auth` deep
   * link to Supabase, which exchanges it for a session using the PKCE
   * verifier this same WebView stored when `signIn()` requested the link —
   * see `app/plugins/deep-link.client.ts`, the only caller.
   */
  async function completeSignInFromUrl(url: string): Promise<void> {
    try {
      const code = new URL(url).searchParams.get('code');
      if (!code) return;
      const client = getSupabaseClient();
      const { error: exchangeError } = await client.auth.exchangeCodeForSession(code);
      if (exchangeError) error.value = exchangeError.message;
    } catch (err) {
      console.error('useAuth: failed to complete sign-in from the deep link', err);
      error.value = err instanceof Error ? err.message : 'Sign-in failed';
    }
  }

  /** Stores the display name in the account's metadata. Never throws: a failure lands in `error`. */
  async function updateProfile(name: string): Promise<boolean> {
    error.value = '';
    try {
      const { data, error: updateError } = await getSupabaseClient().auth.updateUser({ data: { display_name: name.trim() } });
      if (updateError) {
        error.value = updateError.message;
        return false;
      }
      if (data.user) user.value = data.user;
      return true;
    } catch (err) {
      console.error('useAuth: profile update failed', err);
      error.value = err instanceof Error ? err.message : 'Profile update failed';
      return false;
    }
  }

  return {
    user: readonly(user),
    tester: readonly(tester),
    loading: readonly(loading),
    error: readonly(error),
    deleting: readonly(deleting),
    signIn,
    signInWithGoogle,
    displayName,
    signOut,
    deleteAccount,
    updateProfile,
    completeSignInFromUrl,
  };
}
