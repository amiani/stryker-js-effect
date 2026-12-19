---
title: Add Dependency Cruiser Ops To The Repository - Plan
type: feat
date: 2026-12-19
topic: dependency-cruiser-ops
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Add Dependency Cruiser Ops To The Repository - Plan

## Goal Capsule

- **Objective:** The repository's import boundaries are enforced by one root dependency-cruiser configuration whose rules are proven to fire, with every check wired into the repository's own check chain using the systemfsoftware dependency-cruiser fork.
- **Means:** A sandboxed `depcruise` binary from `https://github.com/systemfsoftware/dependency-cruiser` is provisioned through the Nix flake, one root `.dependency-cruiser.cjs` owns the graph rules, a committed coverage and probe harness proves each rule, and duplicated oxlint boundary mechanisms are replaced by that one home (KTD1, KTD2, KTD3).
- **Product authority:** the owner's request of 2026-12-19: "Add `$dependency-cruiser-ops` to this repo. Use https://github.com/systemfsoftware/dependency-cruiser", followed by `$lfg`.
- **Stop conditions:** Done when `pnpm lint:depcruise` runs in the dev shell, every configured rule is proved red by a probe, the tree is green under the rule set, `pnpm check:ci` runs the new check, and the duplicated oxlint boundary bans are deleted only after their replacement probes fire. Not done if any rule can pass while matching no module or if a deleted lint ban has no red-probed replacement.
- **Execution profile:** One pull request on `feat/dependency-cruiser-ops`; the implementer verifies with the repository's own commands and the committed probes.

## Product Contract

### Summary

The repository has import-boundary constraints spread across oxlint overrides and published presets, but no dependency-cruiser setup. This plan adds the repository's first root dependency-cruiser configuration using the systemfsoftware fork, proves its rules with committed probes, and migrates the duplicated boundary bans to that single home.

### Problem Frame

Two `no-restricted-imports` overrides in the end-to-end packages list the Stryker implementation packages by name, each keeping its own copy of the list; both lists still name `@systemfsoftware/stryker-js-engine` and `@systemfsoftware/stryker-js-language`, packages that no longer exist in the workspace, so part of the ban checks nothing. A lint ban also matches only the specifier string, so a relative path into another package's source escapes it. Nothing checks the resolved dependency graph for cross-package relative imports, dev dependencies imported by production source, or the parser-free root entry of `@systemfsoftware/stryker-ignorer-kit`. The repository also has no access to a dependency-cruiser binary today.

### Requirements

**Tooling**

- R1. The repository's root flake and the local dev-shell flake (`nix/flake.nix`) both provide a `depcruise` executable built from `github:systemfsoftware/dependency-cruiser`, and `bin/depcruise` resolves it like `bin/deno` does.
- R2. Lockfiles for both flakes pin the new input.

**Root configuration**

- R3. One root `.dependency-cruiser.cjs` is the only dependency-cruiser config and cruises `packages` and `test`.
- R4. The config forbids: unresolved imports; runtime import cycles (type-only cycles allowed); production source (`src/`) importing dev dependencies; a package reaching another package's files by path instead of its package entry; `test/e2e/tests/**` and `test/e2e-core/src/**` reaching Stryker implementation packages; and the `@systemfsoftware/stryker-ignorer-kit` root entry reaching parser packages.
- R5. The config resolves workspace packages through the `@systemfsoftware/source` export condition so workspace imports resolve to source, and it never allows a rule to miss imports because of an unshared `tsConfig` (the workspace has no single root `tsconfig.json`).

**Proof and wiring**

- R6. A committed coverage checker reads a JSON cruise and exits non-zero when the cruise could not catch a violation (no TypeScript transpiler, no own module cruised, a rule whose `from` side matches nothing, unresolved imports no rule owns).
- R7. A committed probe script proves every configured rule fires by planting a violation in a folder on the rule's `from` side, running the tool, and removing the planted file; the cycle rule is proved with a two-file fixture.
- R8. `pnpm check:ci` and `pnpm check:full` run the new check, and the pre-push hook runs it too.

**Migration**

- R9. After the replacement rules are proved red, the duplicate `no-restricted-imports` overrides in `test/e2e/oxlint.config.ts` and `test/e2e-core/oxlint.config.ts` are deleted, keeping `no-console` where it was applied.
- R10. The `no-restricted-imports: 'off'` override in `packages/stryker-js-vitest-runner/oxlint.config.ts` stays because the recommended preset does set the rule and the package's module-hook bootstrap needs Node builtins (Appendix).
- R11. Cycles have one home: `import/no-cycle` is removed from `@systemfsoftware/oxlint-ignorer-config`, its README no longer claims it, and the change carries a change intent.
- R12. The `no-restricted-imports` bans in `@systemfsoftware/oxlint-ignorer-config` stay: they are the published lint preset's library bans for ignorer and framework packages (the repository's documented gate), not a repository-local duplicate.

### Scope Boundaries

- No per-package dependency-cruiser configs; one root config runs once.
- No change to the published `@systemfsoftware/oxlint-ignorer-config` `no-restricted-imports` rules, type rules, or complexity rules.
- No new CI workflow file: the existing reusable CI workflow already runs `pnpm check:ci`, `pnpm check:full`, and lifts the AppArmor user-namespace restriction for sandboxed Nix tools.
- No dependency-cruiser baseline file unless the first green cruise finds violations that cannot be fixed in scope; if one is needed it is shrink-only and recorded in the plan Appendix.
- No new dependency-cruiser rules beyond R4.

## Planning Contract

### Key Technical Decisions

- KTD1. **Use the systemfsoftware dependency-cruiser fork from Nix, not npm.** The fork's default package is a bubblewrap-sandboxed `depcruise` whose cache must live under `node_modules/.cache/dependency-cruiser` with `strategy: 'content'` because the sandbox has no `git` and mounts the tree read-only outside that cache folder. The repository already provisions its other sandboxed tools from systemfsoftware flakes; the reusable CI workflow already lifts the AppArmor restriction for them.
  -- KTD2. **One root config with explicit resolver options.** The workspace has no root `tsconfig.json` and each package uses `exports` with the `@systemfsoftware/source` condition; `enhancedResolveOptions.exportsFields: ['exports']` and `conditionNames` with `@systemfsoftware/source` first make workspace imports resolve to source before a build. `doNotFollow: { path: 'node_modules' }` keeps npm edges while not crawling them; `exclude` holds anchored own build outputs plus the e2e fixture directories (`test/e2e/scripts` uses Deno's import map and `test/e2e/testResources` holds self-contained fixture projects); `tsPreCompilationDeps: 'specify'` separates type-only edges; `skipAnalysisNotInRules: true` and a `content` cache keep the cruise cheap.
- KTD3. **Proof is part of the check, not a one-time audit.** The coverage checker and the probe script are committed and run in the same job as the cruise, so a renamed folder or lost condition turns the job red instead of leaving a rule that passes while checking nothing.
- KTD4. **Delete a legacy lint ban only after its replacement is proved red.** The plan executes the migration in dependency order: tooling, root config, probes, then deletions. Because the duplicated lint list named packages that no longer exist, the probe must prove the new path rule catches a real violation before the old list disappears.
- KTD5. **Cycles move to dependency-cruiser and the published preset drops its copy.** dependency-cruiser owns runtime cycles over the resolved graph (type-only cycles allowed); the oxlint preset's `import/no-cycle` is the legacy copy this repository owns, so it is removed with a change intent and README update rather than left as a second home.
- KTD6. **The published ignorer preset keeps its library bans.** `@systemfsoftware/oxlint-ignorer-config`'s `no-restricted-imports` entries grade ignorer and framework packages, including external authors; moving them would remove a published lint surface. The root config therefore adds no rule duplicating them.

### High-Level Technical Design

```mermaid
flowchart LR
  subgraph Provision
    F1[root flake.nix] --> D[depcruise from systemfsoftware fork]
    F2[nix/flake.nix] --> D
    W[bin/depcruise] --> D
  end
  subgraph Gate
    S[pnpm lint:depcruise] --> C[depcruise --config .dependency-cruiser.cjs packages test]
    C --> E[output-type err: violations fail]
    C --> J[output-type json] --> K[scripts/depcruise-coverage.ts]
    P[scripts/depcruise-probes.ts] --> C
    S --> K
    S --> P
  end
  subgraph Hooks
    CI[check:ci / check:full] --> S
    H[.husky/pre-push] --> S
  end
  D --> C
```

### Sources / Research

- `flake.nix`, `nix/flake.nix`, `.envrc`: the local dev shell evaluates `nix/flake.nix`; CI's reusable workflow runs `nix develop .` (the root flake) and lifts the AppArmor user-namespace restriction for sandboxed Nix tools.
- `https://github.com/systemfsoftware/dependency-cruiser` (`package.json`, `flake.nix`, `README.md`): fork of dependency-cruiser 18.9.0 with a Nix flake exposing a sandboxed `depcruise` package; the sandbox has no `git` and writes the cache only under `node_modules/.cache/dependency-cruiser`, so the cache uses `strategy: 'content'`.
- `pnpm-workspace.yaml`, package manifests under `packages/` and `test/`: workspace package folders and the `@systemfsoftware/source` export condition that points exports at `./src`; the repository root has no `tsconfig.json`.
- `test/e2e/oxlint.config.ts` and `test/e2e-core/oxlint.config.ts`: the duplicated `no-restricted-imports` package lists still name removed `@systemfsoftware/stryker-js-engine` and `@systemfsoftware/stryker-js-language`.
  -- `packages/stryker-js-vitest-runner/oxlint.config.ts` and `packages/stryker-js/node_modules/@systemfsoftware/oxlint-config-recommended/dist/index.mjs`: the recommended preset does set `no-restricted-imports`, and the vitest-runner override stays because `src/main.ts` needs Node builtins for its module-hook bootstrap.
- `packages/toolchain/oxlint-ignorer-config/lib/base.js` and `README.md`: the preset's `no-restricted-imports` bans and its `import/no-cycle` entry.
- `packages/ignorers/AGENTS.md`, `packages/ignorers/CODING_STANDARDS.md`: the parser-free root entry constraint for `@systemfsoftware/stryker-ignorer-kit`.

### Constraint Inventory

| Constraint                                                                                    | Current mechanism                                                                                                         | Target                                                                        | Probe                                                                                   |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Unresolved imports                                                                            | none                                                                                                                      | depcruise `no-unresolvable-import`                                            | probe importing a missing relative module                                               |
| Runtime import cycles                                                                         | `import/no-cycle` in `packages/toolchain/oxlint-ignorer-config/lib/base.js`                                               | depcruise `no-runtime-cycle`; delete preset rule                              | two-file cycle fixture                                                                  |
| Dev dependency in production source                                                           | none                                                                                                                      | depcruise `no-dev-dependency-in-production-code`                              | probe in a package `src/` importing `oxlint`                                            |
| Package reaching another package's internals                                                  | `exports` maps by package name only                                                                                       | depcruise `package-reaches-no-other-package-internals`                        | probe importing a relative path into a sibling package's source                         |
| E2E packages reaching Stryker implementation packages                                         | duplicated `no-restricted-imports` in `test/e2e/oxlint.config.ts` and `test/e2e-core/oxlint.config.ts`; E2E-3 review gate | depcruise `e2e-reaches-no-stryker-implementation`; delete both lint overrides | probe in `test/e2e/tests/` and `test/e2e-core/src/` importing an implementation package |
| Ignorer kit root entry reaching parser                                                        | review gate in `packages/ignorers/AGENTS.md` and `packages/ignorers/CODING_STANDARDS.md`                                  | depcruise `ignorer-kit-root-reaches-no-parser`                                | probe in `packages/ignorers/kit/src/` importing `oxc-parser`                            |
| Ignorer/framework package importing Effect or runtime packages                                | published `no-restricted-imports` in `@systemfsoftware/oxlint-ignorer-config`                                             | stays oxlint (rung 5; published product surface)                              | existing preset                                                                         |
| Live `no-restricted-imports` override in `packages/stryker-js-vitest-runner/oxlint.config.ts` | override turns off the recommended preset's rule for the Node builtins the module-hook bootstrap needs                    | stays; package lint proves it                                                 | `pnpm --filter @systemfsoftware/stryker-js-vitest-runner lint`                          |

## Implementation Units

### U1. Provision the dependency-cruiser toolchain

- **Goal:** `depcruise` is available from the repository's root flake dev shell, the local drv shell, and `bin/depcruise`, built from the systemfsoftware fork.
- **Requirements:** R1, R2
- **Dependencies:** none
- **Files:** `flake.nix`, `flake.lock`, `nix/flake.nix`, `nix/flake.lock`, `bin/depcruise` (new)
- **Approach:** Add the `dependency-cruiser` input (`github:systemfsoftware/dependency-cruiser`) to both flakes, expose its default package as the root flake's `depcruise` package output (so `bin/depcruise` can `nix run` it), add the package to both dev shells, and add `bin/depcruise` following `bin/deno`'s wrapper (prefer `depcruise` on `PATH`, else `nix run --no-write-lock-file "$ROOT#depcruise"`). Regenerate both lockfiles.
- **Patterns to follow:** `bin/deno`; the existing systemfsoftware flake inputs in `flake.nix` and `nix/flake.nix`.
- **Test scenarios:** Test expectation: none -- tooling provisioning is verified by running `bin/depcruise --version` and a smoke cruise; no unit-level behavior is added.
- **Verification:** `bin/depcruise --version` prints 18.9.0 (or the fork's pinned version) inside and outside the dev shell.

### U2. Author the root dependency-cruiser configuration

- **Goal:** One root `.dependency-cruiser.cjs` carries the generic and repository-specific graph rules and cruises the real workspace cleanly.
- **Requirements:** R3, R4, R5
- **Dependencies:** U1
- **Files:** `.dependency-cruiser.cjs` (new)
- **Approach:** Write the config from the target shape with the options in KTD2. Add the six rules named in the Constraint Inventory with `severity: 'error'`, each named for what it forbids and carrying a `comment`. Use one capture-group rule for package internals; use explicit path alternation for the E2E implementation packages; use `reachable: true` for the ignorer-kit parser rule. Run the full cruise over `packages test`; fix resolver options until unresolved imports are owned and the cruise is green. If pre-existing violations surface outside the rule set, fix them in the smallest scope or record a shrink-only baseline only if fixing is out of scope.
- **Patterns to follow:** the repository's package layout under `packages/{*,frameworks/*,ignorers/*,toolchain/*}` and `test/{e2e,e2e-core}`; `pnpm-workspace.yaml` package globs.
- **Test scenarios:** Test expectation: none -- behavior is proven by the U3 coverage checker and probe script; the pure config adds no runtime behavior.
- **Verification:** `bin/depcruise --config .dependency-cruiser.cjs --output-type err packages test` exits 0 and reports no unresolved imports; the JSON cruise shows the workspace's own TypeScript modules and workspace package imports resolved.

### U3. Commit the coverage and probe harness and wire the check

- **Goal:** Every configured rule is proved to fire by a committed probe, the cruise's blind spots fail the check, and the check runs in CI and pre-push.
- **Requirements:** R6, R7, R8
- **Dependencies:** U2
- **Files:** `scripts/depcruise-coverage.ts` (new), `scripts/depcruise-probes.ts` (new), `package.json`, `.husky/pre-push`
- **Approach:** Add a Deno coverage script that consumes `depcruise --output-type json` on stdin and reports each rule's `from` match count and violation count, exiting non-zero on the coverage findings named in R6. Add a Deno probe script with one row per rule in the Constraint Inventory: each row plants `__boundary_probe__.ts` under a real folder on the rule's `from` side (or two files for the cycle rule), runs `depcruise` on the planted file(s), asserts the expected rule name fired, and removes the planted files in a `finally`. Both scripts use the existing `scripts/deno.json` import map (`@std/cli/parse-args`) and need no new Deno dependency. Add a root `lint:depcruise` script that runs the error cruise, the JSON cruise piped into the coverage script, and the probe script; wire it into `check:ci` and `check:full` next to `lint:conventions`, with the same reproduce-command message style the other checks print, and add it to the pre-push hook after `lint`.
- **Patterns to follow:** `scripts/change-lane.ts` and its Deno permissions/shebang style; the existing `check:ci`/`check:full` failure messages; `bin/deno` for script invocation.
- **Test scenarios:**
  - Running the probe script on the real tree exits 0 and prints one fired line per rule.
  - Removing one rule from the config (or renaming its `from` folder) makes the probe script fail for that rule, not silently pass.
  - The coverage script exits 1 when fed a JSON cruise whose rules have zero `from` matches or no TypeScript transpiler.
  - The coverage script exits 1 when fed a JSON cruise with unresolved imports that no error rule owns.
  - The pre-push hook runs the dependency-cruiser check and propagates its failure.
- **Verification:** `pnpm lint:depcruise` exits 0 in the dev shell; `./bin/deno check --config=scripts/deno.json scripts/depcruise-coverage.ts scripts/depcruise-probes.ts` passes; `pnpm check:ci` invokes the check.

### U4. Migrate the duplicated oxlint boundary mechanisms

- **Goal:** The old lint copies are deleted with their replacement rules proved red, leaving one home per constraint and updated repository documentation.
- **Requirements:** R9, R10, R11, R12
- **Dependencies:** U3
- **Files:** `test/e2e/oxlint.config.ts`, `test/e2e-core/oxlint.config.ts`, `packages/toolchain/oxlint-ignorer-config/lib/base.js`, `packages/toolchain/oxlint-ignorer-config/README.md`, `test/e2e/AGENTS.md`, `.changeset/<intent files>`
- **Approach:** After the U3 probes exit 0, delete the two E2E `no-restricted-imports` overrides and their package-list helpers (keeping `no-console` in `test/e2e/oxlint.config.ts` and deleting the now-empty override in `test/e2e-core/oxlint.config.ts`), keep the live `'no-restricted-imports': 'off'` override in `packages/stryker-js-vitest-runner/oxlint.config.ts` because its module-hook bootstrap needs Node builtins, and remove `'import/no-cycle': 'error'` from the ignorer preset plus its README row. Update `test/e2e/AGENTS.md` E2E-3's Gate column to name the dependency-cruiser rule and probe. Add change intents: a `minor` intent for `@systemfsoftware/oxlint-ignorer-config` (removed lint rule, package is 0.x) and `--bump none` intents for the touched workspace packages whose runtime output does not change, as the change-intent gate requires.
- **Patterns to follow:** `.changeset/README.md` and `pnpm change --bump ... --summary ... <pkg>`; the Gate column format in `test/e2e/AGENTS.md`.
- **Test scenarios:**
  - The E2E rule probe fires from `test/e2e/tests/` and from `test/e2e-core/src/` after both lint overrides are deleted.
  - `test/e2e/oxlint.config.ts` still reports `no-console` violations under `tests/**`.
  - A synthetic type-only or mixed runtime/type-only import cycle is allowed by `no-runtime-cycle`, while a runtime cycle is reported.
  - The change-intent check accepts the new intents.
- **Verification:** `pnpm lint:depcruise` stays green after deletions; affected packages' `lint` tasks and `@systemfsoftware/oxlint-ignorer-config`'s `typecheck`/`api:check` pass; `pnpm format:check` passes.

## Verification Contract

| Scope          | Command                                                                                                                                                                    | Done signal                                                                                                |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Tooling        | `bin/depcruise --version`                                                                                                                                                  | Prints the fork's dependency-cruiser version                                                               |
| Rule proof     | `pnpm lint:depcruise`                                                                                                                                                      | Error cruise exits 0, coverage script reports every rule matched and vouched for, every probe prints fired |
| Script types   | `./bin/deno check --config=scripts/deno.json scripts/depcruise-coverage.ts scripts/depcruise-probes.ts`                                                                    | No type errors                                                                                             |
| Oxlint changes | `pnpm --filter @systemfsoftware/oxlint-ignorer-config typecheck && pnpm --filter @systemfsoftware/oxlint-ignorer-config api:check` and the affected packages' `lint` tasks | Pass                                                                                                       |
| Repo checks    | `pnpm format:check`, `pnpm lint:conventions`, `pnpm check:ci`                                                                                                              | Pass, with `lint:depcruise` in the check output                                                            |
| Change intent  | the change-intent check from the reusable CI workflow                                                                                                                      | Accepts the intents                                                                                        |

## Definition of Done

- Root flake, local dev-shell flake, `bin/depcruise`, and the JSON scripts satisfy R1–R8, with every rule in `.dependency-cruiser.cjs` proved by a probe and covered by the coverage script.
- `pnpm check:ci` and the pre-push hook run `lint:depcruise`; a rename that kills a rule fails the check.
- The E2E oxlint overrides are deleted, the live vitest-runner override stays with its corrected premise, and the ignorer preset no longer sets `import/no-cycle`, with the README and change intents updated (R9–R12).
- No temporary probe files, no baseline file (unless its shrink-only justification is recorded here), and no abandoned scripts remain in the diff.

## Appendix

### Shrink-only dependency-cruiser baseline

The first full cruise over `packages test` matched compile-time-erased cycles because the rule filtered only the flagged edge. Excluding type-only and pre-compilation-only edges from every edge of a cycle (`viaOnly`) leaves 3 pre-existing runtime import cycles involving dynamic imports in `packages/stryker-js-plugin-interface` and `packages/stryker-js-typescript-checker`; untangling them is outside this change's scope. They are frozen in `.dependency-cruiser-known-violations.json` (shrink-only: entries may be deleted, never added), and `pnpm lint:depcruise` runs with `--ignore-known`. The probes run without the baseline so a new violation still fails the check.

`no-dev-dependency-in-production-code` exempts `packages/stryker-js`, `packages/stryker-js-vitest-runner` and `packages/stryker-js-typescript-checker` because those packages intentionally inline their runtime closure from `devDependencies`; peer, type-only and pre-compilation-only edges and Vitest in-source-test imports are excluded. `strykerImplementationNames` includes `stryker-package`, the CLI package name the old lint lists carried. `test/e2e/scripts` is excluded because its `@std/*` imports resolve through Deno's import map, not Node; `test/e2e/testResources` is excluded because it holds self-contained e2e fixture projects with their own package manifests and no installed dependencies.

### U4 R10 premise corrected

`@systemfsoftware/oxlint-config-recommended` does set `no-restricted-imports`, and `packages/stryker-js-vitest-runner/src/main.ts` legitimately needs Node builtins for its module hook bootstrap. Deleting the override made the package lint fail, so the override stays and the package carries no change intent.
