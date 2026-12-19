import { Gherkin, Given, it, makeFeature, Then, When } from '@systemfsoftware/effect-gherkin-spec'
import { Configuration, Engine, Plugin } from '@systemfsoftware/stryker-js'
import { strykerPlugins as vitestRunnerPlugins } from '@systemfsoftware/stryker-js-vitest-runner'
import * as Arr from 'effect/Array'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Option from 'effect/Option'
import * as Path from 'effect/Path'
import * as Scope from 'effect/Scope'

const Feature = makeFeature({ it })

const PACKAGE_ROOT = decodeURIComponent(new URL('..', import.meta.url).pathname)

const WITHOUT_REGISTER_HOOKS = new URL('./__fixtures__/without-register-hooks.mjs', import.meta.url).href

const PROJECT_FILES: Readonly<Record<string, string>> = {
  'package.json': '{\n  "name": "no-module-hooks-fixture",\n  "private": true,\n  "type": "module"\n}\n',
  'adds.spec.ts': "import { expect, test } from 'vitest'\n\ntest('adds', () => expect(1 + 2).toBe(3))\n",
}

const emptyProject = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'no-module-hooks-' }))
  yield* Effect.forEach(
    Object.entries(PROJECT_FILES),
    ([name, content]) => fs.writeFileString(path.join(root, name), content),
  )
  return root
}).pipe(Effect.orDie)

const projectSharingTheRunnersVitest = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* emptyProject
  yield* fs.symlink(path.join(PACKAGE_ROOT, 'node_modules'), path.join(root, 'node_modules'))
  return root
}).pipe(Effect.orDie)

const projectWithItsOwnVitest = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* emptyProject
  const vitest = path.join(root, 'node_modules', 'vitest')
  yield* fs.makeDirectory(vitest, { recursive: true })
  yield* fs.writeFileString(path.join(vitest, 'package.json'), '{ "name": "vitest", "version": "0.0.0" }\n')
  return root
}).pipe(Effect.orDie)

const dryRunIn = (
  project: Effect.Effect<string, never, FileSystem.FileSystem | Path.Path | Scope.Scope>,
  nodeArgs: readonly string[],
) =>
  Effect.scoped(Effect.gen(function*() {
    const root = yield* project
    const defaults = yield* Configuration.createDefaultOptions
    const runner = yield* Option.match(Arr.head(vitestRunnerPlugins), {
      onNone: () => Effect.die(new Error('the vitest runner plugin descriptor is missing')),
      onSome: Effect.succeed,
    })
    const context: Plugin.TestRunnerBuildContext = {
      options: { ...defaults, testRunner: { plugin: 'vitest', nodeArgs, options: { related: false } } },
      fileDescriptions: {},
      sandboxWorkingDirectory: root,
      idGenerator: { next: Effect.succeed(1) },
      retire: Effect.void,
      testFiles: [],
    }
    const worker = yield* Plugin.buildTestRunner(
      context,
      Plugin.makeChildProcessTestRunner({ ...context, workerEntrypoint: runner.workerEntry }),
    )
    const result = yield* worker.dryRun({ timeout: 60_000, coverageAnalysis: 'off', disableBail: true })
    return result.status === 'complete'
      ? result.tests.map((test) => ({ name: test.name, status: test.status }))
      : result
  }))

Feature('Starting the vitest runner on a runtime without module hooks')
  .withLayer(Engine.nodePlatformLayer)
  .live('the scenario starts a real vitest runner worker over a real project on disk')
  .body(({ scenario }) => {
    scenario(
      'A runner installed in the project runs its tests where node:module exports no registerHooks',
      Gherkin.Do.pipe(
        Given('a runtime whose node:module has no registerHooks export')(
          'nodeArgs',
          () => Effect.succeed(['--import', WITHOUT_REGISTER_HOOKS]),
        ),
        When('the dry run completes')('outcome', (s) => dryRunIn(projectSharingTheRunnersVitest, s.nodeArgs)),
        Then('the worker started and the project test passed')((s, expect) =>
          expect(s.outcome).toEqual([{ name: 'adds', status: 'success' }])
        ),
      ),
    )

    scenario(
      'A runner that would load another vitest than the project has refuses to start there',
      Gherkin.Do.pipe(
        Given('a runtime whose node:module has no registerHooks export')(
          'nodeArgs',
          () => Effect.succeed(['--import', WITHOUT_REGISTER_HOOKS]),
        ),
        When('the dry run is asked of a project with a vitest of its own')(
          'failure',
          (s) =>
            Effect.match(dryRunIn(projectWithItsOwnVitest, s.nodeArgs), {
              onFailure: (error) => error._tag,
              onSuccess: () => 'the dry run ran',
            }),
        ),
        Then('the worker exits instead of testing with the wrong vitest')((s, expect) =>
          expect(s.failure).toBe('ChildProcessCrashedError')
        ),
      ),
    )
  })
