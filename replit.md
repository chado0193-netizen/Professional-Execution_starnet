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

- **Added `core/liquid-identity.test.ts` (16 tests)**: `generate()` populates a record with the right `flowBalance=100` / `reputation=50` and creates fresh ids per call; `getData()` returns the active record; `save()` rejects without `generate()` and persists a sealed payload via the light storage; `exists()` is false when nothing is stored, true after a real save, and false on every form of corrupt blob (missing `value`, missing `data`, malformed JSON, raw legacy string); `load()` evicts a corrupt blob automatically; the static helpers — `formatId()` returns `"01234567...89abcdef"` (8 + ellipsis + 8 = 19 chars), `calculateLevel()` floors `reputation/10 + 1`, `getReputationTitle()` covers all five Arabic tier bands. Also documents and works around the test-isolation bug where the light `DistributedStorage` keeps an in-memory Map that survives `localStorage.clear()` — the suite calls `await distributedStorage.clear()` explicitly.

- **Split `apps/index.ts` (752 lines) into 6 focused modules** behind a back-compat barrel — every export (`AppEngine`, `appEngine`, `AppRegistry`, `appRegistry`, `SandboxEnvironment`, `sandbox`, `INSTALL_COST`, `STORAGE_KEY`, all manifest/permission/install types) is preserved through the new `apps/index.ts`. `apps/registry.ts` is the only consumer outside tests:
  - `apps/types.ts` — pure interfaces (`AppManifest`, `InstalledApp`, `AppInstance`, `AppPermission`, `AppStatus`, etc.)
  - `apps/default-apps.ts` — Arabic seed apps factory (storage / messaging / pay / browser / governance / vault)
  - `apps/sandbox.ts` — `SandboxEnvironment` class + `sandbox` singleton, with explicit security note that `new Function(...)` is **not** real isolation and a real production sandbox needs an iframe / Worker boundary
  - `apps/registry.ts` — `AppRegistry` class + `appRegistry` singleton, value-engine-gated submission flow
  - `apps/engine.ts` — `AppEngine` class + `appEngine` singleton, named constants `STORAGE_KEY = "starnet_installed_apps"` and `INSTALL_COST = 5`, plus `FLOW_COST_PER_PERMISSION_GROUP = 0.5` for the runtime-charge formula
  - `apps/index.ts` — pure re-export barrel

- **Split `search/index.ts` (849 lines) into 6 focused modules** behind a back-compat barrel. The two consumers (`components/starnet/search-panel.tsx` for `smartSearch` / `Intent` / `SearchResult` / `SearchResponse`, and `apps/registry.ts` for `valueEngine`) keep working unchanged. Note: a more recent parallel implementation lives at `search/smart-search.ts` (622 lines) with its own `SearchQuery` / `SearchResult` shape — the public `lib/starnet/index.ts` barrel re-exports the modern one, while this barrel preserves the legacy surface:
  - `search/types.ts` — `IntentType`, `Intent`, `ExtractedEntities`, `SearchResult`, `SearchOptions`, `SearchResponse`, SVP types (`ContentViolation`, `ContentAnalysisResult`, `ViolationSeverity`), Web2 types (`SiteAnalysis`, `Web2VisitResult`)
  - `search/intent-analyzer.ts` — `IntentAnalyzer` class + `intentAnalyzer` singleton, named constants `CONFIDENCE_BOOST = 0.3` / `MIN_KEYWORD_LENGTH = 3` and a frozen Arabic+English `STOP_WORDS` set
  - `search/value-engine.ts` — legacy `ValueEngine` + `valueEngine` singleton (SVP), named constants `INITIAL_SCORE = 100` / `MAX_CONTENT_LENGTH = 10_000` / `QUICK_SCORE_DEDUCTION = 25`
  - `search/web2-bridge.ts` — legacy `Web2Bridge` + `web2Bridge` singleton, named constant `SAFE_THRESHOLD = 5`
  - `search/local-apps.ts` — `buildLocalApps()` factory returning fresh-timestamped seed data so each `SmartSearch` instance gets its own copy
  - `search/engine.ts` — legacy `SmartSearch` class + `smartSearch` + `search` facade, named constants `RELEVANCE_THRESHOLD` / `DEFAULT_MAX_RESULTS` / `RANK_WEIGHTS` / latencies / `MAX_FLOW_NORMALIZER`
  - `search/index.ts` — pure re-export barrel

- **Added `search/value-engine.test.ts` (21 tests)**: clean content returns `isValid=true` with score 100 and no violations; bilingual hate-speech / explicit / phishing / spam pattern matches all hit the right severity and deduction (-40 / -35 / -45 / -20); the only-once-per-category rule (so two `كراهية` triggers still produce only one hate-speech violation); cross-category stacking; spam alone keeps `isValid=true`; the 10 000-char excessive-length boundary (10 000 = no warning, 10 001 = warning); recommendations text for spam and any critical hit; score clamped to 0 (never negative); `filterResults()` drops invalid items, attaches violation messages as warnings on borderline-valid items, preserves order; `getContentScore()` = 100 for clean, deducts 25 per hate/explicit hit, clamps to 0, ignores spam/phishing patterns; `ValueEngine` class is independently constructible.

- **Added `search/intent-analyzer.test.ts` (18 tests)**: bilingual intent classification (informational `كيف`/`what`, navigational `app`, transactional `send`, generic fallback); query normalisation (trim + lowercase); confidence is always in `[0, 1]`, the `+0.3` boost is clamped at 1, generic queries get the `+0.3` floor; categorisation (`finance` for trading/`بنك`, `general` when nothing matches, accepts either of the two valid mappings for ambiguous `تشفير`); entity extraction picks up multiple categories from one query and returns empty buckets when no keyword matches; keyword extraction strips both English and Arabic stop words and tokens of length ≤ 2; `IntentAnalyzer` class is independently constructible.

- **Split `search/smart-search.ts` (622 lines) — the modern parallel engine — into 4 focused modules.** The import path `from "@/lib/starnet/search/smart-search"` is preserved (the modern public barrel `lib/starnet/index.ts` imports directly from this file); the engine file now re-exports its types for back-compat:
  - `search/smart-search-types.ts` — modern `SearchIntent`, `SearchQuery`, `ExtractedEntity`, `SearchResult`, `SearchOptions`, `SearchResponse` (intentionally distinct from the legacy `search/types.ts`)
  - `search/smart-search-patterns.ts` — `INTENT_PATTERNS` / `CATEGORY_PATTERNS` / `STOP_WORDS` (frozen `Set`) / `MIN_KEYWORD_LENGTH`
  - `search/smart-search-builtin.ts` — `getBuiltInApps()` factory + `BuiltInApp` type
  - `search/smart-search.ts` — `SmartSearchEngine` + `smartSearch` singleton, named constants `DEFAULT_SEARCH_OPTIONS` / `CACHE_TTL_MS = 5min` / `HISTORY_LIMIT = 50` / `RELEVANCE_THRESHOLD = 0.1` / `RANK_WEIGHTS` / `RECENCY_WINDOW_MS = 30days` / `MIN_VALUE_SCORE_FOR_DEMOTED_RESULT = 50`, plus `TODO(production)` markers on the `searchNetwork` / `searchWeb2Gateway` mocks

- **Split `protocol/sgn-protocol.ts` (606 lines) — the WebRTC P2P engine — into 3 modules.** The import path `from "@/lib/starnet/protocol/sgn-protocol"` and all four named types (`PeerId`, `PeerConnection`, `SGNMessage`, `NetworkStats`) are preserved; 7 internal consumers (storage, signaling, peer-discovery, replication, sites, network-status / network-visualizer components) keep working unchanged:
  - `protocol/sgn-protocol-types.ts` — types + `ICE_SERVERS` (5 Google STUN), `MAX_CONNECTIONS = 50`, `HEARTBEAT_INTERVAL_MS = 30s`, `CONNECTION_TIMEOUT_MS = 10s`, `ICE_CANDIDATE_POOL_SIZE = 10`, `DATA_CHANNEL_MAX_RETRANSMITS = 3`, `NONCE_BYTES = 12`, plus a `createDefaultNetworkStats()` factory
  - `protocol/sgn-message-crypto.ts` — pure stateless crypto: `bytesToHex`, `generateNonceHex`, `deriveSharedKey`, `encryptPayload` (AES-256-GCM, IV ‖ ciphertext, base64), `decryptPayload`, `signString` (ECDSA-P256). The file's leading docblock includes a SECURITY NOTE that `deriveSharedKey` is **not** a real ECDH agreement (it SHA-256-hashes the concatenated peer ids — both sides can compute the same key from public data). Also fixed the `as any` cast on `distributedSignaling.initialize` to a typed `as unknown as CryptoKeyPair` with a comment explaining it.
  - `protocol/sgn-protocol.ts` — `SGNProtocolEngine` + `sgnProtocolEngine` singleton, with named latency-bucket constants `LATENCY_GOOD_MS = 100` / `LATENCY_OK_MS = 300` / `HEALTH_BUCKETS`. Methods are now grouped under banner comments (Lifecycle / Connections / Messaging / Crypto / Heartbeat+Stats / Shutdown+Inspectors).

- **Added `protocol/sgn-message-crypto.test.ts` (15 tests):** `bytesToHex` (zero padding, empty input); `generateNonceHex` always returns 12 bytes / 24 lowercase-hex chars and a fresh value per call; `deriveSharedKey` returns an `AES-GCM` secret `CryptoKey`, the same pair (in the same order) decrypts each other's ciphertext, and a swapped pair fails to decrypt — locking the documented placeholder asymmetry into the test suite so any future ECDH fix is a deliberate change; `encryptPayload`/`decryptPayload` round-trip arbitrary JSON, output is base64, fresh ciphertexts per call, plain-JSON fallback when key is `null`, decryption with the wrong key throws; `signString` produces 128-char hex (raw P-256 sig), the signature actually verifies via `subtle.verify`, and different messages yield different signatures.

- **Split `vpn/flow-vpn.ts` (602 lines) — the SGN onion-routed circuit — into 4 modules.** The import path `from "@/lib/starnet/vpn/flow-vpn"` and all six named exports (`flowVpn`, `vpnGuard`, `formatBytes`, `formatDuration`, plus types `CircuitStats` / `CircuitHop` / `ExitNode` / `RelayResult` / `VpnConfig` / `CircuitState`) are preserved — 4 consumers (`vpn-panel`, `circuit-visualizer`, `browser-chrome`, `header`) keep working unchanged:
  - `vpn/flow-vpn-types.ts` — type contracts + `DEFAULT_VPN_CONFIG` + `CircuitStatsListener`
  - `vpn/flow-vpn-seeds.ts` — `SEED_EXIT_NODES` (12 cities), `SEED_GUARD_NODES` (4), `SEED_MIDDLE_NODES` (4) with a `SeedRelay` shared shape; explicit comment that this is a presentational placeholder, not a real directory authority
  - `vpn/flow-vpn-crypto.ts` — pure stateless onion-layer crypto with named constants `RSA_MODULUS_BITS = 2048` / `AES_KEY_BITS = 256` / `AES_GCM_IV_BYTES = 12` / `FINGERPRINT_BYTES = 8`. Wire format docblock: `[ uint16 BE wrappedKey length ][ wrappedKey bytes ][ AES-GCM ciphertext ]`. Exports `hex`, `toAB`, `concat`, `fingerprintFromKey`, `generateHopKeys`, `aesEncrypt`/`aesDecrypt`, `rsaWrapAesKey`/`rsaUnwrapAesKey`, `packLayer`/`unpackLayer`. **Bug fix surfaced by the new tests:** the old `fingerprintFromKey` took the first 8 bytes of the SPKI export, which is the constant DER/ASN.1 SubjectPublicKeyInfo header (identical for every RSA-2048 key) — now it computes `SHA-256(spki)` and slices the first 8 bytes, which is what Tor actually does. `fingerprintFromKey` became `async`; `generateHopKeys` already was, so all callers continued to work.
  - `vpn/flow-vpn.ts` — `FlowVpnEngine` + `flowVpn` singleton + `vpnGuard` + `formatBytes` (with named `KB`/`MB`/`GB` constants) + `formatDuration`. Methods grouped under banner comments (Lifecycle / Configuration / Onion Relay / Stats+Observation / Internals).

- **Added `vpn/flow-vpn-crypto.test.ts` (16 tests):** `hex` lowercase-with-padding; `toAB` copies into a fresh standalone `ArrayBuffer` (mutating source doesn't affect copy); `concat` preserves order, handles zero arrays; `fingerprintFromKey` is a 16-char uppercase-hex SHA-256 prefix (deterministic for same input, different for different inputs); AES-GCM round-trip recovers the original payload, fresh IV produces different ciphertexts each call, wrong key throws; RSA-OAEP wrap/unwrap of the AES key recovers an equivalent decryptor, wrong private key throws; `packLayer`/`unpackLayer` round-trip preserves both fields, prepends a 2-byte big-endian length header, handles empty ciphertext; `generateHopKeys` returns a usable `RSA-OAEP` keypair + `AES-GCM` key + 16-char hex fingerprint, fresh per call.

- **Trimmed `messaging/engine.ts` from 521 → 497 lines** by extracting two small modules (no public API change — `messagingEngine.formatTimestamp` still works exactly the same):
  - `messaging/engine-constants.ts` — `STORAGE_KEYS`, `MESSAGES_TTL_MS = 30 days`, `PER_CHAT_HISTORY_LIMIT = 100`, `SEND_ACK_DELAY_MS = 300`, `DELIVERY_DELAY_MS = 500`, `TYPING_TIMEOUT_MS = 5s`
  - `messaging/engine-formatting.ts` — pure `formatMessageTimestamp(timestamp, now = Date.now())` with injectable `now` for deterministic tests; named `MINUTE_MS`/`HOUR_MS`/`DAY_MS`/`WEEK_MS`/`ARABIC_WEEKDAYS` constants

- **Added `messaging/engine-formatting.test.ts` (8 tests)**: pinned reference instant `2025-06-04T14:00:00Z` (a Wednesday) so weekday assertions are stable; `< 1 minute → "الآن"` (including the `MINUTE - 1` boundary); `1 minute exactly → "1 د"`; `5 / 59 minutes → "N د"`; `< 1 day → HH:MM` Arabic locale (regex tolerates Arabic-Indic digits `٠-٩` since `ar-SA` Intl uses them by default in this Node/ICU build); weekday fallback hits `الأحد`/`الثلاثاء`/`الخميس` for 3 / 1 / 6 days back; `≥ 1 week → date string` (not weekday, not minute bucket); `Date.now()` default works without an explicit `now`; `WEEK` boundary falls into the date branch.

- **Split `storage/distributed-storage.ts` (523 → 397 lines core engine + 100 IDB adapter + 113 types) into 3 modules.** All public exports — `distributedStorage` singleton, `storage` localStorage shim, and the type set (`StoredItem`, `ReplicationRequest`, `ReplicationStatus`, `StorageStats`, `SetItemOptions`) — are preserved. The 9 internal consumers (messaging, identity, sites, search, app-engine, network-status, replication) keep working unchanged:
  - `storage/distributed-storage-types.ts` — types + `TARGET_REPLICAS = 3`, `REPLICATION_INTERVAL_MS = 60s`, `TTL_CHECK_INTERVAL_MS = 30s`, `IDB_DB_NAME` / `IDB_DB_VERSION` / `IDB_STORE_NAME`. **New:** a discriminated-union `StorageMessage` (`storage-replicate` / `storage-fetch` / `storage-fetch-response` / `storage-delete`) and a runtime `isStorageMessage()` type guard.
  - `storage/distributed-storage-idb.ts` — promisified `IndexedDBAdapter` (open / get / put / delete / getAll / clear) using the shared constants
  - `storage/distributed-storage.ts` — engine + singleton + `storage` compat shim, methods grouped under banner comments (Lifecycle / Public CRUD / Replication / Background tasks / Inspectors). **Bug fix:** the old `setupReplicationHandlers` had `payload as any` and a chain of `if/else` branches; now it validates with `isStorageMessage()` (silently ignores unknown payloads, never coerces them) and switches on the narrowed discriminator. Also added a `TODO(production)` marker on `fetchFromPeers` flagging the missing request/response correlation.

- **Added `storage/distributed-storage.test.ts` (10 tests)**: `isStorageMessage` accepts each of the four valid shapes, rejects unknown `type` values (case-sensitive), rejects `null` / `undefined` / primitives / arrays / objects-without-`type`, and properly narrows the union for the TS compiler; `storage` shim round-trips `setItem`/`getItem` strings, returns `null` for missing keys, supports `removeItem`, accepts the optional TTL parameter without throwing, and `removeItem` on a missing key resolves cleanly.

- **Split `protocol/peer-discovery.ts` (540 → 460 lines core engine + 79 Kademlia helpers + 93 RoutingTable + 100 types) into 4 modules.** All public exports — `peerDiscovery` singleton, types `DiscoveredPeer` / `DiscoveryConfig` / `PeerCapability` / `PeerDiscoveryStats` / `RoutingTableEntry` — are preserved; the 6 internal consumers (sgn-protocol, distributed-storage, signaling-bridge, etc.) keep working unchanged:
  - `protocol/peer-discovery-types.ts` — types + named tunables: `K_BUCKET_SIZE = 20`, `ALPHA = 3`, `BUCKET_COUNT = 256`, `PEER_TIMEOUT_MS = 30s`, `STALE_MULTIPLIER = 2`, `DISCOVERY_ROUND_INTERVAL_MS = 15s`, `PING_INTERVAL_MS = 10s`, `LATENCY_HISTORY_LIMIT = 10`, all `REPUTATION_*` thresholds, and a `DEFAULT_DISCOVERY_CONFIG` literal. Replaces the previous magic numbers scattered through the engine.
  - `protocol/peer-discovery-kademlia.ts` — pure helpers: `calculateDistance(id1, id2)` (XOR-fold, unsigned 32-bit), `getBucketIndex(distance)` (leading-bit-position, capped at `BUCKET_COUNT - 1`), `calculateVariance(values)` (population stddev, returns 0 for 0/1-element arrays), `mapCapabilities(caps)` (`storage` ↦ `storage`, `webrtc`/`messaging` ↦ `relay`, unknown dropped, falls back to `["relay"]` when empty)
  - `protocol/peer-discovery-routing-table.ts` — `RoutingTable` class with `upsert(localId, peerId)` / `getBucket(idx)` / `getAllEntries()`. Encapsulates the bucket array + LRU eviction (existing entries bumped to tail with reset failure count; full bucket evicts the entry with the highest failure count or the oldest contact).
  - `protocol/peer-discovery.ts` — engine + singleton, methods grouped under banner comments (Lifecycle / Discovery / Ping & reputation / Routing table / Public lookups / Subscriptions / Bootstrap). **Cleanups:** caught-error names removed where the error wasn't logged (avoids `noUnusedParameters` warnings), 256-bucket init moved into `RoutingTable`, `updateRoutingTable` shrunk from 40 lines to a single delegation. Added `TODO(production)` on `requestPeersFromConnection` (missing request/response correlation, same pattern as `distributed-storage`).

- **Added `protocol/peer-discovery-kademlia.test.ts` (17 tests)**: `calculateDistance` returns 0 for identical ids, is symmetric (XOR commutativity), >0 for different ids, folds across `Math.min(len)` only, and stays in `[0, 0xffffffff]`; `getBucketIndex(0) → 0`, exact assertions for distances 1–8, and the cap at `BUCKET_COUNT - 1` (a 32-bit max distance returns 32, not >256); `calculateVariance` returns 0 for empty / single / all-equal inputs, `[2,4]` ⇒ 1 (population stddev), and `[1,3,5]` ⇒ √(8/3); `mapCapabilities` handles each known mapping, preserves order, ignores unknowns, and falls back to `["relay"]` when the input is empty or all-unknown.

- **Added `protocol/peer-discovery-routing-table.test.ts` (5 tests)**: starts with `BUCKET_COUNT` empty buckets (out-of-range index returns `undefined`); `upsert` returns a valid bucket index in `[0, BUCKET_COUNT)`; re-upserting an existing peer bumps `lastContact` and resets `failureCount` to 0; bucket length never exceeds `K_BUCKET_SIZE` even after inserting `K_BUCKET_SIZE + 50` peers; `getAllEntries` returns every entry across buckets.

- **Split `protocol/message-replication.ts` (521 → 542 lines core engine + 144 types).** The engine grew slightly because the new module-doc, banner-comment sections, type re-exports, and a previously-missing `replication-ack` discriminator branch were all worth more than the ~20 lines they cost. Public surface preserved: `messageReplicationEngine` singleton, types `ReplicatedMessage` / `ReplicationRequest` / `ReplicationAck` / `MessageGossip` / `ReplicationStatus` / `ReplicationStats`. Internal consumers (messaging engine) keep working unchanged.
  - `protocol/message-replication-types.ts` — all types + named tunables: `TARGET_REPLICAS = 3`, `MIN_REPLICAS = 2`, `REPLICATION_TIMEOUT_MS = 5s`, `GOSSIP_INTERVAL_MS = 30s`, `TTL_CHECK_INTERVAL_MS = 10s`, `MAX_MESSAGE_AGE_MS = 30 days`, `MAX_GOSSIP_MESSAGES = 50`, `GOSSIP_FANOUT = 3`. **New:** a discriminated-union `ReplicationWireMsg` covering the six payload shapes (`message-replicate`, `replication-ack`, `message-fetch`, `message-fetch-response`, `message-delete`, `message-gossip`) and a runtime `isReplicationWireMsg()` type guard.
  - `protocol/message-replication.ts` — engine + singleton, methods grouped under banner comments (Lifecycle / Public CRUD / Inspectors / Replication / Wire handlers / Background tasks / Persistence). **Bug fix #1 (latent):** the old `deleteMessage` looked up the message via `this.messages.get(id)` *after* `this.messages.delete(id)`, so the lookup always returned `undefined` and the deletion-broadcast loop never ran. Now snapshots `replicas` before the local delete. **Bug fix #2:** removed `payload as any` and the `if/else if` chain in `setupMessageHandlers`; now validates with `isReplicationWireMsg()` (silently ignores unknown payloads, never coerces them) and switches on the narrowed discriminator with an explicit `replication-ack` no-op branch (acks are observational since replica counts advance optimistically when `sendMessage` resolves). Also added `TODO(production)` on `requestFromPeers` (missing request/response correlation, same pattern as storage / peer-discovery). Caught-error names removed where the error wasn't logged.

- **Added `protocol/message-replication-types.test.ts` (5 tests)**: `isReplicationWireMsg` accepts each of the six valid shapes (including the new `replication-ack` and `message-gossip`); rejects unknown `type` values (case-sensitive) and explicitly rejects storage messages so the two channels can coexist on the same SGN `data` topic; rejects `null` / `undefined` / primitives / arrays / objects-without-`type`; properly narrows the union for the TS compiler.

- **Split `components/starnet/browser-chrome.tsx` (584 → 427 main + 415 across 7 sub-files).** Chrome is now an orchestrator: state (tabs / activeTabId / urlInput / history / vpnStats / showMenu / securityInfo) lives in the main file; layout pieces are pulled out to focused presentational sub-components in `components/starnet/browser-chrome/`. The default export and the public `Tab` type re-export are preserved so `pages/Home.tsx` (the only consumer) works unchanged.
  - `browser-chrome/types.ts` (16) — `Tab`, `SecurityInfo` shared types.
  - `browser-chrome/title-bar.tsx` (34) — desktop window chrome dots + centered title + flow-balance pill. Hidden on mobile.
  - `browser-chrome/tabs-bar.tsx` (68) — tab strip with loading/secure/web favicons, hover-revealed close button, trailing add-tab button. Props: `tabs / activeTabId / onSelectTab / onCloseTab / onAddTab`.
  - `browser-chrome/vpn-button.tsx` (88) — desktop FlowVPN hero button with shimmer animation, exit-country flag, build-spinner, status dot. Reads `CircuitStats` for the exit hop. Props: `vpnStats / vpnActive / vpnBuilding / onVpnPage / onClick`.
  - `browser-chrome/security-popup.tsx` (45) — floating "الاتصال آمن" card explaining E2E encryption + decentralization. AnimatePresence is owned by the parent.
  - `browser-chrome/overflow-menu.tsx` (136) — "⋮" dropdown with mobile-only inline navigation row + a typed `MenuItem = { divider: true } | { icon, label, action? }` list (replaces the previous untyped inline array that needed `<item.icon>` to be guarded with `{item.icon && …}`). AnimatePresence is owned by the parent; this component renders only when visible.
  - `browser-chrome/status-bar.tsx` (28) — bottom bar with the connected/protected indicators.
  - `browser-chrome.tsx` — orchestrator: state, navigation handlers (`handleNavigate / goBack / goForward / refresh`), tab handlers (`addTab / closeTab / selectTab`), security-icon dispatch, and the still-inline toolbar (mobile menu button + URL input + mobile FlowVPN/balance pills + desktop right-side actions wired to `<VpnButton>`). Methods grouped under banner comments. **Cleanups:** named constants `HOME_URL = "sgn://home"`, `NAV_LOAD_DELAY_MS = 800`, `REFRESH_DELAY_MS = 500` in place of magic strings/numbers; helper `tryHostname()` replaces the inline IIFE try/catch in the `currentUrl` effect; helper `titleFor()` shared between the `currentUrl` effect and `handleNavigate`. Public surface preserved (default export `BrowserChrome`, `export type { Tab }`).

**Test status: 213/213 green across 14 suites** (no behavioral changes — chrome refactor is rendering-equivalent, verified via typecheck + UI smoke). `pnpm --filter @workspace/starnet run typecheck` is clean.

All files >500 lines (other than the third-party `components/ui/sidebar.tsx` shadcn template at 771) have now been professionally split. The remaining priorities are the production TODOs accumulated during the splits (request/response correlation in `distributed-storage`, `peer-discovery`, `message-replication`).
- Reduce `any` usage (~80 occurrences)
- Add missing `key={...}` props in lists
- JSDoc + per-engine README files
- More Vitest coverage: substrate (capability-engine, lifecycle-engine, invariant-verifier), distributed-storage (TTL/replication), modern smart-search, web2-bridge
- Performance: route-level lazy loading + code splitting
- Integration tests across engines
