# Testers, Google sign-in, full level decks, closed-test releases

## Why

The closed test needs testers who can use the app with real decks on day one,
not an empty Today. Testers get Arnaud's decks, without his history. Everyone
else can fill a whole level's deck in one tap instead of waiting for the
lessons. Each tagged release goes straight to the closed test, with no
promotion by hand.

## Goals

1. **Tester decks.** A signed-in tester gets a copy of Arnaud's decks and cards,
   with every card new. Reviews, attempts, lesson progress and stats are not
   copied.
2. **Tester onboarding.** Once a tester has signed in, the onboarding says the
   decks were imported because they are a tester.
3. **Google sign-in** next to the magic link, in the onboarding and in
   Settings › Account, linked to Supabase.
4. **Full level decks** (approach A): in Decks, "Add all <level> words" fills
   that level's curriculum deck with every word of the level.
5. **Auto-release to the closed test:** a `vX.Y.Z` tag uploads to `alpha`.

## Non-goals

- No detection of the Google Play account without signing in. Android has no
  way to do it.
- No separate HSK decks next to the lesson decks (approach B was rejected
  because it duplicates every word).
- No tester admin screen. The tester list is edited in SQL.

## Anti-goals

- Tester emails or Arnaud's account id in the repository. **The repo is
  public.**
- A tester ending up with Arnaud's scheduling state, review counts or streak.
- Copying the decks twice, or overwriting decks the tester has edited.

## Approaches

- **Testers.** We considered three ways to know who is a tester: Play account
  detection (impossible), a hard-coded email list in the app (public repo,
  needs a release for every change), and a server-side list with a claim
  function. **Picked: server-side.**
- **Level decks.** We considered A: fill the existing curriculum deck, same
  ids, no duplicates. And B: separate full decks. **Picked: A** (Arnaud).
  Trade-off: a later lesson on words that are already in review loses its
  discovery effect.
- **Release.** We considered tag → internal with promotion by hand (today),
  and tag → alpha. **Picked: tag → alpha.** Play refuses a versionCode it has
  already seen, so one upload can only go to one track.

## Design

### 1. Server: `supabase/migrations/0006_testers.sql` (committed, no data)

- `public.testers (email text primary key)`, RLS on, no policies. Clients
  never read it.
- `public.tester_source (id boolean primary key default true check (id),
  user_id uuid not null)`: one row naming the account to copy from. RLS on,
  no policies.
- `public.tester_claims (user_id uuid primary key references auth.users on
  delete cascade, claimed_at bigint not null)`.
- `public.claim_tester_decks() returns jsonb`, `security definer`, `set
  search_path = ''`, granted to `authenticated` only (same pattern as
  `0003_delete_account.sql`):
  - It returns `{"tester": false}` unless `lower(auth.jwt()->>'email')` is in
    `testers` and the caller is not the source account.
  - If the caller is already in `tester_claims`, it returns `{"tester": true,
    "imported": false}` with no copy.
  - Otherwise, in one transaction, it:
    - copies the source's non-deleted `decks` and the non-deleted `cards` of
      those decks into the caller (same ids, `user_id` = caller,
      `created_at`/`updated_at` = now in ms), with `on conflict do nothing`;
    - creates both items (`recognition`, `production`) per copied card in the
      new state, mirroring `core/srs/scheduler.ts::newSrsState`: `state
      'new'`, `due` = now, zeros, `last_review` null, `suspended false`, `id`
      = `cardId:dir`;
    - records the claim;
    - returns `{"tester": true, "imported": true, "decks": n, "cards": n,
      "bundles": [...]}`.
  - It never touches reviews, attempts, lesson progress or settings.
- **Not committed:** `supabase/testers.local.sql` (gitignored). It holds the
  two tester emails and the source row (`select id from auth.users where
  email = '<Arnaud's Fanka email>'`). Arnaud pastes 0006, then this file,
  into the Supabase SQL editor.

### 2. Client: claim on sign-in

- In `useAuth`, on `SIGNED_IN`: call `claim_tester_decks` once per user per
  install. Remember it in local settings, so a token refresh does not call it
  again. Expose `tester: Ref<TesterStatus | null>`. When something was
  imported, run a sync so the decks arrive.
- A failure is logged and never blocks sign-in.

### 3. Onboarding

- On the account step, once `user` is set and `tester.tester` is true, show a
  `kt-alert` (info): "You're a tester, so Arnaud's decks are already in your
  account: N decks, N cards, all new. Your own reviews start from zero."
- If the imported decks are in a bundle other than the one chosen, add: "They
  are in the <course> course; switch in Settings › Study." Final wording is
  the builder's, in English and sentence case.

### 4. Google sign-in

- Android: native Google sign-in through a Capacitor 8 compatible plugin
  (`@capgo/capacitor-social-login` preferred, builder to confirm
  compatibility). Use a nonce, then
  `supabase.auth.signInWithIdToken({ provider: 'google', token, nonce })`.
- Web: `signInWithOAuth({ provider: 'google' })` with the current redirect
  target.
- `useAuth.signInWithGoogle()`. `SignInForm` gets a "Continue with Google"
  `kt-button` above the email field.
- The plugin's web client id goes in `runtimeConfig.public` from env
  (`NUXT_PUBLIC_GOOGLE_WEB_CLIENT_ID`), and in `release.yml` secrets.
- `docs/play-store.md` gets the setup steps: Google Cloud OAuth clients (Web,
  Android with the Play App Signing SHA-1, plus the debug key's SHA-1), and
  Supabase › Auth › Providers › Google with the web client id and secret.

### 5. Full level decks

- `core/db/curriculum.ts`: `addLevelWords(bundle, level, now)`. It reuses
  `ensureDeck`/`ensureCard`, and creates missing items in the new state
  (`newSrsState`, not `seedState`), so Review introduces them under
  `newPerDay`. Existing cards and items are left as they are. It returns the
  number of cards added.
- A composable (`useLessons` or a new `useLevelDecks`) loads the level's words
  through `useContent` and calls it.
- Decks page: for each level of the current bundle, an "Add all words" action
  that reports the count added. It is offered for both courses (Arnaud asked
  for HSK; the code is the same, so this is the builder's call to expose
  TBCL too).

### 6. Release

- `release.yml`: the tag default track goes from `internal` to `alpha`. The
  manual dispatch keeps the track choice.
- `docs/play-store.md` "How a release ships" is updated to match.

## Left to the builder

The plugin choice and its version, the exact copy, where the level action sits
on the Decks page (a menu on each curriculum deck card or a list below), the
tests (`core/db/curriculum.ts` first, a SQL behaviour note for the RPC), and
the native-element allowlist if anything non-Kanto is needed.
