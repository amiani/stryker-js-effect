import { Gherkin, Given, it, makeFeature, Then, When } from '@systemfsoftware/effect-gherkin-spec'
import { Engine } from '@systemfsoftware/stryker-js'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Path from 'effect/Path'

import {
  exitOf,
  jsProjectFiles,
  logFile,
  reportedSourcesOf,
  runCounted,
  scratchDirectory,
  statusesOf,
  writeFiles,
  writeProject,
} from './__fixtures__/cli-project.fixture.js'

const Feature = makeFeature({ it })

const MUTATED = 'src/math.js'

const UTF8_BOM = '\uFEFF'

const ORIGINAL = `${UTF8_BOM}function add(left, right) {
  return left + right;
}

module.exports = { add };
`

const snapshotDuringRun = (root: string, snapshot: string): string =>
  `import { cpSync, existsSync } from 'node:fs'
import { test } from 'vitest'
import '../src/math.js'

test('copies the project as the run sees it', () => {
  if (existsSync(${JSON.stringify(`${snapshot}/src`)})) return
  cpSync(${JSON.stringify(`${root}/.stryker-tmp`)}, ${JSON.stringify(`${snapshot}/.stryker-tmp`)}, { recursive: true })
  cpSync(${JSON.stringify(`${root}/src`)}, ${JSON.stringify(`${snapshot}/src`)}, { recursive: true })
})
`

const SHARED_SOURCES = Array.from({ length: 40 }, (_, index) => `shared${index}.js`)

const textKeepingBom = (bytes: Uint8Array): string => new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)

const project = Effect.gen(function*() {
  const log = yield* logFile
  const snapshot = yield* scratchDirectory
  const root = yield* writeProject(jsProjectFiles({ log, configExtras: '  inPlace: true,\n' }))
  yield* writeFiles(root, [
    [MUTATED, ORIGINAL],
    ['test/snapshot.test.mjs', snapshotDuringRun(root, snapshot)],
  ])
  return { log, root, snapshot }
})

const observedRun = Effect.scoped(Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const { log, root, snapshot } = yield* project
  const run = yield* runCounted({ root, log, args: ['run'] })
  const textAt = (...segments: ReadonlyArray<string>) => Effect.map(fs.readFile(path.join(...segments)), textKeepingBom)
  const backups = (yield* fs.readDirectory(path.join(snapshot, '.stryker-tmp')))
    .filter((entry) => entry.startsWith('backup-'))
  return {
    run,
    duringRun: yield* textAt(snapshot, MUTATED),
    backups: yield* Effect.forEach(backups, (backup) => textAt(snapshot, '.stryker-tmp', backup, MUTATED)),
    afterRun: yield* textAt(root, MUTATED),
    reported: (yield* reportedSourcesOf(root))[MUTATED],
  }
})).pipe(Effect.orDie)

const instrumentedAfterLinkedRun = Effect.scoped(Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const log = yield* logFile
  const root = yield* writeProject(
    jsProjectFiles({ log, configExtras: "  inPlace: true,\n  mutate: ['lib/**/*.js', 'src/**/*.js'],\n" }),
  )
  yield* writeFiles(root, SHARED_SOURCES.map((file) => [`lib/${file}`, ORIGINAL] as const))
  yield* fs.symlink(path.join(root, 'lib'), path.join(root, 'src', 'linked'))
  const run = yield* runCounted({ root, log, args: ['run', '--dryRunOnly'] })
  const after = yield* Effect.forEach(
    SHARED_SOURCES,
    (file) => Effect.map(fs.readFile(path.join(root, 'lib', file)), (bytes) => ({ file, text: textKeepingBom(bytes) })),
  )
  return { exit: exitOf(run), changed: after.filter(({ text }) => text !== ORIGINAL).map(({ file }) => file) }
})).pipe(Effect.orDie)

Feature('Mutating a project in place')
  .withLayer(Engine.nodePlatformLayer)
  .live('the built stryker binary overwrites and restores real files in a temporary directory')
  .body(({ scenario }) => {
    scenario(
      'An in-place run backs up the original source and puts it back byte for byte',
      Gherkin.Do.pipe(
        Given('the source of a mutated file')('original', () => Effect.succeed(ORIGINAL)),
        When('stryker runs in place, and one of the project tests copies what is on disk during the run')(
          'observed',
          () => observedRun,
        ),
        Then(
          'the file was instrumented during the run, while its backup, its report and the file afterwards hold the original',
        )(
          (s, expect) =>
            expect({
              exit: exitOf(s.observed.run),
              statuses: statusesOf(s.observed.run.scored),
              instrumentedDuringRun: s.observed.duringRun !== s.original,
              backups: s.observed.backups,
              afterRun: s.observed.afterRun,
              reported: s.observed.reported,
            }).toEqual({
              exit: 0,
              statuses: ['Killed', 'NoCoverage'],
              instrumentedDuringRun: true,
              backups: [s.original],
              afterRun: s.original,
              // The report holds the text the instrumenter parsed; a UTF-8 decoder drops the byte order mark.
              reported: s.original.slice(UTF8_BOM.length),
            }),
        ),
      ),
    )

    scenario(
      'An in-place run restores sources it reaches both directly and through a linked directory',
      Gherkin.Do.pipe(
        Given('the sources in a directory that the project also links into src')(
          'sources',
          () => Effect.succeed(SHARED_SOURCES),
        ),
        When('stryker runs in place over both paths')('outcome', () => instrumentedAfterLinkedRun),
        Then('every source is the original afterwards')((s, expect) =>
          expect(s.outcome).toEqual({ exit: 0, changed: [] })
        ),
      ),
    )
  })
