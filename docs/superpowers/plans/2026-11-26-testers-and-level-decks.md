# Testers, Google sign-in, level decks, closed-test releases — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Testers get Arnaud's decks (all cards new) when they sign in, and the onboarding tells them. Google sign-in. One-tap "add every word of this level". Tags release to the closed test.

**Architecture:** A security-definer Postgres function copies the source account's decks and cards into a tester's rows. The client calls it once after sign-in, then syncs. Level fill reuses `core/db/curriculum.ts`'s `ensureDeck`/`ensureCard` and seeds `newSrsState` items. Google sign-in uses Supabase `signInWithIdToken` on Android and `signInWithOAuth` on the web.

**Tech Stack:** Nuxt 4, Vue 3, Dexie, Supabase (Postgres, Auth), Capacitor 8, Kanto, Vitest, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-11-26-testers-and-level-decks-design.md`

## Global Constraints

- The repo is public: no tester email and no Arnaud account id in any committed file.
- All copy is English, sentence case, terse, no emoji.
- No hard-coded colour, size, duration or radius: use Kanto tokens.
- `core/srs` and `core/chinese` stay pure; `core/db` may use Dexie but never Vue, Nuxt or Capacitor.
- Pages go through composables, never Dexie or `core/db` directly.
- Kanto first. Any native interactive element needs an allowlist entry in `test/integrity/native-elements.allowlist.ts`.
- No `Co-Authored-By` or AI attribution in commits.

## Review Focus

1. A tester who signs in twice (or on a second device) must not get duplicate decks or reset cards they already reviewed. This is covered by the RPC's claim row and `on conflict do nothing`; Task 1 SQL notes it, and Task 2 tests that the client calls the RPC once per user per load.
2. The source account itself (Arnaud) signing in must get `tester: false`, with no copy onto itself. Covered by the Task 1 SQL guard.
3. A level fill on a deck the learner already partly studied must leave existing items untouched (`reps`, `due`). Covered by a Task 3 test.
4. A level fill after the learner deleted a card from that level restores the card, consistent with lessons (`ensureCard`). Covered by a Task 3 test.
5. Google sign-in cancelled by the user (plugin throws or returns no token) must leave no error banner beyond a quiet state. Covered by a Task 4 test.

---

### Task 1: Server — tester tables and `claim_tester_decks`

**Files:**
- Create: `supabase/migrations/0006_testers.sql`
- Create: `supabase/testers.local.sql.example` (committed template with placeholders)
- Modify: `.gitignore` (add `supabase/testers.local.sql`)
- Create (not committed): `supabase/testers.local.sql` with the testers' emails (Arnaud supplies them) and the source lookup `select id from auth.users where email = '<SOURCE_EMAIL>'` (Arnaud supplies the email)

**Interfaces:**
- Produces: RPC `claim_tester_decks()` → `jsonb`, either `{"tester": false}`, `{"tester": true, "imported": false}` or `{"tester": true, "imported": true, "decks": int, "cards": int, "bundles": text[]}`.

- [ ] **Step 1: Write `0006_testers.sql`**, following the spec §1 exactly. Notes:
  - Tables `testers(email text primary key)`, `tester_source(id boolean primary key default true check (id), user_id uuid not null references auth.users on delete cascade)`, `tester_claims(user_id uuid primary key references auth.users on delete cascade, claimed_at bigint not null)`. All have RLS enabled and no policies.
  - Function: `language plpgsql security definer set search_path = ''`, `revoke all … from public, anon; grant execute … to authenticated;`, header comment in the style of `0003`.
  - now in ms: `(extract(epoch from clock_timestamp()) * 1000)::bigint`.
  - Copy `public.decks` columns as they exist after `0004_deck_bundle.sql` (check which columns 0004/0005 added). Copy `public.cards` of non-deleted source decks where `deleted_at is null`. Items: `insert … select c.id || ':' || d.dir, …, 'new', now, 0, 0, 0, 0, 0, 0, 0, null, now from copied cards cross join (values ('recognition'),('production')) d(dir)`, with `on conflict do nothing` on all three tables.
  - Claim insert first, with `on conflict do nothing`. If no row was inserted, return `imported: false`. This makes two concurrent calls safe.
- [ ] **Step 2: Write the example file and the `.gitignore` line.** Run `git check-ignore supabase/testers.local.sql` and expect it to print the path.
- [ ] **Step 3: Commit** `0006_testers.sql`, the example file and `.gitignore`.

### Task 2: Client — claim on sign-in, `tester` state

**Files:**
- Modify: `app/composables/useAuth.ts`
- Modify: `test/composables/useAuth.test.ts`

**Interfaces:**
- Consumes: RPC from Task 1.
- Produces: `useAuth().tester: Readonly<Ref<TesterStatus | null>>`, exported type `TesterStatus = { tester: boolean; imported: boolean; decks: number; cards: number; bundles: Bundle[] }` (missing fields default to 0/[]).

- [ ] **Step 1: Failing tests** in `useAuth.test.ts`:
  - `claims tester decks once per signed-in user`: emit `SIGNED_IN` twice for `u1`, plus `TOKEN_REFRESHED`. Expect `rpc` called once with `'claim_tester_decks'`.
  - `exposes the tester status`: rpc resolves `{ data: { tester: true, imported: true, decks: 2, cards: 40, bundles: ['taiwan'] } }`. Expect `tester.value` to equal it.
  - `syncs after an import`: expect the mocked `useSync().syncNow` (mock `~/composables/useSync`) called once when `imported: true`, and not called when `imported: false`.
  - `a failed claim never blocks sign-in`: rpc rejects. `user.value` is still set, `tester.value` is null and `error.value` is `''`.
- [ ] **Step 2:** Run `npx vitest run test/composables/useAuth.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement.** In the `onAuthStateChange` listener and after the initial `getSession`, when a user is present and their id is not in a module-scope `Set<string>`, add the id and call `claimTesterDecks()`. Clear `tester` on sign-out. Import `useSync` lazily inside the function, so there is no import cycle.
- [ ] **Step 4:** Run again. Expect PASS. Then run `npm test`.
- [ ] **Step 5: Commit.**

### Task 3: Core — `addLevelWords`

**Files:**
- Modify: `core/db/curriculum.ts`
- Modify: `test/db/curriculum.test.ts`

**Interfaces:**
- Produces: `export async function addLevelWords(input: { bundle: Bundle; level: LevelRef; words: Word[]; now: number }): Promise<number>`. It returns the number of cards created or restored.

- [ ] **Step 1: Failing tests** in `curriculum.test.ts` (reuse `words`, `level`, `NOW`):
  - `adds every word of the level as new cards`: returns 2; deck `curriculum:<mainland prefix>1` exists; 4 items, each `state: 'new'`, `due: NOW`, `reps: 0`; outbox has deck, 2 card and 4 item entries.
  - `leaves studied items alone`: `completeLesson(base)` first, then `addLevelWords`. Returns 0, and items keep their post-lesson `state`/`due`.
  - `restores a deleted card`: soft-delete word 1's card. `addLevelWords` returns 1, and the card has `deletedAt === null`.
  - `adds the deck to a non-empty study selection` (same behaviour as `ensureDeck` for lessons).
- [ ] **Step 2:** Run `npx vitest run test/db/curriculum.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement** in one Dexie `rw` transaction over decks, cards, items, outbox and settings. Use `ensureDeck`, then for each word `ensureCard`, then items. Add a small `ensureNewItem(wordId, dir, now)` that writes `{ ...newSrsState(now), id, cardId, dir, suspended: false, updatedAt: now }` when the item is missing. Make `ensureCard` return `boolean` (written or not) to count the cards. The lesson callers ignore the value.
- [ ] **Step 4:** Run again. Expect PASS. Then run `npm test`.
- [ ] **Step 5: Commit.**

### Task 4: Google sign-in

**Files:**
- Modify: `package.json` (add the plugin), `capacitor` sync output under `android/`
- Modify: `nuxt.config.ts` (`runtimeConfig.public.googleWebClientId: ''`)
- Modify: `.env.example` (`NUXT_PUBLIC_GOOGLE_WEB_CLIENT_ID=`)
- Modify: `app/composables/useAuth.ts`, `app/components/SignInForm.vue`
- Modify: `test/composables/useAuth.test.ts`
- Modify: `.github/workflows/release.yml` and `ci.yml` (pass the `NUXT_PUBLIC_GOOGLE_WEB_CLIENT_ID` secret, and add it to the secrets check in release)
- Modify: `docs/play-store.md` (a "Google sign-in setup" section, and the secret in the table)

**Interfaces:**
- Produces: `useAuth().signInWithGoogle(): Promise<void>` (never throws; failures go to `error`; a cancel sets nothing).

- [ ] **Step 1: Pick the plugin.** Check `npm view @capgo/capacitor-social-login peerDependencies` for `@capacitor/core` ^8. If it is not compatible, use `@codetrix-studio/capacitor-google-auth` (or another one that supports Capacitor 8) and note the choice in the commit message.
- [ ] **Step 2: Failing tests:**
  - `native: signs in with the Google id token`: mock `Capacitor.isNativePlatform` → true and the plugin → `{ idToken: 't' }`. Expect `signInWithIdToken` called with `{ provider: 'google', token: 't', nonce: <raw nonce> }`.
  - `web: redirects through Supabase OAuth`: expect `signInWithOAuth({ provider: 'google', options: { redirectTo: origin } })`.
  - `a cancelled Google sign-in sets no error` (Review Focus 5): the plugin rejects with a cancel. `error.value === ''`.
- [ ] **Step 3: Implement.** Generate the nonce with `crypto.getRandomValues`. Pass its SHA-256 hex to the plugin, and the raw nonce to Supabase. Recognise a cancel by the plugin's documented cancel code/message.
- [ ] **Step 4: `SignInForm.vue`:** add `<kt-button variant="secondary" size="medium" icon="…">Continue with Google</kt-button>` above the email input, disabled while `loading`. Then add a `kt-divider` (check `dist/AGENTS.md` for the Kanto divider component) labelled "or".
- [ ] **Step 5:** Run `npm test`, `npm run typecheck` and `npm run android:sync`. All must pass.
- [ ] **Step 6: Docs.** In `play-store.md`: (1) Google Cloud › Credentials: a Web client (Supabase callback `https://<project>.supabase.co/auth/v1/callback`) and an Android client (`fr.arnaudmichel.fanka`), with the SHA-1 from Play Console › App integrity › App signing key; add a second Android client with the debug key's SHA-1 (`keytool -list -v -keystore ~/.android/debug.keystore -storepass android`). (2) Supabase › Authentication › Providers › Google: the web client id and secret; leave "Skip nonce check" off. (3) GitHub secret `NUXT_PUBLIC_GOOGLE_WEB_CLIENT_ID`.
- [ ] **Step 7: Commit.**

### Task 5: Onboarding tester notice

**Files:**
- Modify: `app/pages/welcome.vue`

**Interfaces:**
- Consumes: `useAuth().tester` (Task 2).

- [ ] **Step 1:** On the account step, under the "Signed in as" alert, add `<kt-alert v-if="tester?.tester" variant="info" heading="Tester decks" :description="testerLine" />`.
- [ ] **Step 2:** Write `testerLine` with this exact copy. When `imported`: `"You're a tester, so Arnaud's decks are already in your account: ${decks} decks, ${cards} cards, all new. Your reviews start from zero."`. Otherwise: `"You're a tester, so Arnaud's decks are already in your account."`. When `bundles` does not include the chosen `bundle`, append `" They're in the ${courseName} course; switch in Settings › Study."`, where courseName is `Mainland` or `Taiwan`.
- [ ] **Step 3:** Run `npm test` (the integrity tests included) and `npm run typecheck`. Expect PASS.
- [ ] **Step 4: Commit.**

### Task 6: Decks page — "Add all words"

**Files:**
- Create: `app/composables/useLevelDecks.ts`
- Create: `test/composables/useLevelDecks.test.ts`
- Modify: `app/pages/decks/index.vue`

**Interfaces:**
- Consumes: `addLevelWords` (Task 3), `useContent().loadIndex/levelWords`, `useSettings().settings.bundle`.
- Produces: `useLevelDecks(): { levels: Ref<LevelRef[]>; load(): Promise<void>; addAll(level: number): Promise<number>; adding: Ref<number | null> }`.

- [ ] **Step 1: Failing test:** `addAll(1)` loads the words for the current bundle and calls `addLevelWords` with them and `Date.now()`, then returns its count. `adding` is `1` during the call and `null` after.
- [ ] **Step 2:** Run it. Expect FAIL. Implement it. Run it. Expect PASS.
- [ ] **Step 3: Page.** Add a section below the deck list: heading `"Full levels"`, and for each level a row with the level name, `wordCount` words, and a `kt-button variant="secondary" size="small"` labelled `"Add all words"` (disabled while `adding === level`). On success, show `toaster.success(`${n} words added to ${name}`)` (or `"Every word is already in ${name}"` when n is 0), then call `loadDecks()`. On failure, show `toaster.error("Couldn't add the words", { description: 'Try again.' })`. Use a Kanto list or card component from `dist/AGENTS.md`.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expect PASS.
- [ ] **Step 5: Commit.**

### Task 7: Release to the closed test

**Files:**
- Modify: `.github/workflows/release.yml` (`track: ${{ inputs.track || 'alpha' }}`, header comment, dispatch default stays `internal` → change it to `alpha`)
- Modify: `docs/play-store.md` "How a release ships" (a tag goes to the closed test; promote from closed testing to production)

- [ ] **Step 1:** Make the edit. Then run `grep -n "alpha" .github/workflows/release.yml` and expect the track line and the default.
- [ ] **Step 2: Commit.**
