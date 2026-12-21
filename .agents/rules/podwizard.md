---
trigger: always_on
---

# Pod Wizard — Project Rules & Architecture

Pod Wizard (`org.caster.app`, folder `Caster`, repo `jjroth001/PodWizard`) is a free, private, offline-first Android podcast player for phone and Android Auto (Expo SDK 57, React Native 0.86, Expo Router, SQLite, React Compiler enabled, GPL-3.0-or-later). See `SPEC.md`, `README.md`, `BUILDING.md`, `docs/SECURITY.md`, and `docs/TESTING.md` for full product, security, testing, and build documentation.

## Product Principles
- **Clean-room & private:** Match Pocket Casts' feature set (plus on-device ad skipping) with original code, text, and assets. No accounts, analytics, ads, servers, or Google Play services (Chromecast and Wear OS stay out of scope). Keep "Pocket" and "Casts" out of the app name; reference Pocket Casts only in README comparisons.
- **Calm, polished UI:** Smooth animations using shared `Motion` presets (`src/theme/motion.ts`) with no popping or jumping. Use Phosphor vector icons (`src/components/icons/`), never emoji. Maintain at least 4.5:1 text contrast.
- **Security & untrusted input (`docs/SECURITY.md`):** Treat RSS feeds, transcripts, chapters, OPML files, and backup files as untrusted data (no HTML rendering/WebViews, allow-list restored setting names and types, allow only `http`/`https` external links and audio/video download extensions). Keep `allowBackup: false`, keep private-feed credentials encrypted (`expo-secure-store` / keystore `SecretBox`) and restricted to the feed's own host/subdomain, and keep Media3 browsing restricted to trusted callers.
- **Public repo safety:** Never commit real personal data, local machine paths, private keys, or keystore passwords.

## Approved UI & Product Decisions (Do Not Re-Propose)
- **Three themes (`src/theme/themes.ts`):** **Paper** (light `#F6F1EA` background, `#B04730` terracotta accent, serif titles, flat tab bar), **Dusk** (dark `#1D2547`→`#1A3350`→`#123F48` gradient, `#F2B880` apricot accent, serif titles, floating pill tab bar), and **Midnight** (OLED `#000000`, `#8FD3B0` mint accent, flat tab bar), plus optional cover-art tinting.
- **Icons:** Draw bare marks for plus, cross, tick, and dots without a faint background square behind them.
- **Covers appear immediately:** Keep small artwork copies for followed shows, Up Next, and the active episode in app-private files (`keepArtwork`) and use saved cover colors for loading tiles so opening the app does not fade through grey or letter tiles.
- **Up Next & playlists:** Up Next is a single list (half-played episodes stay in it; no separate "In progress" or "New episodes" sections). Rows use a left six-dot drag handle for reordering and press-and-hold for actions (no `×` button in the row).
- **Full player:** Never scrolls — cover art takes the remaining vertical space so controls fit on short screens, Up Next + count live in the top bar, controls use one-word labels, and the progress bar keeps a 44 px touch target.
- **Podcasts header:** Keep the simplified header with `+` and one `View` button (layout, sort, folders).

## Codebase Map
- `src/app/` — Expo Router screens: `(tabs)/` (`index` Podcasts, `up-next`, `playlists`, `discover`, `settings`), `player`, `video`, `podcast/[id]`, `podcast-settings/[id]`, `episode/[id]`, `folder/[id]`, `folder-edit`, `playlist/[id]`, `playlist-edit`, `chapters`, `bookmarks`, `transcript`, `transcripts`, `downloads`, `auto-download`, `auto-download-choose`, `clip`, `stats`, and `settings/*`.
- `src/components/` — Reusable UI (`tab-bar`, `episode-row`, `show-row`, `library-tiles`, `artwork`, `scrubber`, `speed-slider`, `skip-button`, `skip-toast`, `controls`, `reorder`, `sheet`, `ads-sheet`, `sign-in-sheet`, `speech-models`, `icons/`).
- `src/db/` — SQLite `caster.db` migrations (`migrations.ts`), reactive query hook (`use-db-query.ts`), library/folders/playlists/bookmarks/archive/auto-queue/settings queries, and JSON backup/restore (`backup.ts`).
- `src/player/` — Player state controller (`controller.ts`), native/Expo Go playback bridge (`engine.ts`), chapters, and listening stats.
- `src/feeds/` — RSS/Atom + Podcasting 2.0 streaming/stepped feed parsing, sync, Apple/Podcast Index discovery, and OPML.
- `src/downloads/` — Background download orchestration, auto-download, storage cleanup, and app catch-up (`app-sync.ts`).
- `src/ads/` — On-device ad detection rules, repeated-audio matching, and user-marked segments.
- `src/transcripts/` — Publisher transcript parsing, on-device Whisper (`whisper.rn`) generation, headless charging worker (`background-task.ts`), transcript ad scoring, and export.
- `src/auto/` — Android Auto browse-tree snapshot builder.
- `src/theme/` — Themes (`themes.ts`), artwork tinting, and `Motion` presets.
- `src/lib/` — HTTP client, formatting, sharing, auto-backup, battery exemption helpers, and data transfer.
- `modules/player-core/` — Autolinked Kotlin Expo module (`org.caster.playercore`) built on AndroidX Media3 (`PlaybackService`, `PlayerCore`, `TrimSilenceChain`, `AutoLibrary`, `ArtworkProvider`, `Downloads`, `Background` refresh inbox, `FeedStart`, `Fingerprint`/`Fingerprints`, `Clips`, `ShakeToExtend`, `HeadsetButtons`, `TranscribeWorker`, `SecretBox`).
- `plugins/` — Expo config plugins (`with-release-signing.js`, `with-picture-in-picture.js`).

## Engineering Guardrails
- **Expo Go compatibility:** Keep `PlayerCore` loaded via `requireOptionalNativeModule` with the `expo-audio` fallback in `src/player/engine.ts`, and keep `index.js` headless task registration (`CasterTranscribe`) gated on `PlayerCore` being present so Expo Go keeps working.
- **SQLite & migrations:** Keep `PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;` enabled. Never use `withExclusiveTransactionAsync` for UI-observable writes, never edit a shipped migration in `src/db/migrations.ts`, and add an upgrade-path test in `src/db/migrations.test.ts` whenever a migration alters schema or existing rows. Background refresh writes to a native inbox (`readInbox`/`clearInbox`) so only the app writes SQLite.
- **Performance on large feeds & lists:** Keep feed parsing stepped (`parseFeedInSteps`) and fast-start (`FeedStart.kt`), keep episode list queries free of show-notes columns, and avoid writing per-percent download progress to SQLite.
- **Continuous Native Generation:** Never hand-edit `android/` or commit it. Configure native behavior in `app.json` and `plugins/`.
- **Verification before finishing:** Run `npx tsc --noEmit`, `npx expo lint`, and `npm test` (plus `./gradlew.bat :player-core:testDebugUnitTest --no-daemon` from `android/` when changing plain-Kotlin fingerprint code).
