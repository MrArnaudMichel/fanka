# Google Play

How Fanka gets onto Google Play and how each release ships. The build side
(signing, versions) is in `docs/android.md`.

## How a release ships

    npm version patch          # or minor; commits and tags vX.Y.Z
    git push --follow-tags

The tag starts `.github/workflows/release.yml`. It checks the tag matches
`package.json`, runs the tests, builds the signed AAB, uploads it to Play's
**closed testing** track (`alpha`), rolled out to the testers at once, and
attaches it to a GitHub Release. Nothing is promoted by hand for testers.

For production, **promote it in the Play Console** (Test and release › Closed
testing › Promote release › Production). Play refuses a `versionCode` it has
already seen, on any track, so rebuilding the same version for another track
always fails: promote, never re-upload.

Running **Release** by hand (GitHub › Actions) is only for a commit whose
version is not on Play yet, or for the draft-app case below. It skips the tag
check and the GitHub Release.

If a release run fails after the upload, bump the version and tag again rather
than re-running.

`.github/workflows/ci.yml` runs typecheck, tests and a debug APK on every push
to `main` and every pull request.

## GitHub secrets

Settings › Secrets and variables › Actions, repository secrets:

| Secret | Value |
|---|---|
| `FANKA_KEYSTORE_BASE64` | `base64 -w0 ~/.android/fanka-upload.jks` |
| `FANKA_KEYSTORE_PASSWORD` | `storePassword` in `android/keystore.properties` |
| `FANKA_KEY_ALIAS` | `fanka-upload` |
| `FANKA_KEY_PASSWORD` | `keyPassword` in `android/keystore.properties` |
| `PLAY_SERVICE_ACCOUNT_JSON` | the service account's JSON key, whole file |
| `NUXT_PUBLIC_SUPABASE_URL` | from `.env` |
| `NUXT_PUBLIC_SUPABASE_ANON_KEY` | from `.env` |
| `NUXT_PUBLIC_GOOGLE_WEB_CLIENT_ID` | the Google web client id (below) |

The release job runs in the `play` environment. Add a required reviewer there
(Settings › Environments › play) to approve each release by hand.

## Google sign-in

The app signs in with Google through the system account picker on Android
(`@capgo/capacitor-social-login`) and Supabase's OAuth redirect on the web.
Either way, the session is an ordinary Supabase one.

1. https://console.cloud.google.com, the same project as the service account,
   APIs & Services › OAuth consent screen: External, app name Fanka, support
   email contact@arnaudmichel.fr, scopes `email`, `profile`, `openid`.
   Publish it, otherwise only accounts listed as test users can sign in.
2. Credentials › Create credentials › OAuth client ID:
   - **Web application**, named `Fanka web`. Authorized redirect URI:
     `https://<project-ref>.supabase.co/auth/v1/callback`. Keep the client id
     and the secret.
   - **Android**, named `Fanka Play`: package `fr.arnaudmichel.fanka`, and
     the SHA-1 from Play Console › Test and release › App integrity › App
     signing key certificate (Play re-signs every build with it).
   - **Android**, named `Fanka debug`: same package, with the SHA-1 printed by
     `keytool -list -v -keystore ~/.android/debug.keystore -storepass android`,
     so `npm run android:run` builds can sign in too.
3. Supabase › Authentication › Sign In / Providers › Google: enable it and
   paste the web client id and secret. Leave "Skip nonce check" off. Under
   URL Configuration › Redirect URLs, keep `fanka://auth` and the site URL.
4. Put the web client id in `.env` as `NUXT_PUBLIC_GOOGLE_WEB_CLIENT_ID` and
   in the GitHub secret of the same name.

Signing in fails with `USER_CANCELLED` or "developer console is not set up
correctly" right after an account is picked when the build's SHA-1 has no
Android client. Check step 2 first.

## Testers' decks

Testers who sign in, with Google or by email, get a copy of the source
account's decks with every card new, once (`claim_tester_decks`,
`supabase/migrations/0006_testers.sql`). The emails are not in the repository:
copy `supabase/testers.local.sql.example` to `supabase/testers.local.sql`
(git-ignored), fill it in and paste it into the Supabase SQL editor after the
migration. To add a tester later, insert one more row into `public.testers`.

## The upload key

`~/.android/fanka-upload.jks`, alias `fanka-upload`, with its password in
`android/keystore.properties` (untracked). Keep a copy of both in a password
manager. Play App Signing holds the real signing key; if the upload key is
lost, Play Console › Test and release › App integrity › Request upload key
reset.

## First release, once

The Play API cannot create an app, so the first steps are by hand.

### 1. Create the app

Play Console › Create app:

- App name: Fanka
- Default language: English (United States) – en-US
- App or game: App
- Free or paid: Free
- Accept the declarations.

### 2. Set up the app (Dashboard › Set up your app)

- **Privacy policy:** https://fanka.arnaudmichel.fr/privacy
- **App access:** All functionality is available without special access.
  (Signing in is optional and only adds sync.)
- **Ads:** No, the app does not contain ads.
- **Content rating:** see below.
- **Target audience:** 18 and over (and 16–17 if wanted). Do not include
  under 13: that brings in the Families policy.
- **News app:** No.
- **Data safety:** see below.
- **Government app:** No. **Financial features:** none. **Health:** none.
- **App category:** Education. Contact email: contact@arnaudmichel.fr.
  Website: https://fanka.arnaudmichel.fr
- **Store listing:** see below.

### 3. Create the service account for CI

1. https://console.cloud.google.com › create a project (e.g. `fanka-play`).
2. APIs & Services › Library › **Google Play Android Developer API** › Enable.
3. IAM & Admin › Service accounts › Create: name `play-publisher`, no role.
4. On the account › Keys › Add key › JSON. Store the downloaded file in a
   password manager; it goes in `PLAY_SERVICE_ACCOUNT_JSON`, then delete the
   local copy.
5. Play Console › Users and permissions › Invite new users: the service
   account's email. App permissions › Fanka, with: View app information,
   Release apps to testing tracks, Release to production, exclude devices
   and use Play App Signing. Invite.

### 4. First upload, by hand

1. `npm run android:bundle` →
   `android/app/build/outputs/bundle/release/app-release.aab`.
2. Test and release › Testing › Internal testing › Create new release.
   Accept Play App Signing, upload the AAB, release name `1.0.0`, notes
   "First release". Save, review, roll out.
3. Testers tab: create an email list with your own address and open the
   opt-in link on the phone.

From here on the tag workflow uploads. Version 1.0.0 is now on Play, so the
first tag is `v1.0.1`: run `npm version patch` before tagging. A tag pushed
before the app exists in the Console fails at the upload step (package not
found). If Play answers "Only releases with
status draft may be created on draft app", the app has not been through its
first review yet: run **Release** by hand with status `draft`, then roll it
out from the Console.

### 5. Closed test: 12 testers for 14 days

A new personal account needs a closed test with at least 12 testers opted in
for 14 days in a row before it can apply for production.

1. Test and release › Testing › Closed testing › Create track (or use
   `Alpha`). Countries: all.
2. Testers: an email list (or Google Group) of at least 12 people with Google
   accounts. Share the opt-in link; each one must accept and install.
3. Send a build: tag a release (`npm version patch && git push --follow-tags`); it lands on the closed track by itself.
4. After 14 days: Dashboard › Apply for production. Google asks how the test
   went; answer from what testers reported.
5. Once approved: promote the closed-test release to production.

## Store listing

**App name** (30): Fanka

**Short description** (80):

> Mandarin for Mainland or Taiwan: HSK and TBCL lessons, reviews and writing.

**Full description** (4000):

> Fanka teaches Mandarin Chinese with short lessons and spaced repetition.
>
> Choose what you learn when you start:
>
> - Mainland Chinese: simplified characters and pinyin, with every word of the
>   HSK syllabus, levels 1 to 9.
> - Taiwanese Mandarin: traditional characters, zhuyin and pinyin, with every
>   word of the TBCL, Taiwan's official standard, levels 1 to 7.
>
> Each lesson brings 10 new words: discover them with their pronunciation,
> meaning and an example sentence, practise them with quick exercises, and they
> join your daily reviews. Every three lessons, a writing session teaches you to
> draw them stroke by stroke.
>
> - Spaced repetition that schedules each word just before you would forget it
> - Writing practice with stroke order
> - Pronunciation with your device's own voice
> - Stats: retention, streak, forecast of upcoming reviews
> - Daily reminders
> - Your own decks and card import
> - The 80 most common radicals (Taiwan course)
>
> Fanka works offline. Without an account, everything stays on your phone. Sign
> in with your email to sync across devices; there are no ads, no tracking and
> no analytics.

**Graphics** (`store/`, rebuilt with `node scripts/build-brand.mjs`):

- App icon: `store/icon-512.png`
- Feature graphic: `store/feature-graphic.png`
- Phone screenshots, 2 to 8, 9:16 or 16:9, at least 1080 px wide: take them on
  the phone (Today, a lesson's word, an exercise, Review with a card revealed,
  Writing, Stats).

## Data safety answers

- Does the app collect or share user data? **Yes, collects.**
- Is all data encrypted in transit? **Yes.**
- Can users request deletion? **Yes** —
  https://fanka.arnaudmichel.fr/delete-account
- Data types collected:
  - **Personal info › Email address** — collected, not shared; optional;
    purpose: Account management.
  - **App activity › Other user-generated content** (decks, cards, writing
    attempts) — collected, not shared; optional; purpose: App functionality.
  - **App activity › App interactions** (review history, settings) —
    collected, not shared; optional; purpose: App functionality.
- Collection is optional: every type above is collected only when the learner
  signs in.
- Not collected: location, contacts, photos, audio, device IDs, diagnostics,
  financial info.

## Content rating answers (IARC)

- Category: **Reference, News, or Educational**.
- Violence, sexuality, language, controlled substances, gambling: **No** to
  all.
- Users interact or exchange content: **No**.
- Shares location: **No**. Digital purchases: **No**.

Expected result: Everyone / PEGI 3.
