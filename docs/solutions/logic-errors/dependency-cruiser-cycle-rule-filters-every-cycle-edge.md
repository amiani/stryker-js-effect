---
title: Dependency-cruiser's cycle rule filters only the flagged edge, not the cycle
date: 2026-12-19
category: logic-errors
module: dependency-cruiser
problem_type: logic_error
component: tooling
symptoms:
  - "The no-runtime-cycle rule reported compile-time-erased cycles and left 34 entries in the known-violations baseline"
  - "A symmetric import type cycle probe passed while a mixed runtime/type-only cycle was wrongly rejected"
root_cause: config_error
resolution_type: config_change
severity: high
tags:
  - dependency-cruiser
  - import-cycles
  - baseline
  - type-only
  - oxlint
---

# Dependency-cruiser's cycle rule filters only the flagged edge, not the cycle

## Problem

The `no-runtime-cycle` rule in the root dependency-cruiser configuration accepted any cycle whose flagged edge was runtime, even when every other edge in the cycle was erased before runtime. After the old oxlint `import/no-cycle` ban was removed, this noisy cycle rule became the repository's only cycle gate. Its baseline held 34 entries, 31 of which were compile-time-erased cycles.

## Symptoms

- A full cruise with the cycle rule reported 34 `no-runtime-cycle` violations, mostly through `import type` and other pre-compilation-only edges, so the shrink-only baseline looked like a list of runtime cycle debt it was not.
- The original cycle probe used two symmetric `import type` files. It passed because the flagged edge was excluded, not because every edge of the cycle was checked; a mixed runtime/type-only cycle still matched.
- The probe checked only whether `no-runtime-cycle` was absent, so a broken fixture producing `no-unresolvable-import` could still print that the type-only cycle was allowed.

## What Didn't Work

- Setting `dependencyTypesNot: ['type-only']` on the rule's `to` side filtered only the one dependency that triggered the match. Dependency-cruiser computes `circular` over the whole graph, and the rule matcher checks `dependencyTypesNot` against the flagged edge; it does not remove type-only edges from cycle traversal.
- Adding `pre-compilation-only` to that same flagged-edge filter still left mixed cycles exposed, because the flagged runtime edge did not carry either excluded type while another edge in the cycle did.
- Generating the baseline before fixing the cycle predicate froze the false positives as accepted debt, making the baseline larger than the actual runtime cycle set and hiding whether it was shrinking.

## Solution

Filter erased dependency types on the flagged edge and on every edge the cycle traverses:

```js
to: {
  circular: true,
  dependencyTypesNot: ['type-only', 'pre-compilation-only'],
  viaOnly: { dependencyTypesNot: ['type-only', 'pre-compilation-only'] },
}
```

Regenerate the baseline in shrink-only mode after changing the rule. The regenerated baseline kept 3 runtime cycles that involve dynamic imports and pruned the 31 compile-time-erased entries.

Extend the probe fixture with a mixed cycle: one file imports a runtime value from its partner, while the partner imports a type from the first file using value syntax (`import { type ... }`). Assert that the allowed type-only and mixed fixtures raise zero violations, not merely that `no-runtime-cycle` is absent. Keep coverage's unresolvable-import ownership check scoped to `forbidden` rules, because an `allowed` rule setting `couldNotResolve` must not suppress the failure.

## Why This Works

`circular` only answers whether the graph contains a cycle from the current module to the target. The `viaOnly` predicate evaluates the dependency types of every edge in that cycle and rejects the rule match when any edge is `type-only` or `pre-compilation-only`. Combining it with the flagged-edge `dependencyTypesNot` filter ensures the remaining path is made entirely of runtime imports, matching the requirement that type-only cycles are allowed while runtime cycles fail.

## Prevention

- Cover both sides of a cycle predicate: a positive runtime cycle, a symmetric type-only cycle, and a mixed cycle whose flagged edge is runtime while a traversal edge is erased.
- Assert the allowed fixtures produce no violations at all; checking only that the target rule did not fire masks fixture breakage.
- When a cycle rule changes, regenerate the baseline in shrink-only mode and inspect the removed entries. A baseline that does not shrink after tightening the predicate is evidence the predicate still matches erased edges.
- Keep runtime resolution conditions ahead of `types` in `conditionNames`; otherwise a runtime import can resolve through a type-only condition to a declaration file instead of its runtime entry point.

## Related Issues

- None.
