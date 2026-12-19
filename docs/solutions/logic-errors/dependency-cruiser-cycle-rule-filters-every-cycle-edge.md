---
title: Dependency-cruiser's cycle rule filters only the flagged edge, not the cycle
date: 2026-12-19
last_updated: 2026-12-19
category: logic-errors
module: dependency-cruiser
problem_type: logic_error
component: tooling
symptoms:
  - "The no-runtime-cycle rule reported compile-time-erased cycles and left baseline entries that hid real runtime cycles"
  - "A symmetric import type cycle probe passed while a mixed runtime/type-only cycle was wrongly rejected"
  - "A runtime cycle whose only dynamic edge came from an in-source test stayed invisible behind the known-violations baseline"
root_cause: config_error
resolution_type: config_change
severity: high
tags: [dependency-cruiser, import-cycles, baseline, type-only, in-source-tests, dynamic-imports, oxlint]
---

# Dependency-cruiser's cycle rule filters only the flagged edge, not the cycle

## Problem

The `no-runtime-cycle` rule in the root dependency-cruiser configuration accepted any cycle whose flagged edge was runtime, even when every other edge was erased before runtime. A shrink-only known-violations baseline then made the remaining real cycles look like accepted debt: the wrong assumption was that an existing baseline entry meant "known safe" and that dynamic imports inside in-source test blocks were test-only, when dependency-cruiser counts them as runtime dependency edges.

## Symptoms

- A full cruise with the cycle rule reported many `no-runtime-cycle` violations, mostly through `import type` and other pre-compilation-only edges, so the shrink-only baseline looked like a list of runtime cycle debt it was not.
- The original cycle probe used two symmetric `import type` files. It passed because the flagged edge was excluded, not because every edge of the cycle was checked; a mixed runtime/type-only cycle still matched.
- The probe checked only whether `no-runtime-cycle` was absent, so a broken fixture producing `no-unresolvable-import` could still print that the type-only cycle was allowed.
- After the predicate was fixed, remaining real runtime cycles stayed hidden behind the baseline; in this repository they came from dynamic imports in in-source `if (import.meta.vitest)` test blocks to modules that imported the schema back.

## What Didn't Work

- Setting `dependencyTypesNot: ['type-only']` on the rule's `to` side filtered only the one dependency that triggered the match, as observed in this repository. Dependency-cruiser computes `circular` over the whole graph, and the rule matcher checks `dependencyTypesNot` against the flagged edge; it does not remove type-only edges from cycle traversal.
- Adding `pre-compilation-only` to that same flagged-edge filter still left mixed cycles exposed, as observed here, because the flagged runtime edge did not carry either excluded type while another edge in the cycle did.
- Generating the baseline before fixing the cycle predicate froze false positives as accepted debt, making the baseline larger than the actual runtime cycle set and hiding whether it was shrinking.
- Even after tightening the predicate, keeping the regenerated baseline treated the remaining runtime cycles as accepted exceptions. A gate with exceptions cannot fail on a cycle that matches an existing entry, so the baseline kept the cycles from being fixed.
- Treating in-source test imports as if they left the module's runtime graph was wrong: the guarded dynamic import still appears to dependency-cruiser as a runtime dependency edge.

## Solution

Filter erased dependency types on the flagged edge and on every edge the cycle traverses:

```js
to: {
  circular: true,
  dependencyTypesNot: ['type-only', 'pre-compilation-only'],
  viaOnly: { dependencyTypesNot: ['type-only', 'pre-compilation-only'] },
}
```

Do not keep a known-violations baseline for the cycle rule: run the cycle check with no ignored-known exceptions. Untangle any remaining runtime cycle instead of freezing it. When an in-source test dynamically imports a module that imports the schema back, break the reverse edge by moving the reused runtime part out of the schema's cycle, or move the cross-module law to the downstream workflow's property test so the schema has no imports of downstream modules.

Extend the probe fixture with a mixed cycle: one file imports a runtime value from its partner, while the partner imports a type from the first file using value syntax (`import { type ... }`). Assert that the allowed type-only and mixed fixtures raise zero violations, not merely that `no-runtime-cycle` is absent. Keep coverage's unresolvable-import ownership check scoped to `forbidden` rules, because an `allowed` rule setting `couldNotResolve` must not suppress the failure.

## Why This Works

`circular` only answers whether the graph contains a cycle from the current module to the target. The `viaOnly` predicate evaluates the dependency types of every edge in that cycle and rejects the rule match when any edge is `type-only` or `pre-compilation-only`. Combining it with the flagged-edge `dependencyTypesNot` filter ensures the remaining path is made entirely of runtime imports, matching the requirement that type-only cycles are allowed while runtime cycles fail.

The wrong assumption about the baseline was that a shrink-only list made existing entries safe to leave in place. In reality, ignoring a known violation makes the gate unable to see new cycles that match the same entry, and the test-only-looking dynamic import appeared as a runtime edge all along. Removing the baseline exposes every remaining cycle so the dependency graph itself must become acyclic.

## Prevention

- Keep no known-violations baseline: a cycle gate with exceptions hides new runtime cycles that match an existing entry. If a violation remains, untangle it.
- Treat dynamic imports inside in-source `import.meta.vitest` blocks as runtime edges for the cycle cruise. Keep them one-way, or move cross-module integration laws to the downstream workflow's property test.
- What would have caught it: running the cycle check without an exception baseline surfaces every runtime cycle, and a mixed-cycle probe that asserts zero violations proves the rule rejects mixed cycles rather than merely hiding them.
- Cover both sides of a cycle predicate: a positive runtime cycle, a symmetric type-only cycle, and a mixed cycle whose flagged edge is runtime while a traversal edge is erased.
- Assert the allowed fixtures produce no violations at all; checking only that the target rule did not fire masks fixture breakage.
- Keep runtime resolution conditions ahead of `types` in `conditionNames`; otherwise a runtime import can resolve through a type-only condition to a declaration file instead of its runtime entry point.

## Related Issues

- [An in-source vitest block breaks the typecheck of every package that reads its source](../build-errors/in-source-vitest-block-breaks-source-condition-consumers.md)
