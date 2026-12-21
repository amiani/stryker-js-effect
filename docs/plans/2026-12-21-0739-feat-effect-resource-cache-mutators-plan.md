# Effect resource and cache mutations

Extend the opt-in typed provider to two policies that the existing rules miss.

- `effects/SkipFinalizer` also replaces `dispose()` on a value carrying the `~effect/ManagedRuntime` brand with `Promise.resolve()`. Applications that bridge Effect into Promise code release their layers this way rather than through `acquireRelease`. The replacement keeps the `Promise<void>` type, so awaited and returned calls still type-check. An ordinary object with a `dispose` method is left alone.
- `effects/DisableCache` sets the `timeToLive` of `Cache.make` or `Cache.makeWith` to zero, so each access looks the value up again.
- `effects/CacheForever` sets it to `"Infinity"` for every exit, failures included, and applies only when `timeToLive` is explicit: without one, Cache already keeps every result.

`Cache.make` takes a duration and `Cache.makeWith` a function of the lookup's exit, so the replacement is a literal or a constant arrow. Options objects with spreads or methods are skipped, because the effective `timeToLive` is not visible.

## Verification

The provider test instruments a fixture with two runtime disposals, an ordinary `dispose`, and `make` and `makeWith` caches with and without `timeToLive`. It asserts the exact mutants and that each mutated fixture type-checks with no diagnostics. Making `CacheForever` emit an invalid duration fails that check.

`effect-mutators` is a private workspace package, which `pnpm change` rejects, so this change has no changeset.
