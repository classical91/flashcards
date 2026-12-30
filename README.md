# Flashcards Library (React + Vite)

## Overview

Flashcards Library is a single-page React application for studying vocabulary decks in a card-flip workflow. The app ships with starter decks, lets you create additional decks under predefined source sections, supports bulk card import from pasted text (including Quizlet-style tab-separated rows), and syncs your library and study progress through the bundled Node API.

## Project Type

This repository is a Vite React app with a small Node API server for cloud library sync.

## Current Features (verified from code)

- Browse decks grouped into three library sections: **GPT**, **Wikipedia**, and **Oxford Dictionaries**.
- Study cards with a two-sided flashcard UI (term/definition) and flip interactions.
- Navigate cards with buttons and keyboard shortcuts:
  - `Space` / `Enter`: flip card
  - `Left` / `Right`: previous/next card
  - `K`: mark/unmark current card as known
  - `S`: shuffle current deck for this session
  - `*`: star/unstar the current card
  - `1`–`4`: grade the current card during a review session (Again/Hard/Good/Easy)
- Track progress per deck:
  - known card count
  - remaining card count
  - progress meter
  - optional “Only remaining” study mode
- Star cards with the gold star in the card's corner or beside each word in
  **View all**. Stars sync with the library and survive a progress reset.
  The **Starred** tab in the study view studies only starred cards, and
  View all can filter to just the starred list.
  While studying the starred list, the deck tools act on it too: View,
  Share, Edit and Reset cover only the starred cards, and cards added
  or imported there are starred automatically.
- Search inside a deck from **View all**: type an author, a topic or any word
  and the list narrows to the cards that mention it, in the term or the
  definition, with the matches highlighted. Every word must match, in any
  order; case and accents are ignored ("bronte" finds "Brontë"). Tap a card
  in the list to jump straight to it.
- Study with spaced repetition:
  - grade a card Again / Hard / Good / Easy; each button shows when the card
    would next come back
  - an SM-2 style schedule is stored per card and syncs with the library
  - **Review** in the study view works through cards that are due now, most
    overdue first, then cards that have never been graded. A card answered
    Again really does wait its ten minutes; when the queue empties the deck
    says when the next card is coming back
  - the home page lists how many cards the day holds and which decks they are
    in, counting cards scheduled for later today as well as ones ready now
- Take a multiple-choice **Quiz** on any deck from the study view. Wrong
  answers are drawn from the deck's other cards. The quiz settings are saved
  on the device: which cards (all or starred), how many questions (5, 10, 20
  or all), how many choices per question (2–6), whether to show the word, the
  definition, or a mix, and whether to move on automatically after a correct
  answer. Press `1`–`6` to answer and `Enter` for the next question; the
  results list every miss and offer **Retry missed**.
- Shuffle is session-only: it changes the order you study in, not the deck
  itself, and **Unshuffle** puts it back.
- Search decks _and_ cards from the home page. Card hits open the deck at the
  matching card.
- See when each deck was last updated, at the bottom of its row on the topic page
  and at the bottom of its study page. Adding, editing, moving or deleting cards
  and renaming or moving the deck count as updates; studying does not.
- Create new decks inside any section.
- Select several decks at once: on a topic page, press **Select**, tick the
  decks (or use the select-all box), then **Move** them to another topic or
  **Delete** them after a single confirmation. `Esc` or **Done** leaves select
  mode.
- Bulk import cards when creating a deck, or into an existing one with a
  choice of **Add to deck** (keep the current cards) or **Replace deck** (swap
  the whole card list for the import, after a confirm). Words that appear in
  both the old and new list keep their study progress.
- **Deck Tools → Import / Export** holds Bulk import and an Export to AI list
  (ChatGPT, Claude, Grok). Export copies the deck's cards with a prompt asking
  the AI to bring the definitions up to date and make each one unique, then
  opens that AI. Short lists are prefilled into the new chat; long ones are
  pasted from the clipboard.
- Parse pasted lines in multiple formats:
  - `term<TAB>definition` (Quizlet-style)
  - `term - definition` (supports spaced hyphen/en dash/em dash)
  - `term: definition`
  - `term-definition`
- Share a single deck with a link: **Share deck** in the study view publishes a
  copy and copies a `/d/<shareId>` URL to the clipboard. Opening that link
  previews the deck and offers to add it to your own library.
- Persist state in cloud sync storage:
  - library/deck content
  - per-deck study progress, including review schedules
  - selected deck
  - preferences: pinned decks, recently viewed decks, theme and accent colour
- Download the whole library as a JSON backup file and restore it later
  (**⋯ → ☁ Sync → Backup file**).
- Includes starter decks in `src/data`, filed under three topics:
  - **GPT:** `Positive Adjectives`
  - **Wikipedia:** `emotions1`, `emotions2`
  - **Oxford Dictionaries:** empty, for decks you add yourself

## Tech Stack

- **Runtime/UI:** React 18
- **Language:** TypeScript
- **Bundler/Dev server:** Vite 5
- **React integration:** `@vitejs/plugin-react`
- **Styling:** Plain CSS (`src/styles.css`)
- **Persistence:** PostgreSQL when `DATABASE_URL` is configured; in-memory API storage otherwise

## Requirements

- Node.js 18+ (Node 20 LTS recommended)
- npm (project includes `package-lock.json`)

## Install Dependencies

```bash
npm install
```

## Run Locally (Development)

```bash
npm run dev
```

Vite will print the local URL (typically `http://localhost:5173`).

## Build

```bash
npm run build
```

This runs TypeScript project build checks (`tsc -b`) and then creates a production bundle with Vite.

## Production Preview / Start

To run the built app locally in production mode:

```bash
npm run build
npm run start
```

The production server serves `dist/` and the `/api/*` sync routes on the same port.

## Cloud Sync

### How two devices are merged

Snapshots are version 2. Every section, deck, card and per-deck progress entry
carries an optional `updatedAt`, and the snapshot carries deletion tombstones
for sections, decks and cards. Merging is deterministic:

**Library content**

- A tombstone removes the entity on both devices, so deletes actually
  propagate instead of being undone by whichever device still had the item.
- A tombstone loses to an entity edited or re-created after the delete.
- Deleting a deck records one tombstone for the deck, not one per card — a
  large deck would otherwise blow the snapshot's tombstone budget. Cards and
  decks are checked against their container's tombstone as well as their own,
  which is what stops a stale device injecting the old contents of a deck or
  topic whose slug-derived id has since been re-used.
- Tombstones expire after 90 days, which bounds snapshot growth; a device
  offline longer than that can resurrect what it still holds.
- Two edits to the same id are settled by `updatedAt`, newest wins.

**Study progress** merges per card, not per deck. Taking one device's whole
progress object would mean a card graded on the phone is erased the moment the
laptop so much as navigates — the two were never really in conflict, they
touched different cards.

- Review schedules merge per card, keeping the later `lastReviewedAt`.
- Known marks merge per card using `knownUpdatedAt`, which records when each
  card's known state last changed either way. A side with a stamp beats one
  without, so an explicit unmark wins over a mark carried by a client too old
  to stamp anything.
- Where neither side has ever stamped a card, marks are unioned — the
  behaviour from before stamps existed, so upgrading drops nothing.
- Reset progress sets `resetAt` and stamps every cleared card, so the reset
  propagates instead of being refilled by whichever device still holds the
  old marks and schedules.
- `currentCardId` and `studyMode` merge under `positionUpdatedAt`, which only
  moves when the user actually navigates or changes mode. Flipping a card
  isn't a move, and `isFlipped` is never taken from the other device.

**Preferences**: pins, theme and accent move as one timestamped group; view
times merge per deck by keeping the later one.

Every tie falls to the local device, so repeated merges converge.

Version 1 snapshots are read and upgraded, and the server still accepts them,
so a device that has not been reloaded keeps syncing.

New installs generate a private sync key on first use and store it in the browser. Use the same key on another browser or device to load the same cloud library.

There is no build-time sync key. The client used to read `VITE_FLASHCARDS_SYNC_KEY`, but Vite writes every `VITE_*` value into the public JavaScript bundle, so that key — and read/write access to its library — was visible to anyone who opened the site. The variable is now ignored (the build prints a warning if it is still set). Devices that already saved a key keep it; to put a new device on a shared library, paste its key into the Sync panel.

There are no user accounts or per-user permissions. Anyone with a sync key can access or edit that cloud library, so keep private keys private and rotate to a new key if one is shared accidentally.

### Why new libraries need a generated key

Generated keys are `fc_` followed by 24 hex characters from 12 bytes of `crypto.getRandomValues` — 96 random bits, which is not guessable. There is no weaker fallback: a browser without Web Crypto gets no key (sync stays off) rather than a predictable one. A hand-typed key like `flashcards` or `password` is, and guessing a key means being able to **overwrite a library**, not merely read it. Earlier versions are kept (see below), but only for a while, and anyone holding the key can read them too.

So creating a library requires a key that came from the generator (the `fc_` prefix plus at least 16 more characters). This gates creation only:

- Reading any well-formed key still works.
- A library that already exists keeps saving under whatever key it has, including keys predating this rule. Nobody is stranded.
- Typing a key that has no library yet is refused with a message pointing at **New key**.

Set `ALLOW_CUSTOM_LIBRARY_IDS=true` on the server if you deliberately want new libraries under hand-picked ids.

For durable cross-device storage, configure `DATABASE_URL` for the Node server. Without it, the API uses process memory, which works across browsers while the server is running but is lost when the server restarts. With `NODE_ENV=production` the server refuses to do that: if `DATABASE_URL` is missing (or the database cannot be reached at start-up) `/api/health` returns 503 and API calls are refused, unless `ALLOW_MEMORY_STORAGE=true` is set deliberately.

### Revisions and conflicts

Every library has a revision number. The app sends the revision it last saw in `If-Match` on every save — `0` when it has not loaded the library yet — and the server answers `409` with the current cloud snapshot when the cloud has moved on, which the app merges and saves again. Two devices creating the same library at the same moment get the same treatment: one wins, the other receives a `409` with the winner's snapshot. Saves from one device are sent one at a time, and a response that arrives after you switch to another key is ignored.

A `PUT` without `If-Match` is still accepted, for older integrations, and overwrites whatever is in the cloud. Set `REQUIRE_LIBRARY_REVISION=true` once every writer sends `If-Match`; the server then answers `428` to unconditional writes.

### Earlier versions

Saves replace the library in place, so the server keeps earlier copies to undo a bad one. Before an update it copies the version being replaced into `library_history` when the newest kept copy is at least `LIBRARY_HISTORY_INTERVAL_MINUTES` old (default 10), and always when the save removes at least 10 cards and 20% of them. Auto-save runs after every edit, so this keeps roughly one copy per 10 minutes of editing plus the version before any large deletion. The newest `LIBRARY_HISTORY_LIMIT` copies (default 50) are kept per library; `0` turns history off. Deleting a library from `/admin` deletes its history too.

In the app, **⋯ → ☁ Sync → Earlier versions** lists them while the device is connected. **Restore** _replaces_ the topics, decks and cards with that version rather than merging it: everything in the version is stamped as changed now, and everything not in it gets a deletion record, so other devices follow the restore when they next sync instead of merging today's content back. Study progress from both versions is kept, and preferences are not changed. The restore is an ordinary save, so the version it replaces may itself be kept in the history. To be sure you can go back, download a backup first.

`GET /api/libraries/:id/history` lists versions (revision, `updatedAt`, section/deck/card counts) and `GET /api/libraries/:id/history/:revision` returns one version's snapshot. Like reading the library, the sync key is the only credential, and both count against the read rate limit.

### Rate limits

The API counts requests per client address in memory and answers `429` with a `Retry-After` header past these defaults:

| Limit                                                        | Default          | Variable                              |
| ------------------------------------------------------------ | ---------------- | ------------------------------------- |
| Reads (library, card of the day, recent cards, shared decks) | 300 per minute   | `RATE_LIMIT_READS_PER_MINUTE`         |
| Library saves                                                | 120 per minute   | `RATE_LIMIT_WRITES_PER_MINUTE`        |
| New cloud libraries                                          | 20 per hour      | `RATE_LIMIT_LIBRARY_CREATES_PER_HOUR` |
| New share links                                              | 30 per hour      | `RATE_LIMIT_SHARE_CREATES_PER_HOUR`   |
| Failed `/admin` sign-ins                                     | 5 per 15 minutes | `RATE_LIMIT_ADMIN_LOGIN_FAILURES`     |

Set any of them to `0` to turn it off. `/api/health` is never limited. Behind a reverse proxy the client address comes from the last `X-Forwarded-For` entry; that is on automatically on Railway and controlled by `TRUST_PROXY` elsewhere. Counters live in the server process, so with several replicas each counts separately. Main Hub calls the card-of-the-day and recent-cards routes from one server address, so it shares the read budget — raise `RATE_LIMIT_READS_PER_MINUTE` if it polls more often than a few times a second.

For real deployment, run the Node server (`npm run start`) so the `/api` routes are available; see Deployment Notes. A static host serving only `dist/` gives you the app without cloud sync, sharing or Card of the Day.

### Viewing what is stored in the cloud

- **Your own key:** on the home screen, open the `⋯` actions menu → **☁ Sync**. The active key is in the "Sync key" field. It is also in `localStorage` under `flashcards.syncKey.v1`.
- **One library's cards:** `curl -s https://<host>/api/libraries/<syncKey>` returns the full snapshot (sections → decks → cards, plus progress).
- **Every stored key:** set `ADMIN_TOKEN` on the server, then:

  ```bash
  curl -s https://<host>/api/admin/libraries \
    -H "Authorization: Bearer $ADMIN_TOKEN"
  ```

  The response lists each sync key with `updatedAt`, `revision`, and section/deck/card counts, plus deck titles. It deliberately omits card terms and definitions — use the per-library route above to read actual card content. Supports `?limit=` (default 100, max 500). Without `ADMIN_TOKEN` set, the route returns 404.

- **Administration account:** open `/admin` on the deployed app. Sign in with
  `ADMIN_USERNAME` (defaults to `admin`) and `ADMIN_TOKEN` as the password. The
  dashboard shows all stored cloud libraries and supports confirmed permanent
  deletion. Browser sessions use a signed, HttpOnly, SameSite cookie and expire
  after eight hours.

## Card of the Day API

`GET /api/libraries/<syncKey>/daily-card?date=YYYY-MM-DD`

The same card the home screen leads with, resolved server-side and returned on
its own. Main Hub's Daily Dashboard reads this so it can show today's card
without holding the library.

```json
{
  "exists": true,
  "dateKey": "2026-09-10",
  "card": { "id": "…", "term": "…", "definition": "…" },
  "deck": { "id": "…", "title": "emotions1", "subtitle": "" },
  "section": { "id": "…", "title": "GPT" },
  "updatedAt": "…"
}
```

`date` is the **caller's** calendar day and defaults to the server's. A caller in
another timezone must send it, or the card turns over at the wrong hour.

The pick is `pickDailyCard()`: it's deterministic for the date and skips cards
already marked known while any unknown card remains. `server-daily-card.mjs`
restates that rule in plain JS because `server.mjs` runs untranspiled.
`src/lib/__tests__/dailyCard.test.ts` runs both implementations over the same
fixtures so the two can't drift.

### One card per library per day

The server is the single source of truth for which card is today's. The first
request for a library and a date picks with `pickDailyCard()` and stores the
pick in `daily_card_selections` (or in memory when there's no database). Every
later request for that date gets the same card back, whether it comes from a
phone, a laptop or Main Hub. Marking the card known, grading other cards,
renaming its deck or syncing from another device doesn't move it. A pick is
replaced only when its card is deleted, and the replacement uses the same rule.
The next date gets its own pick.

That makes the route a **get-or-create**, and it's idempotent. Its only write is
that one `{ deckId, cardId }` reference. The pick lives in its own table rather
than the library snapshot, so asking never bumps the library's revision and
never causes a sync conflict. Concurrent first requests go through a
compare-and-swap on `(library_id, date_key)`, so they all end up on one card.

A request reads the library first and the pick second, so a save can land in
between. To stop a request acting on a copy of the library that has just been
replaced, every write of the pick — the first one and any replacement — also
checks that the library's revision is still the one the request read. In
Postgres that check takes a share lock on the library's row, so it waits for a
save already in progress and cannot be overtaken by one. A request whose check
fails reads the library and the pick again and decides afresh. In practice,
that means:

- A card deleted on one device and restored on another before anyone asks is
  not replaced, and a restore can't bring a replaced card back into the slot.
- Requests made while study progress is being saved all get the same card.
- If a request still can't settle after five rounds, because the library is
  being written faster than it can be read, the route answers
  `503 {"error": "daily_card_conflict"}` with `Retry-After: 1`. It never
  answers with a card other than the stored one. Main Hub treats a 503 as a
  temporary failure.

Only dates within two days of the server's own UTC date are stored. That range
covers every time zone's "today". Other dates are worked out fresh, as before,
and nothing is stored for them. Stored picks older than that range are pruned,
and deleting a library from the admin page deletes its picks too.

The app asks this route for today's card once its cloud library has synced,
and shows that card. Before then, offline, or without a cloud library, it picks
locally with the same rule and keeps that pick in the browser. When the cloud
answers, its pick replaces the local one, including a pin saved by a version of
the app from before this change. The cloud always wins because it's the only
answer every device and Main Hub can agree on. The local pick was only ever
this one browser's guess. As a result, a device whose old pin differs switches
once, the first time it connects after upgrading. Study progress is never part
of this exchange, so reconnecting can't lose any.

A confirmation belongs to one library. The saved pick records which library
confirmed it as a short one-way hash of the sync key (`libraryFingerprint`),
never the key itself. Two libraries can share deck and card ids (the built-in
decks always do), so a matching card id proves nothing about whose pick it is.
When the device switches to another sync key, the previous library's pick is
set aside and the new library is asked for its own. Nothing is shown until it
answers. If it can't answer (offline, or the server is down), the card shown is
this device's own pick for the new library, marked **Not synced yet**, and
never the previous library's. A slow answer from a library the device has
already left is dropped. After a refresh, a saved confirmation counts only for
the library that gave it. A pick saved by an older version with only
`confirmed: true` loads as unconfirmed and is asked about again.

Things this route deliberately does **not** do:

- It never returns anything but the one card, its deck's title, and its topic's
  title. It returns no other card, no progress, no tombstones and no preferences.
- It never writes to the library. Revealing the answer somewhere else doesn't
  mark a card known or touch its review schedule.
- It never creates a library. Asking about a key with no library returns
  `exists: false` and stores nothing.

The sync key is still the credential, exactly as it is for `GET` on the library
itself — anyone holding it can already read everything, so this route grants
nothing new. A library that does not exist answers `200` with
`{"exists": false, "card": null}` rather than confirming or denying a key.

The concurrency tests in `src/__tests__/dailyCardPostgres.test.ts` run the
route against a real PostgreSQL and use row locks to force these races. They
are skipped unless a throwaway database is given:

```bash
DAILY_CARD_TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5432/postgres npx vitest run dailyCardPostgres
```

## Sharing a deck

Cloud sync moves a whole library between your own devices. Deck sharing is the
other direction: one deck, handed to someone else.

- **Publish:** open a deck and choose **Share deck**. The deck and its topic's
  name are POSTed to `/api/shared-decks`, which stores a snapshot and returns a
  random `shareId`. The link is copied to your clipboard.
- **Open:** visiting `/d/<shareId>` loads the app and prompts with a preview of
  the deck before anything is written. Declining leaves the library untouched.
- **Accepting** adds the deck as an independent copy. Deck and card ids are
  re-minted against your library, so an incoming deck can never overwrite or
  shadow one you already have — importing the same link twice gives you two
  decks, not a silent merge.

A share is a snapshot, not a subscription: later edits to your copy of the deck
do not change what someone opening an older link sees. Share links carry no
authentication — anyone with the id can read that deck — so treat a share link
as public until you stop it. Study progress is never included.

- **Stopping a link:** creating a share also returns a random manage token; the
  server stores only its hash. The device that shared keeps the token in
  `localStorage` (not in the synced library or backups) and lists its links
  under **⋯ → 🔗 Share links**, where **Stop sharing** sends
  `DELETE /api/shared-decks/:id` with `X-Share-Token`. The link then returns
  404 for everyone; anyone who already added the deck keeps their copy. A link
  shared from another browser, or before site data was cleared, can only be
  removed by an admin (`DELETE` with `Authorization: Bearer $ADMIN_TOKEN`), as
  can links created before manage tokens existed.
- **Expiry:** `POST /api/shared-decks` accepts `expiresInDays` (1–365), and
  `SHARED_DECK_TTL_DAYS` sets a server-wide default. With neither, links don't
  expire. Expired links read as not found and are deleted hourly.

## Environment Variables

### Server (Node API)

| Variable                           | Required          | Description                                                                                                                                                                                                        |
| ---------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DATABASE_URL`                     | Yes in production | PostgreSQL connection string. Without it the server uses in-memory storage (data lost on restart).                                                                                                                 |
| `PORT`                             | No                | HTTP port for the Node server (default: `3000`).                                                                                                                                                                   |
| `ALLOW_MEMORY_STORAGE`             | No                | Set to `true` to allow in-memory fallback even when `NODE_ENV=production`. Useful for local staging runs without a database.                                                                                       |
| `ADMIN_TOKEN`                      | No                | Strong admin password and bearer token. Enables `/admin`, the library directory API, and confirmed deletion. When unset, all admin API routes return 404.                                                          |
| `ADMIN_USERNAME`                   | No                | Username for `/admin`. Defaults to `admin`.                                                                                                                                                                        |
| `ALLOW_CUSTOM_LIBRARY_IDS`         | No                | Set to `true` to let a **new** cloud library be created under any well-formed id instead of only a generated `fc_…` key. Leave unset otherwise — it re-opens the guessable-key problem described under Cloud Sync. |
| `REQUIRE_LIBRARY_REVISION`         | No                | Set to `true` to reject library saves that do not send `If-Match` (see Revisions and conflicts).                                                                                                                   |
| `TRUST_PROXY`                      | No                | `true` to count rate limits by the last `X-Forwarded-For` entry, `false` to use the socket address. Defaults to `true` on Railway and `false` elsewhere.                                                           |
| `LIBRARY_HISTORY_LIMIT`            | No                | Earlier versions kept per library (default `50`; `0` disables history). See Earlier versions under Cloud Sync.                                                                                                     |
| `LIBRARY_HISTORY_INTERVAL_MINUTES` | No                | Minimum gap between two ordinary copies of a library (default `10`). A save that removes many cards is always copied.                                                                                              |
| `SHARED_DECK_TTL_DAYS`             | No                | Default lifetime of new share links in days (default `0`: no expiry). A share request can ask for its own `expiresInDays`.                                                                                         |
| `RATE_LIMIT_*`                     | No                | Per-client request budgets; see Rate limits under Cloud Sync. `0` disables one.                                                                                                                                    |

### Client (Vite build-time)

None. `VITE_FLASHCARDS_SYNC_KEY` is no longer read (see Cloud Sync): anything set at build time ends up in the public bundle.

## Deployment Notes

- Production runs the Node server (`npm run start`) on Railway, which serves the built `dist/` assets and the `/api` routes. Static hosting alone can't run cloud sync, sharing, Card of the Day or `/admin`.
- Railway deploys from its own GitHub connection on every push to `main`, with **Wait for CI** turned on in the service settings: a commit is deployed only after the GitHub **CI** workflow (`.github/workflows/ci.yml`) passes for it. Keep that setting on — without it, a commit that fails tests still goes to production. There is deliberately no GitHub Actions deploy workflow, so Railway is the only path to production.
- `railway.json` sets `/api/health` as the health check. It returns 503 when durable storage is unavailable (for example, `DATABASE_URL` missing in production), so Railway keeps the previous deployment serving instead of switching to a broken one.

## Folder Structure

```text
.
├─ index.html
├─ package.json
├─ vite.config.ts
├─ railway.json
├─ server.mjs                  Node API and static file server
├─ server-daily-card.mjs       Card of the Day selection
├─ server-recent-cards.mjs     recent-cards feed
├─ server-library-history.mjs  which earlier library versions are kept
├─ server-rate-limit.mjs       per-client rate limiter
└─ src/
   ├─ main.tsx
   ├─ App.tsx
   ├─ styles.css
   ├─ components/   HomeView, StudyView, SectionView, PinnedView, Overlays,
   │                QuizOverlay, SwipeRow, VersionHistory, SharedLinksPanel, Icons
   ├─ hooks/        useCloudSync, useDailyCard, useDebouncedPersist,
   │                useMediaQuery, useStudyKeyboard
   ├─ lib/          sync, syncCoordinator, merge, tombstones, restore, storage,
   │                share, sharedLinks, srs, quiz, backup, search, …
   ├─ data/         deck types and builders, snapshot format, starter decks
   └─ __tests__/    server, sync and Postgres tests (plus __tests__ beside lib/ and data/)
```

## Important Files

- `src/main.tsx`: React entry point, mounts `<App />` and imports global styles.
- `src/App.tsx`: Main application UI/state logic (deck browsing, study actions, import flows, keyboard shortcuts, persistence).
- `src/data/deckBuilder.ts`: Core deck/card types and helpers (slug/id generation, import parsing, raw deck conversion).
- `src/data/decks.ts`: Library sections plus default selected deck.
- `src/data/positiveAdjectives.ts`, `src/data/emotions1.ts` and `src/data/emotions2.ts`: starter deck datasets.
- `src/lib/merge.ts`: the two-device merge — tombstones, last-writer-wins, preferences.
- `src/lib/tombstones.ts`: deletion records, their expiry, and the resurrection rule.
- `src/lib/srs.ts`: the spaced-repetition scheduler and review queue.
- `src/lib/syncCoordinator.ts`: per-key revisions, serialized saves and stale-response guards for cloud sync (used by `src/hooks/useCloudSync.ts`).
- `server-rate-limit.mjs`: the API's in-memory per-client rate limiter.
- `server-library-history.mjs`: which earlier library versions the server keeps; `src/lib/restore.ts` turns one back into the current library on every device.
- `.github/workflows/ci.yml`: tests, typecheck, lint and build on every pull request.
- `src/lib/backup.ts`: backup file naming, serialisation and reading.
- `src/lib/search.ts`: home search across deck names and card content.
- `src/styles.css`: complete visual design system for the SPA.
- `package.json`: npm scripts and dependency definitions.

## Developer Notes (for future Codex / Claude / OpenClaw agents)

- Treat this as a stateful synced app: the browser keeps a local cache, and cloud state is stored through `/api/libraries/:syncKey`.
- Avoid changing storage key names unless you also provide migration logic.
- When adding import formats, update `splitLine()` in `src/data/deckBuilder.ts` and test invalid-line handling.
- Deck/card IDs are slug-based and deduplicated; preserve `createUniqueId()` semantics to avoid collisions.
- Keep the client snapshot format in `src/data/librarySnapshot.ts` aligned with server validation in `server.mjs`.
- Anything that edits the library must stamp `updatedAt` (see the `touch*` helpers in `src/lib/deckUtils.ts`) and anything that deletes must record a tombstone, or the change will not survive a merge.
- Progress is merged field by field, so a new kind of progress needs its own per-card or per-field stamp. Do not reach for a single whole-object timestamp: that is what made one device's navigation delete another's work.
- Only stamp `positionUpdatedAt` (`updateSelectedDeckProgress(..., { position: true })`) when the user really moved through the deck. Stamping incidental updates makes an idle device look newer than a busy one.
- Session-only state (shuffle order, an active review session) is deliberately not persisted or synced. Keep it that way.
- Keep README and UI copy aligned with actual supported import formats and shortcuts.
- Never read a sync key (or any secret) from `import.meta.env`: Vite writes `VITE_*` values into the public bundle. `src/__tests__/syncKey.test.ts` fails if a `VITE_*SYNC_KEY` reference comes back.
- The PostgreSQL concurrency test (`src/__tests__/postgresConcurrency.test.ts`) is skipped unless `TEST_DATABASE_URL` points at a disposable database.

## Known Limitations / TODO Signals

- No user accounts are implemented; anyone with the same sync key can access or edit that cloud library.
- Library history is bounded (50 copies, at most one per 10 minutes by default), so a bad write noticed only after a long stretch of further editing may have aged out.
- `/api/libraries/:id` is unauthenticated. It is rate-limited per client address, which slows guessing of short keys predating the generated-key rule but does not stop a distributed attempt.
- Share links can only be stopped from the device that created them (or by an admin), and they don't expire unless `SHARED_DECK_TTL_DAYS` or `expiresInDays` is set.
- Large starter content is embedded directly in TypeScript source files.
- Known/Remaining and the review schedule are separate systems; a card can be marked known without ever being graded, and vice versa.
- The home page counts cards due later today, but the study queue only offers what is ready now, so the two numbers can differ within a day.
- There is no per-day cap on how many new cards a review session introduces.
- Restoring a backup file merges rather than replaces, so it cannot undo an unwanted addition. Restoring an **earlier cloud version** (Sync panel) does replace, but needs a connected sync key.
- No CSV import/export, no duplicate-term detection on import, and no offline/PWA support.
