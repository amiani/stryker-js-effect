---
title: Consolidate the Open Dependabot npm Pull Requests - Plan
type: chore
date: 2026-12-19
topic: consolidate-dependabot-prs
artifact_contract: ce-unified-plan/v1
product_contract_source: owner-request
execution: code
---

# Consolidate the Open Dependabot npm Pull Requests - Plan

## Goal Capsule

- **Objective:** Replace the open npm Dependabot pull requests with one reviewed pull request carrying every update compatible with the pinned Effect and OpenTelemetry stack.
- **Authority:** owner request of 2026-12-19: "clear out the dependabot prs as one PR".
- **Means:** one shared catalog and lockfile update, with the source, generated API report, test expectations and change intents required by the moved packages.
- **Done:** one pull request contains the combined compatible updates, the affected build/lint/typecheck/test checks and API checks pass, every moved publishable package is named in a change intent, and the individual Dependabot pull requests are closed with their disposition.
- **Non-goals:** upgrading Effect to 4.2, migrating to OpenTelemetry SDK 3, changing the e2e microVM substrate, or changing mutation behaviour.

## Product Contract

### Scope

### Included

- Oxc parser and project types 0.162, including the WASI binding rename to `@oxc-parser/binding-wasm32-wasip1`.
- Angular HTML parser 10.13, happy-dom 21, jsdom 31, Svelte and `@sveltejs/vite-plugin-svelte`, Vitest 5.1.2 and the supporting toolchain updates.
- Inlined dependency pins, the affected generated API report, the Angular parser-version expectation and the Oxc-type alignment required in `effect-imports.ts`.

### Excluded

- Effect 4.2 / `@effect/vitest` 4.2 and the OpenTelemetry 3-compatible packages that require it: the workspace overrides pin Effect 4.1.2, and `@effect/opentelemetry` 4.2 drops SDK 2 support.
- OpenTelemetry api 1.10, exporters/sdk-node 0.302 and sdk-trace-base 2.12: their versions exceed the `@effect/opentelemetry` 4.1.2 peer ranges; sdk-metrics 3.1.2 does too.
- microsandbox 0.8.4: stays at 0.7.8 to match the raw SDK version used by `@systemfsoftware/effect-microsandbox` 6.1.0.
- tsdown 0.23.10: the newer `rolldown-plugin-dts` breaks declaration builds.

## Requirements

- R1. One lockfile resolves the included versions while keeping Effect 4.1.2 and `@opentelemetry/api` 1.9.1.
- R2. `packages/stryker-js/tsdown.config.ts` aliases the Oxc WASI binding to the renamed `@oxc-parser/binding-wasm32-wasip1` package and copies the wasm entry under `parser.wasm32-wasip1.wasm`, keeping the version-parity check.
- R3. `packages/stryker-js-instrumenter/src/effect-imports.ts` keeps the absent-body guard for `TSModuleDeclaration` using `declaration.body !== undefined`, matching the optional `body` of `@oxc-project/types` 0.162.
- R4. The `@systemfsoftware/stryker-ignorer-interface` API report is regenerated for the new inlined types, and its change intent is `minor` while the package is `0.x` because the exported AST type vocabulary changes.
- R5. The Angular parser-version expectation reports `10.13.0`.
- R6. Every publishable package whose resolved dependencies moved carries a change intent, and the aggregate release plan contains no unexplained version jump.
- R7. The individual Dependabot pull requests are closed with either a reference to this PR or the incompatibility that excludes them.

## Planning Contract

### Key Technical Decisions

- KTD1. **Start from the existing lockfile and update only named dependencies.** Rebuilding resolution from `origin/main`'s lockfile avoids stale OpenTelemetry peer snapshots while preserving the existing Effect 4.1.2 and OTel 2.x graph.
- KTD2. **Keep the Oxc WASI binding rename explicit.** The parser entry is aliased to the wasm module, and the version-parity guard stays so a parser/binding ABI mismatch fails the build.
- KTD3. **Preserve AST scoping semantics while updating types.** `TSModuleDeclaration.body` became optional (`TSModuleBlock | undefined`), so the guard checks `undefined` rather than being deleted.
- KTD4. **Treat the inlined AST type vocabulary change as a 0.x minor release.** `@systemfsoftware/stryker-ignorer-interface` is at 0.1.5 and its public declaration report changes, so the changeset bump follows the `0.x` break rule.
- KTD5. **Record the consolidation plan with the change.** The plan names the included and excluded updates, the adaptations they require and the verification that closes the review finding.

### Risks

- Oxc AST vocabulary changes can affect instrumentation or emitted API declarations beyond the updated report.
- A transitive lockfile peer change can break an unrelated workspace package.
- Excluded major updates remain pending until Effect/OTel 3, microsandbox or tsdown compatibility work is scoped.

## Verification

- `pnpm format:check` and `pnpm lint:conventions`.
- Lint, typecheck and tests for the affected packages, including `stryker-js-instrumenter` (356 tests), `stryker-js-angular` (15 tests), and the remaining workspace package suites.
- `api:check` for the publishable packages after regenerating the API report.
- `git-push-logged` pre-push build/lint/typecheck tasks.
- `pnpm change status` release plan shows `@systemfsoftware/stryker-ignorer-interface` as a `0.x` minor bump and the other moved packages as patches.
