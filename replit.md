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
- `pnpm --filter @workspace/starnet run build` — production build (drops `console.*` and `debugger` via esbuild)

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

Known follow-ups from the plan (not yet started):

- Split files >500 lines (12 files; largest: `messaging/index.ts` 898, `core/index.ts` 883, `search/index.ts` 849, `components/ui/sidebar.tsx` 771)
- Reduce `any` usage (~80 occurrences)
- Add missing `key={...}` props in lists
- JSDoc + per-engine README files
- Vitest unit tests for engines (target 20+)
- Performance: route-level lazy loading + code splitting
- Complete Flow Economy `transfer()` and the App Engine
- Integration tests across engines
