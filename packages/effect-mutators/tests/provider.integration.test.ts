import { Instrument, Mutator } from '@systemfsoftware/stryker-js-instrumenter'
import { it } from '@systemfsoftware/vitest'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { fromTsConfig } from '../project.ts'
import { effectMutators } from '../provider.ts'

const fixture = (name: string) => fileURLToPath(new URL(name, import.meta.url))
const policies = [fixture('policies.ts'), fixture('ordinary.ts')]
const pipelines = [fixture('pipelines.ts')]
const resources = [fixture('resources.ts')]
const names = [...policies, ...pipelines]
const program = ts.createProgram([...names, ...resources], {
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.NodeNext,
  strict: true,
  skipLibCheck: true,
})
const provider = effectMutators(program)
const solution = fromTsConfig(fixture('solution/tsconfig.json'))
const options = (provider: typeof solution) => ({
  ignorers: [],
  excludedMutations: [],
  mutantSetPolicy: 'default',
  mutators: Mutator.selectMutators(Mutator.registryOf([provider], [provider]), []),
} satisfies Instrument.InstrumenterOptions)

function run(input = policies, selected = provider, suffix = '') {
  const files = input.map(name => ({
    name,
    content: program.getSourceFile(name)?.text + suffix,
    mutate: true,
  }))
  return Instrument.instrument(files, options(selected))
}

it('mutates typed policies and discarded effects without touching shadowed or ordinary code', function*({ expect }) {
  const { mutants } = yield* run()
  yield* expect(mutants.map(m => [m.mutatorName, m.replacement])).toEqual([
    ['effects/SkipEffect', 'void 0'],
    ['effects/FailFast', 'E.map(job, Result.succeed)'],
    ['effects/DisableRetry', "job.pipe(deadline('1 second'), E.catch(() => E.succeed(0)))"],
    ['effects/RemoveTimeout', 'job.pipe(E.retry({ times: 2 }), E.catch(() => E.succeed(0)))'],
    ['effects/RemoveRecovery', "job.pipe(E.retry({ times: 2 }), deadline('1 second'))"],
    ['effects/SkipFinalizer', 'job'],
    ['effects/DisableRetry', 'client'],
    ['effects/RemoveTimeout', 'pipe(job)'],
    ['effects/RemoveRecovery', 'job'],
    ['effects/SkipFinalizer', 'E.acquireRelease(job, () => E.void, { interruptible: true })'],
    ['effects/SkipFinalizer', 'E.acquireUseRelease(job, E.succeed, () => E.void)'],
    ['effects/DisableRetry', 'E.timeout(job, 10)'],
    ['effects/RemoveTimeout', 'job'],
  ])
})

it('recognizes namespace pipe calls and policies following a change of type', function*({ expect }) {
  const { mutants } = yield* run(pipelines)
  yield* expect(mutants.map(m => [m.mutatorName, m.replacement])).toEqual([
    ['effects/RemoveTimeout', 'Function.pipe(job)'],
    ['effects/DisableRetry', 'F.pipe(job)'],
    ['effects/RemoveTimeout', 'stream.pipe(Stream.runCollect)'],
    ['effects/DisableRetry', 'pipe(stream, Stream.runCollect)'],
  ])
})

it(
  'skips runtime disposal and changes how long a cache keeps a result, in a form that type-checks',
  function*({ expect }) {
    const { mutants } = yield* run(resources)
    const [name = ''] = resources
    const text = program.getSourceFile(name)?.text ?? ''
    const lines = text.split('\n')
    const at = ({ line, column }: { line: number; column: number }) =>
      lines.slice(0, line - 1).reduce((offset, current) => offset + current.length + 1, 0) + column - 1
    const errors = mutants.map(mutant => {
      const mutated = text.slice(0, at(mutant.location.start)) + mutant.replacement +
        text.slice(at(mutant.location.end))
      const host = ts.createCompilerHost(program.getCompilerOptions())
      const read = host.getSourceFile.bind(host)
      host.getSourceFile = (file, version, ...rest) =>
        file === name ? ts.createSourceFile(file, mutated, version) : read(file, version, ...rest)
      return ts.getPreEmitDiagnostics(ts.createProgram([name], program.getCompilerOptions(), host)).length
    })
    yield* expect({ mutants: mutants.map(m => [m.mutatorName, m.replacement]), errors }).toEqual({
      mutants: [
        ['effects/SkipFinalizer', 'Promise.resolve()'],
        ['effects/SkipFinalizer', 'Promise.resolve()'],
        [
          'effects/DisableCache',
          'Cache.make({ lookup: (key: string) => Effect.succeed(key), capacity: 1, timeToLive: 0 })',
        ],
        [
          'effects/CacheForever',
          'Cache.make({ lookup: (key: string) => Effect.succeed(key), capacity: 1, timeToLive: "Infinity" })',
        ],
        [
          'effects/DisableCache',
          'Cache.makeWith((key: string) => Effect.succeed(key), { capacity: 1, timeToLive: () => 0 })',
        ],
        [
          'effects/CacheForever',
          'Cache.makeWith((key: string) => Effect.succeed(key), { capacity: 1, timeToLive: () => "Infinity" })',
        ],
        [
          'effects/DisableCache',
          'Cache.make({ lookup: (key: string) => Effect.succeed(key), capacity: 1, timeToLive: 0 })',
        ],
      ],
      errors: [0, 0, 0, 0, 0, 0, 0],
    })
  },
)

it('loads each referenced project once from a solution with no files of its own', function*({ expect }) {
  const direct = yield* run(names)
  const referenced = yield* run(names, solution)
  yield* expect(referenced.mutants).toEqual(direct.mutants)
})

it('never pairs stale type evidence with changed input', function*({ expect }) {
  yield* expect((yield* run(names, provider, '\n')).mutants).toEqual([])
})
