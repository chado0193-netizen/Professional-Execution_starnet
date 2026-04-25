# StarNet — Workspace

## Overview

pnpm workspace monorepo. The active artifact is **StarNet** — a decentralized internet platform with an Arabic (RTL) UI built with React + Vite + TypeScript.

## Stack

- **Monorepo**: pnpm workspaces
- **Node.js**: 24
- **TypeScript**: 5.9
- **Frontend**: React 19.1 + Vite 7
- **UI**: Tailwind, Radix UI primitives, custom `components/ui/*`
- **State / data**: in-browser engines under `src/lib/starnet/*`
- **No backend yet**: everything runs client-side via the substrate engines

## Artifacts

- `artifacts/starnet` (web, slug `starnet`, base `/`) — main app

## Key Commands

- `pnpm --filter @workspace/starnet run dev` — start the StarNet dev server (also wired as the workflow `artifacts/starnet: web`)
- `pnpm --filter @workspace/starnet run typecheck` — TypeScript check (must stay clean)
- `pnpm --filter @workspace/starnet run test` — run the Vitest suite once
- `pnpm --filter @workspace/starnet run test:watch` — Vitest in watch mode
- `pnpm --filter @workspace/starnet run build` — production build (drops `console.*` and `debugger` via esbuild)

## Test setup

- Vitest 3 with the `jsdom` environment.
- `vitest.config.ts` mirrors the main Vite `@/*` and `@assets/*` aliases.
- `src/test/setup.ts` is the global setup. It:
  - Polyfills `globalThis.crypto` from Node's `webcrypto` so engines that call into Web Crypto work.
  - Silences the `Logger` (no console flooding during tests).
  - Replaces `distributedStorage.{getItem,setItem,removeItem}` with an in-memory map per test so no IndexedDB state leaks between cases.
  - Clears `window.localStorage` and the `flowEconomy` ledger / transaction log in `beforeEach`.
- For tests to instantiate fresh isolated engines, the `FlowEconomy` and `AppEngine` classes are exported alongside their singletons (`flowEconomy`, `appEngine`).

## Internal architecture (StarNet)

`src/lib/starnet/` is split into engines used by the React UI:

- `core/` — `Logger`, custom error types, shared types
- `substrate/` — entity store, capability engine, lifecycle engine, invariant verifier
- `messaging/` — chats, contacts, encryption helper, search
- `protocol/` — peer discovery, signaling, STUN/TURN, eclipse protection, SGN
- `storage/` — distributed storage + DAG
- `apps/` — sandboxed in-app apps + app engine
- `flow/` — Flow Economy (rewards / value transfer)
- `vpn/` — Flow VPN
- `creator/`, `search/`, `identity/`, `network/`, `feed/`, `ui/` — supporting subsystems

All runtime logging goes through `logger` from `lib/starnet/core` (`logger.log(level, module, message, data?, error?)`). Avoid raw `console.*` in `lib/starnet`. Production builds drop console statements via Vite/esbuild.

## Restoration / polish notes (current pass)

The original codebase was missing from the workspace and was restored from the user's `Professional-Work-main` zip. Following an 8-week professional-polish plan (see `attached_assets/files_(1)_1777105992477.com`).

Done so far:

- Restored 155 TS/TSX files (~31k lines) into `artifacts/starnet`
- Removed unused workspace packages and dropped the dead `@workspace/api-client-react` dependency from StarNet
- Installed deps cleanly; workflow runs on the assigned `PORT`
- `vite.config.ts` drops `console`/`debugger` in production builds
- Replaced 162 raw `console.*` calls in `lib/starnet/**` with structured `logger.log(...)` calls (script-driven, then hand-fixed edge cases)
- Improved `Logger`: accepts `unknown` for the `error` arg, auto-disables console output when `NODE_ENV === "production"`, exposes `setConsoleEnabled(...)`
- TypeScript: clean (`pnpm --filter @workspace/starnet run typecheck` passes)
- App verified visually: Arabic landing page (StarNet, three feature cards, identity-creation CTA) renders correctly
- **Consolidated the App Engine.** There were two parallel `AppEngine` classes both exporting `appEngine` and `AppManifest` from different paths (`apps/index.ts` used by the UI, `apps/app-engine.ts` re-exported by the public barrel). Folded the unique capabilities of `app-engine.ts` (DAG-based install, `distributedStorage` persistence, `suspendApp`/`reactivateApp`, `updatePermissions`) into the canonical `apps/index.ts` `AppEngine`, deleted `app-engine.ts`, and re-pointed the barrel. Also fixed a charging bug: `installApp` previously called `flowEconomy.consume(id, "premium_features")` which always charged the default 30 Flow regardless of the declared 5 Flow install cost; now uses the explicit-amount overload `consume(id, INSTALL_COST, "premium_features")`. Persistence is now write-through to both `localStorage` (sync, fast boot) and `distributedStorage` (replicated).
- **Verified `FlowEconomy.transfer()` is fully implemented** in `core/index.ts` (ledger debit/credit, transaction hash chained from previous block, validation against self-transfer / insufficient balance / bad params). Earlier session notes had it down as incomplete — that was wrong.
- **Vitest harness in place + 82 tests green.** Four suites:
  - `src/lib/starnet/core/flow-economy.test.ts` (15 tests): grant credits + totalEarned, rejects unknown reasons / empty id; consume both signatures (service-name and explicit-amount — locks in the install-cost regression); insufficient-balance rejection leaves ledger untouched; transfer atomicity, self-transfer rejection, parameter validation, sender+receiver tx visibility; getTransactions windowing.
  - `src/lib/starnet/core/crypto-engine.test.ts` (19 tests): `generateIdentityId` returns a 64-char lowercase SHA-256 hex string and is unique across 25 calls; `hash` is deterministic, avalanches on a single-character flip, returns 64 hex chars, matches the published SHA-256 of `""` and `"abc"`; `generateSigningKeyPair` returns ECDSA keys + raw exports; `sign` produces a signature that the standard `subtle.verify` accepts, rejects when the message is tampered, and rejects when verifying with a different keypair; ECDH key passed to `sign` raises a `CryptoError`; `generateEncryptionKeyPair` returns ECDH keys; `sealPrivateKey` returns 28-byte salt+iv (16+12) and produces fresh randomness per call; encoders: `arrayBufferToHex` returns lowercase hex, `arrayBufferToBase64` round-trips through `atob`, empty buffer → empty string; `CryptoEngine` class is independently constructible.
  - `src/lib/starnet/apps/app-engine.test.ts` (18 tests): install rejects unknown ids and missing required permissions; charges exactly `INSTALL_COST` Flow (regression lock); rejects under-funded installs; correctly splits granted/denied permissions; rejects double-install; persists to localStorage; suspend blocks `launchApp`; reactivate restores it; reactivating an unsuspended app is a no-op; `launchApp` is idempotent; `stopApp` reverts status; `updatePermissions` returns `null` for uninstalled and persists for installed; `uninstallApp` clears scoped storage but leaves unrelated keys; uninstall stops a running instance; `appRegistry` ships ≥6 default Arabic apps and search-by-tag works (`تشفير`).
  - `src/lib/starnet/messaging/messaging-engine.test.ts` (30 tests): `createDemoData` shape + Arabic group "فريق StarNet"; `MessageCrypto` produces base64 ciphertext+IV and unique ids; init seeds 5 contacts and chats with `lastMessage` populated; double-init does not re-seed; `getChats` ordering (pinned first, then descending `updatedAt`); contact search (case-insensitive Arabic + English); `addContact` emits `contactAdded`; `createChat` reuses existing 1:1 / creates for unseen contact; pin/mute/archive/delete chat mutations; `sendMessage` rejects unknown chat, appends + sets `lastMessage` + emits `messageSent`, status transitions `sending → sent → delivered` (via fake timers); `markAsRead` zeroes unread + flips incoming to read; `deleteMessage` removes + updates `lastMessage`; `addReaction` adds new and replaces existing per-user; `searchMessages` Arabic substring + newest-first ordering; typing indicators filter self out; event bus `on`/`off`; `getTotalUnreadCount` excludes muted/archived; `getChatPartner` returns other participant for private and `undefined` for groups; `formatTimestamp` Arabic shapes.

- **Split `messaging/index.ts` (898 lines) into 4 focused modules** behind a back-compat barrel:
  - `messaging/types.ts` (83 lines) — pure interfaces
  - `messaging/crypto.ts` (55 lines) — `MessageCrypto` class + `messageCrypto` singleton
  - `messaging/demo-data.ts` (355 lines) — Arabic seed data factory `createDemoData(userId)`
  - `messaging/engine.ts` (520 lines) — `MessagingEngine` class + `messagingEngine` singleton, named constants for TTL / history limit / send/delivery delays / typing timeout, typed `MessagingEventListener` (no more `Function`), narrowed storage parsing (no more `as any`)
  - `messaging/index.ts` (27 lines) — re-exports the public surface so existing imports `from "@/lib/starnet/messaging"` keep working

- **Split `core/index.ts` (883 lines) into 8 focused modules** behind a back-compat barrel — every export the previous monolith exposed (used by 41+ files) is preserved verbatim through the new `core/index.ts`:
  - `core/types.ts` (101) — `KeyPair`, `SealedData`, `SignedMessage`, `LiquidIdentityData`, `SubIdentity`, `IdentityProof`, `FlowTransaction`, `FlowBalance`, `GrantReason`, `ServiceType`
  - `core/errors.ts` (46) — `StarNetError` + 4 subclasses
  - `core/logger.ts` (89) — `Logger` class + `logger` singleton + `LogLevel` / `LogEntry`
  - `core/storage.ts` (180) — light `DistributedStorage` (in-memory + localStorage with named `KEY_PREFIX = "starnet_"`) — distinct from the richer IndexedDB sibling at `storage/distributed-storage.ts`
  - `core/crypto-engine.ts` (192) — `CryptoEngine` class + `cryptoEngine` singleton, named constants for PBKDF2 iterations / AES key bits / IV bytes / salt bytes / id-random bytes
  - `core/liquid-identity.ts` (196) — `LiquidIdentity` class + `liquidIdentity` singleton, named constants `STORAGE_KEY` / `INITIAL_FLOW_BALANCE` / `INITIAL_REPUTATION`, type-narrowed `isPersistedIdentity` guard (no more `as any`), explicit `PersistedIdentity` interface
  - `core/flow-economy.ts` (228) — `FlowEconomy` class + `flowEconomy` singleton, named constants `GENESIS_HASH` / `DEFAULT_TX_LIMIT`
  - `core/init.ts` (24) — `initializeStarNet(identityId)`
  - `core/index.ts` (52) — pure re-export barrel

Known follow-ups from the plan (not yet started):

- Split remaining files >500 lines: `search/index.ts` 849, `components/ui/sidebar.tsx` 771, `apps/index.ts` 751, `search/smart-search.ts` 622, `protocol/sgn-protocol.ts` 605, `vpn/flow-vpn.ts` 601, `components/starnet/browser-chrome.tsx` 584, `protocol/peer-discovery.ts` 540, `storage/distributed-storage.ts` 522, `protocol/message-replication.ts` 521, `messaging/engine.ts` 520 (slightly over)
- Reduce `any` usage (~80 occurrences)
- Add missing `key={...}` props in lists
- JSDoc + per-engine README files
- More Vitest coverage: substrate (capability-engine, lifecycle-engine, invariant-verifier), distributed-storage (TTL/replication), value-engine, smart-search
- Performance: route-level lazy loading + code splitting
- Integration tests across engines
