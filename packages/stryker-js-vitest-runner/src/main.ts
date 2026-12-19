/**
 * The worker entry. The runner borrows the project's vitest (`deps.onlyImport` in
 * tsdown.config.ts), so every `vitest` import the worker makes resolves from the sandbox
 * it runs in, never from where the runner is installed: a runner installed outside the
 * project, such as the flake's `stryker` package, has no vitest beside it. The hook is
 * registered before the worker module loads, because its static imports link first.
 *
 * Bun (oven-sh/bun#27369) and Node.js before 22.15 have no `module.registerHooks`, and a
 * named import of a missing export fails at link time, before any code here can run. There
 * the worker finds vitest from its own location, so it starts only when that is the
 * project's vitest, as it is for a runner installed in the project.
 */
import * as nodeModule from 'node:module'
import { env } from 'node:process'
import { pathToFileURL } from 'node:url'

const sandbox = pathToFileURL(`${env['STRYKER_SANDBOX_DIR'] ?? ''}/`).href

const borrowed = (specifier: string): boolean => specifier === 'vitest' || specifier.startsWith('vitest/')

const vitestFrom = (location: string): string => nodeModule.createRequire(location).resolve('vitest/package.json')

if (typeof nodeModule.registerHooks === 'function') {
  nodeModule.registerHooks({
    resolve: (specifier, context, nextResolve) =>
      nextResolve(specifier, borrowed(specifier) ? { ...context, parentURL: sandbox } : context),
  })
} else if (vitestFrom(sandbox) !== vitestFrom(import.meta.url)) {
  throw new Error(
    `The vitest runner would run ${vitestFrom(import.meta.url)} instead of the project's ${
      vitestFrom(sandbox)
    }. This runtime has no module.registerHooks to redirect it; install Stryker and the runner in the project.`,
  )
}

await import(new URL('./worker.mjs', import.meta.url).href)
