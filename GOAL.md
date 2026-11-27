# Goal: S01 · Project scaffold & CI

**Status:** IN_PROGRESS
**Slice:** S01
**Owner:** build-loop (slice-builder → loop-verifier)
**Target Date:** 2026-11-27

## Objective
Create the frontend project skeleton every later slice builds on: Vite + React + TypeScript (strict), Tailwind CSS with shadcn/ui conventions, ESLint + Prettier, Vitest + Testing Library, Playwright installed (no e2e tests yet), and a GitHub Actions CI workflow running lint, typecheck, test and build on pull requests. Environment configuration is documented in `.env.example` only.

## Acceptance Criteria
- [ ] `package.json` defines scripts `dev`, `build`, `preview`, `lint`, `typecheck`, `test`, `format`, and they succeed: `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` all exit 0 on a clean `npm ci`.
- [ ] TypeScript `strict: true` (plus `noUncheckedIndexedAccess`) in the app tsconfig; `@/*` path alias → `src/*` works in Vite, TS and Vitest.
- [ ] Tailwind CSS configured and used by the root component; shadcn/ui set up (`components.json`, `src/lib/utils.ts` with `cn()`); at least one shadcn primitive (`src/components/ui/button.tsx`).
- [ ] ESLint (flat config, typescript-eslint, react-hooks) + Prettier configured; `npm run lint` fails on a lint error (not just a no-op).
- [ ] Vitest + Testing Library + jsdom configured; at least one component test (`src/App.test.tsx`) and a test of `cn()`.
- [ ] `@playwright/test` is a devDependency with `playwright.config.ts` pointing at `e2e/` (no tests yet; not run in CI).
- [ ] `.github/workflows/ci.yml` runs on `pull_request` and push to `main`: `npm ci`, lint, typecheck, test, build on Node 22.
- [ ] `.env.example` lists `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` with placeholder values; `.gitignore` ignores `.env*` except `.env.example`.
- [ ] Changed files ≤ 20 (gate.yaml maxFiles), no denylisted paths.
- [ ] Verified by `loop-verifier`
- [ ] Verified by `goal-verifier` → `VERIFIER: PASS`

## Out of Scope
- Supabase client, migrations, auth (S02+). Routing, layouts, dashboard (S06/S07). Money code (S03). Any e2e tests (S40).

## Allowed Paths
- `package.json`, `package-lock.json`, `tsconfig*.json`, `vite.config.ts`, `vitest.setup.ts`, `eslint.config.js`, `.prettierrc*`, `.prettierignore`, `components.json`, `index.html`, `playwright.config.ts`, `postcss.config.js`, `tailwind.config.*`
- `src/**`, `e2e/.gitkeep`, `public/**`
- `.github/workflows/ci.yml`, `.env.example`, `.gitignore`

## Tags
tooling

## Context
- Spec sections: docs/SPEC.md §7 (stack), §9 (design)
- Decisions used: D10 (CI on GitHub Actions; hosting later)

---
*Previous goals are archived in goals/<slice-id>.md*
