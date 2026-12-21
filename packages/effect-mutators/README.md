# Typed Effect mutation provider

This private workspace package is an opt-in plugin for this checkout of the CLI.
It uses the TypeScript 6 compiler API in the plugin, not in the stock instrumenter.
The CLI supplies the source snapshot; the provider checks import bindings and
Effect 4 types and returns ordinary replacement nodes. Loading the provider adds
its eight rules alongside the normal mutators.

## Try it

Use Node 24. From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm exec turbo run build --filter=@systemfsoftware/stryker-js --filter=@systemfsoftware/stryker-js-typescript-checker
pnpm exec turbo run typecheck test --filter=effect-mutators
```

In the project under test, create an ESM plugin module, e.g. `effects.mjs`,
with an absolute path to this checkout:

```js
import { fromTsConfig } from '/path/to/checkout/packages/effect-mutators/project.ts'

export const strykerMutators = fromTsConfig('./tsconfig.json')
```

Add `new URL('./effects.mjs', import.meta.url).href` to the `plugins` array in
your Stryker config module. Keep your test runner and point the checker at the
same config used by the provider. The provider uses TypeScript 6 for discovery;
the fork's checker uses TypeScript 7 for validation before tests run.

```js
export default {
  plugins: [new URL('./effects.mjs', import.meta.url).href],
  tsconfigFile: 'tsconfig.json',
  checkers: [{
    plugin: 'file:///path/to/checkout/packages/stryker-js-typescript-checker/dist/index.mjs',
    options: { baseline: 'compare' },
  }],
}
```

Omit `baseline: 'compare'` to require a clean initial typecheck. Use a copied
sandbox; in-place instrumentation can replace the files the checker reads.
Run from the project root, not the plugin folder:

```sh
ALLOW_LOCAL_MUTATION=1 node /path/to/checkout/packages/stryker-js/dist/main.mjs run --force
```

Use a fresh process and a full run after changing imports, type declarations or
plugin code. `fromTsConfig` follows project references, including solution configs
with an empty `files` list. It loads each project's compiler options separately
and creates the program when first needed. A released
CLI without the source context cannot run these rules. If a tool already owns a
TypeScript program, use `effectMutators(program, root)` from `provider.ts`.

## Rules

| Name                     | Fault                                                                                                                                                                                                      |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `effects/SkipEffect`     | Skip a standalone delegated yield of an Effect in `gen`, `fn` or `fnUntraced`. Keep yields whose value is used.                                                                                            |
| `effects/DisableRetry`   | Remove `Effect.retry` or `HttpClient.retryTransient`.                                                                                                                                                      |
| `effects/RemoveTimeout`  | Remove `timeout` or `timeoutOrElse`.                                                                                                                                                                       |
| `effects/RemoveRecovery` | Bypass `catch`, `catchTag`, `catchTags` or `catchDefect`.                                                                                                                                                  |
| `effects/FailFast`       | Let failures escape `Effect.exit` while preserving the successful Exit wrapper. Requires an in-scope value import of Exit.                                                                                 |
| `effects/SkipFinalizer`  | Remove `ensuring`, `onExit` or `onInterrupt`, or replace the release callback of `acquireRelease` or `acquireUseRelease` with a no-op. Replace `dispose()` on a `ManagedRuntime` with `Promise.resolve()`. |
| `effects/DisableCache`   | Set the `timeToLive` of `Cache.make` or `Cache.makeWith` to zero, so each access looks the value up again.                                                                                                 |
| `effects/CacheForever`   | Keep every result of a cache with an explicit `timeToLive`, failures included. A cache without one keeps every result already.                                                                             |

Selectively disable rules by name with `mutator.excludedMutations`. Wrapper
removal covers direct calls and individual steps of `.pipe`, imported `pipe`,
and `Function.pipe`. The provider checks the input to each step, so a pipeline
can start with a Stream and produce an Effect before applying a timeout.
Release callback and exit rewrites need a direct module member call. Direct
imports and aliases are supported, not arbitrary re-exports, locally assigned
combinators, or dynamic properties. Files absent from the program or with
different source text produce no typed mutants.

Use a TypeScript checker as well: the provider identifies mutation sites, it
does **not** typecheck every replacement. For example, bypassing recovery can
widen a service's error type beyond its declared contract. Do not count an
invalid replacement as a missing test.

Turn off `noUnusedLocals` and `noUnusedParameters` in the tsconfig the checker
uses. A replacement can leave an import, local or parameter unused; for example,
replacing a cache's `timeToLive` function can drop the only use of `Exit`. With
those checks on, the checker reports a mutant that runs correctly as a compile
error. A config that extends the project's is enough; point `tsconfigFile` and
`fromTsConfig` at it:

```json
{
  "extends": "./tsconfig.json",
  "compilerOptions": { "noUnusedLocals": false, "noUnusedParameters": false }
}
```
