import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import { Handle } from '@systemfsoftware/effect-cell-types'
import { SpanTaxonomy } from '@systemfsoftware/stryker-js-cli-contract'
import { offsetAt } from '@systemfsoftware/stryker-js-instrumenter'
import { Checker, type Options } from '@systemfsoftware/stryker-js-plugin-interface'
import * as Arr from 'effect/Array'
import * as Boolean from 'effect/Boolean'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import { dual } from 'effect/Function'
import * as HashMap from 'effect/HashMap'
import * as HashSet from 'effect/HashSet'
import * as Match from 'effect/Match'
import * as Option from 'effect/Option'
import * as Order from 'effect/Order'
import * as Path from 'effect/Path'
import * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner'
import * as Ref from 'effect/Ref'
import * as Result from 'effect/Result'
import * as S from 'effect/Schema'
import * as SynchronizedRef from 'effect/SynchronizedRef'
import type { Node, SourceFile } from 'typescript/unstable/ast'
import { SyntaxKind } from 'typescript/unstable/ast'
import {
  API,
  type Diagnostic,
  DiagnosticCategory,
  type Program,
  type Project,
  type Snapshot,
} from 'typescript/unstable/async'
import type { FileSystem as TSFileSystem } from 'typescript/unstable/fs'

import { admitImporterShortcut } from './admit-importer-shortcut.workflow.js'
import { captureAliasSpecifier } from './capture-alias-specifier.workflow.js'
import { type ImporterCheck, importerCheckOf, readsEditSites, TypescriptCheckerBlock } from './Checker.schema.js'
import {
  CaptureAliasSpecifierCommand,
  ConcludeSharedRoundCommand,
  DecideImporterShortcutCommand,
  GROUP_MUTANT_BOUND,
  GroupMutantsCommand,
  OverrideTsconfigOptionsCommand,
  ParseTsconfigTextCommand,
  PlanCheckRoundsCommand,
  PlanDiagnosticBatchesCommand,
  PlanResolutionCandidatesCommand,
  RequestAffectedFilesCommand,
  TraceAffectedFilesCommand,
} from './CheckerCommands.schema.js'
import {
  type DiagnosticDecoded,
  DiagnosticLine,
  type DiagnosticSeverity,
  type NodeDecodedShape,
} from './CheckMutants.schema.js'
import type { CheckRound, CheckRounds } from './CheckRound.schema.js'
import {
  classifyTce,
  ClassifyTceCommand,
  type TceCandidate,
  type TceClassification,
  type TceDecision,
} from './classify-tce.workflow.js'
import {
  type CompilerError,
  CompilerFailed,
  DuplicateMutantIds,
  InvalidCheckerOptions,
  UnsupportedTypeScriptVersionError,
} from './Compiler.schema.js'
import { concludeSharedRound } from './conclude-shared-round.workflow.js'
import { introducedErrors } from './diagnostic-baseline.js'
import { type EditSiteFacts, editSiteFactsOf, fileFactsOf, type Span } from './edit-site.schema.js'
import { groupMutants } from './group-mutants.workflow.js'
import { identifyProgram as identifyProgramWorkflow, IdentifyProgramCommand } from './identify-program.workflow.js'
import { type ImporterShortcutDecision, shortcutCountsOf, takesShortcut } from './ImporterShortcut.schema.js'
import { overrideTsconfigOptions } from './override-tsconfig-options.workflow.js'
import { parseTsconfigText } from './parse-tsconfig-text.workflow.js'
import { planCheckRounds } from './plan-check-rounds.workflow.js'
import { planDiagnosticBatches } from './plan-diagnostic-batches.workflow.js'
import { planResolutionCandidates } from './plan-resolution-candidates.workflow.js'
import { type ProgramFile } from './program-digest.schema.js'
import { requestAffectedFiles } from './request-affected-files.workflow.js'
import { resolvePackageExports, ResolvePackageExportsCommand } from './resolve-package-exports.workflow.js'
import { emitNormalized } from './tce-emit.js'
import { traceAffectedFiles } from './trace-affected-files.workflow.js'
import {
  getFile,
  make as makeTSFiles,
  mutateFile,
  resetFile,
  type ScriptFile,
  setOverrides,
  type TSFiles,
  tsFileSystem,
} from './ts-files.handle.js'
import {
  otherCompilersOf,
  PathAliasesSchema,
  type ReferenceGraph,
  type TsConfigCompilerOptions,
  type TsConfigDocument,
  TsConfigNotFoundError,
  TsConfigParseError,
} from './Tsconfig.schema.js'

export const TypeId = Symbol.for('@systemfsoftware/stryker-js-typescript-checker/TSCompiler')
export type TypeId = typeof TypeId

const normalizeFileName = (fileName: string) => fileName.replace(/\\/g, '/')

const findSourceMapRegex = /\/\/# sourceMappingURL=(.+)$/m

const getSourceMappingURL = (content: string) => findSourceMapRegex.exec(content)?.[1]

const isString = (value: unknown): value is string => typeof value === 'string'

const isNonEmptyString = (value: string | undefined): value is string => value !== undefined && value !== ''

const relativeSpecifierPattern = /^\.\.?\//

const CLEAN_SPECIFIER_PATTERN = /^["']|["']$/g

const ignoredGraphFileNamePattern = /\.d\.ts$|node_modules/

type FileNode = NodeDecodedShape

type GraphNodes = HashMap.HashMap<string, FileNode>

interface SourceFileEntry {
  readonly fileName: string
  readonly imports: HashSet.HashSet<string>
}

type SourceFiles = HashMap.HashMap<string, SourceFileEntry>

interface CompilerState {
  readonly baseline: HashMap.HashMap<string, readonly Diagnostic[]>
  readonly api: API | undefined
  readonly snapshot: Snapshot | undefined
  readonly sourceFiles: SourceFiles
  readonly nodes: GraphNodes
  readonly lastMutants: ReadonlyArray<Checker.CheckerMutantWire>
  readonly lastMutatedFileNames: ReadonlyArray<string>
  readonly allTSConfigFiles: HashSet.HashSet<string>
  readonly aliases: ReadonlyArray<PathAlias>
  readonly references: ReferenceGraph
  readonly tsconfigFile: string
}

interface CheckTally {
  readonly snapshotUpdates: number
  readonly resplices: number
  readonly tceBuilds: number
  readonly tceMs: number
}

const emptyTally: CheckTally = { snapshotUpdates: 0, resplices: 0, tceBuilds: 0, tceMs: 0 }

interface TSCompilerRuntime {
  readonly options: Options.StrykerOptions
  readonly host: FileSystem.FileSystem
  readonly pathService: Path.Path
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly files: TSFiles
  readonly sourceFileSystem: TSFileSystem
  readonly state: SynchronizedRef.SynchronizedRef<CompilerState>
  readonly tally: Ref.Ref<CheckTally>
}

const TSCompiler = Handle.make<object, TSCompilerRuntime>()(TypeId)

export type TSCompiler = Handle.Of<typeof TSCompiler>

export const isTSCompiler = TSCompiler.is

const runtimeOf = (self: TSCompiler): TSCompilerRuntime => TSCompiler.slot(self)

export const decided = <A>(result: Result.Result<A, never>): A =>
  Result.match(result, { onFailure: (refused) => refused, onSuccess: (decision) => decision })

export const make: {
  (
    options: Options.StrykerOptions,
    services: {
      readonly host: FileSystem.FileSystem
      readonly pathService: Path.Path
      readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
    },
  ): Effect.Effect<TSCompiler>
  (
    services: {
      readonly host: FileSystem.FileSystem
      readonly pathService: Path.Path
      readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
    },
  ): (options: Options.StrykerOptions) => Effect.Effect<TSCompiler>
} = dual(
  2,
  Effect.fn(SpanTaxonomy.Spans.typescriptCheckerCompilerMake.name)(function*(
    options: Options.StrykerOptions,
    services: {
      readonly host: FileSystem.FileSystem
      readonly pathService: Path.Path
      readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
    },
  ) {
    const files = makeTSFiles(services.host)
    const tsconfigFile = normalizeFileName(options.tsconfigFile)
    const state = yield* SynchronizedRef.make<CompilerState>({
      baseline: HashMap.empty(),
      api: undefined,
      snapshot: undefined,
      sourceFiles: HashMap.empty(),
      nodes: HashMap.empty(),
      lastMutants: [],
      lastMutatedFileNames: [],
      aliases: [],
      references: {},
      allTSConfigFiles: HashSet.fromIterable([tsconfigFile]),
      tsconfigFile,
    })
    const tally = yield* Ref.make(emptyTally)
    return TSCompiler.make({}, {
      options,
      host: services.host,
      pathService: services.pathService,
      spawner: services.spawner,
      files,
      sourceFileSystem: tsFileSystem(files),
      state,
      tally,
    })
  }),
)

interface TypeScriptVersion {
  readonly major: number
  readonly minor: number
  readonly patch: number
}

const minimumTypeScriptVersion: TypeScriptVersion = { major: 7, minor: 0, patch: 0 }

const versionComponent = (parts: readonly string[], index: number) => Number.parseInt(parts[index] ?? '0', 10)

const splitVersion = (version: string): TypeScriptVersion => {
  const parts = version.replace(/[-+][\s\S]*$/, '').split('.')
  return {
    major: versionComponent(parts, 0),
    minor: versionComponent(parts, 1),
    patch: versionComponent(parts, 2),
  }
}

const isNewerOrSame = (left: TypeScriptVersion, right: TypeScriptVersion) => {
  const differences = [left.major - right.major, left.minor - right.minor, left.patch - right.patch]
  return (differences.find((difference) => difference !== 0) ?? 0) >= 0
}

const isSupportedTypeScriptVersion = (version: string) => {
  const parsed = splitVersion(version)
  const numeric = [parsed.major, parsed.minor, parsed.patch].every((part) => !Number.isNaN(part))
  return numeric && isNewerOrSame(parsed, minimumTypeScriptVersion)
}

const readPackageVersion = Effect.fnUntraced(function*(rt: TSCompilerRuntime, packageUrl: URL | string) {
  const packagePath = yield* rt.pathService.fromFileUrl(new URL(packageUrl)).pipe(Effect.orElseSucceed(() => ''))
  const text = yield* rt.host.readFileString(packagePath).pipe(Effect.orElseSucceed(() => ''))
  return Result.match(S.decodeResult(S.fromJsonString(S.Struct({ version: S.String })))(text), {
    onFailure: () => '',
    onSuccess: (pkg) => pkg.version,
  })
})

const readTypescriptVersion = (rt: TSCompilerRuntime) =>
  readPackageVersion(rt, import.meta.resolve('typescript/package.json'))

const readCheckerVersion = (rt: TSCompilerRuntime) =>
  readPackageVersion(rt, new URL('../package.json', import.meta.url))

type JsonValue = S.Schema.Type<typeof S.Json>

const isNonNullObjectOf = (value: JsonValue): boolean => typeof value === 'object' && value !== null

const isJsonObject = (value: JsonValue): value is Record<string, JsonValue> =>
  isNonNullObjectOf(value) && !Array.isArray(value)

const isJsonArray = (value: JsonValue): value is ReadonlyArray<JsonValue> =>
  typeof value === 'object' && Array.isArray(value)

const canonicalEntriesOf = (object: Record<string, JsonValue>): string =>
  Arr.map(
    Arr.sort(Object.keys(object), Order.String),
    (key) => `${JSON.stringify(key)}:${canonicalJsonOf(object[key] ?? null)}`,
  ).join(',')

const canonicalObjectOf = (value: JsonValue): string =>
  Option.match(Option.liftPredicate(value, isJsonObject), {
    onNone: () => JSON.stringify(value),
    onSome: (object) => `{${canonicalEntriesOf(object)}}`,
  })

const canonicalJsonOf = (value: JsonValue): string =>
  Option.match(Option.liftPredicate(value, isJsonArray), {
    onNone: () => canonicalObjectOf(value),
    onSome: (array) => `[${Arr.map(array, canonicalJsonOf).join(',')}]`,
  })

const checkerBlockOf = (options: Options.StrykerOptions) =>
  Option.getOrElse(Option.fromUndefinedOr(options.checkers[0]?.options), () => options['typescriptChecker'])

const checkerOptionsJsonOf = (options: Options.StrykerOptions): Effect.Effect<string, CompilerError> =>
  Option.match(Option.fromUndefinedOr(checkerBlockOf(options)), {
    onNone: () => Effect.succeed('{}'),
    onSome: (configured) =>
      Result.match(S.decodeUnknownResult(S.Json)(configured), {
        onFailure: () =>
          Effect.fail(CompilerFailed.make({ reason: 'program-digest-unavailable', subject: 'checker options' })),
        onSuccess: (value) => Effect.succeed(canonicalJsonOf(value)),
      }),
  })

const DIGEST_READ_CONCURRENCY = 32

const readProgramFiles = (
  rt: TSCompilerRuntime,
  root: string,
  fileNames: readonly string[],
): Effect.Effect<readonly ProgramFile[], CompilerError> =>
  Effect.forEach(
    fileNames,
    (fileName): Effect.Effect<ProgramFile, CompilerError> =>
      Effect.map(
        Effect.mapError(
          rt.host.readFileString(fileName),
          () => CompilerFailed.make({ reason: 'program-digest-unavailable', subject: fileName }),
        ),
        (content): ProgramFile => ({
          fileName: normalizeFileName(rt.pathService.relative(root, fileName)),
          digest: sha256HexOf(content),
        }),
      ),
    { concurrency: DIGEST_READ_CONCURRENCY },
  )

const sortedSourceFileNamesOf = (programs: ReadonlyArray<Program>): Effect.Effect<readonly string[]> =>
  Effect.map(
    Effect.forEach(programs, (program) => Effect.promise(() => program.getSourceFileNames())),
    (perProgram) => Arr.sort(Arr.dedupe(Arr.map(Arr.flatten(perProgram), normalizeFileName)), Order.String),
  )

const sha256HexOf = (content: string): string => bytesToHex(sha256(utf8ToBytes(content)))

const decidedProgramIdentity = (
  command: IdentifyProgramCommand,
): Effect.Effect<Checker.ProgramDigest, CompilerError> => {
  const identity = decided(identifyProgramWorkflow(command))
  return Match.value(identity).pipe(
    Match.tag('ProgramIdentified', ({ key }) => Effect.succeed(Checker.ProgramDigest.make(sha256HexOf(key)))),
    Match.tag(
      'ProgramUnidentified',
      ({ reason }) => Effect.fail(CompilerFailed.make({ reason: 'program-digest-unavailable', subject: reason })),
    ),
    Match.exhaustive,
  )
}

export const programDigest = Effect.fn(SpanTaxonomy.Spans.typescriptCheckerCompilerProgramDigest.name)(function*(
  self: TSCompiler,
): Effect.fn.Return<Checker.ProgramDigest, CompilerError> {
  const rt = runtimeOf(self)
  const programs = yield* programsOf(rt)
  const state = yield* SynchronizedRef.get(rt.state)
  const typescriptVersion = yield* readTypescriptVersion(rt)
  const checkerVersion = yield* readCheckerVersion(rt)
  yield* Boolean.match(Boolean.or(typescriptVersion === '', checkerVersion === ''), {
    onTrue: () =>
      Effect.fail(CompilerFailed.make({ reason: 'program-digest-unavailable', subject: 'toolchain version' })),
    onFalse: () => Effect.void,
  })
  const checkerOptionsJson = yield* checkerOptionsJsonOf(rt.options)
  const root = rt.pathService.dirname(state.tsconfigFile)
  const sourceFiles = yield* readProgramFiles(rt, root, yield* sortedSourceFileNamesOf(programs))
  const tsconfigs = yield* readProgramFiles(
    rt,
    root,
    yield* tsConfigChainOf(rt, Arr.sort(Arr.fromIterable(state.allTSConfigFiles), Order.String)),
  )
  return yield* decidedProgramIdentity(
    IdentifyProgramCommand.make({ typescriptVersion, checkerVersion, checkerOptionsJson, sourceFiles, tsconfigs }),
  )
})

const guardTypescriptVersion = (rt: TSCompilerRuntime): Effect.Effect<void, UnsupportedTypeScriptVersionError> =>
  Effect.flatMap(
    readTypescriptVersion(rt),
    (version) =>
      Boolean.match(isSupportedTypeScriptVersion(version), {
        onFalse: () => Effect.fail(UnsupportedTypeScriptVersionError.make({ version })),
        onTrue: () => Effect.void,
      }),
  )

const parseTsConfig = (
  fileName: string,
  jsonText: string,
): Result.Result<TsConfigDocument, TsConfigParseError> =>
  parseTsconfigText(ParseTsconfigTextCommand.make({ text: jsonText })).pipe(
    decided,
    Match.value,
    Match.tag('TsconfigParsed', ({ document }) => Result.succeed(document)),
    Match.tag('TsconfigRefused', ({ reason }) => Result.fail(TsConfigParseError.make({ file: fileName, reason }))),
    Match.exhaustive,
  )

const tsconfigDeclaresReferences = (fileName: string, jsonText: string) =>
  Result.match(parseTsConfig(fileName, jsonText), {
    onFailure: () => false,
    onSuccess: (config) => config['references'] !== undefined,
  })

const overrideTextOf = (document: OverrideTsconfigOptionsCommand['document'], buildMode: boolean): string =>
  decided(overrideTsconfigOptions(OverrideTsconfigOptionsCommand.make({ document, buildMode }))).text

const tsConfigReferencesOf = (config: TsConfigDocument): ReadonlyArray<{ readonly path: string }> =>
  Option.getOrElse(Option.fromUndefinedOr(config.references), (): ReadonlyArray<{ readonly path: string }> => [])

const referencedProjectsOf = (
  rt: TSCompilerRuntime,
  config: TsConfigDocument,
  fromDirName: string,
): ReadonlyArray<string> =>
  Arr.map(tsConfigReferencesOf(config), (reference) => {
    const resolved = rt.pathService.resolve(fromDirName, reference.path)
    return normalizeFileName(
      Boolean.match(rt.pathService.basename(resolved).endsWith('.json'), {
        onTrue: () => resolved,
        onFalse: () => rt.pathService.join(resolved, 'tsconfig.json'),
      }),
    )
  })

const TS_CONFIG_JSON_EXTENSION = '.json'

const NODE_MODULES_DIRECTORY = 'node_modules'

const tsConfigExtendsOf = (config: TsConfigDocument): ReadonlyArray<string> =>
  Option.match(Option.fromUndefinedOr(config['extends']), {
    onNone: (): ReadonlyArray<string> => [],
    onSome: (declared) => (typeof declared === 'string' ? [declared] : [...declared]),
  })

const ancestorDirectoriesOf = (pathService: Path.Path, from: string): ReadonlyArray<string> => {
  const directories: Array<string> = [from]
  let current = from
  let parent = pathService.dirname(current)
  while (parent !== current) {
    directories.push(parent)
    current = parent
    parent = pathService.dirname(current)
  }
  return directories
}

const isRelativeSpecifier = (specifier: string): boolean => specifier.startsWith('./') || specifier.startsWith('../')

const withJsonExtension = (base: string): ReadonlyArray<string> =>
  base.endsWith(TS_CONFIG_JSON_EXTENSION) ? [base] : [base, `${base}${TS_CONFIG_JSON_EXTENSION}`]

interface PackageSpecifier {
  readonly packageName: string
  readonly subpath: string
}

const SCOPE_SEGMENT_COUNT = 2

const packageNameLengthOf = (specifier: string): number =>
  Boolean.match(specifier.startsWith('@'), { onTrue: () => SCOPE_SEGMENT_COUNT, onFalse: () => 1 })

const subpathOf = (rest: string): string =>
  Boolean.match(rest === '', { onTrue: () => '.', onFalse: () => `./${rest}` })

const packageSpecifierOf = (specifier: string): Option.Option<PackageSpecifier> => {
  const segments = specifier.split('/')
  const nameLength = packageNameLengthOf(specifier)
  const packageName = segments.slice(0, nameLength).join('/')
  const rest = segments.slice(nameLength).join('/')
  return Option.map(
    Option.liftPredicate(packageName, (name) => name !== ''),
    (name) => ({ packageName: name, subpath: subpathOf(rest) }),
  )
}

const ABSENT_EXPORTS: ReadonlyArray<JsonValue> = [null, false, '']

const declaresExports = (value: JsonValue): boolean => !ABSENT_EXPORTS.includes(value)

interface PackageManifest {
  readonly exports?: JsonValue | undefined
  readonly tsconfig?: JsonValue | undefined
}

const readPackageManifestOf = (
  rt: TSCompilerRuntime,
  packageDirectory: string,
): Effect.Effect<Option.Option<PackageManifest>, never> =>
  rt.host.readFileString(normalizeFileName(rt.pathService.join(packageDirectory, 'package.json'))).pipe(
    Effect.orElseSucceed(() => ''),
    Effect.map(
      S.decodeOption(S.fromJsonString(S.Struct({ exports: S.optional(S.Json), tsconfig: S.optional(S.Json) }))),
    ),
  )

const readPackageExportsOf = (
  rt: TSCompilerRuntime,
  directory: string,
  packageName: string,
): Effect.Effect<Option.Option<JsonValue>, never> =>
  Effect.map(
    readPackageManifestOf(rt, rt.pathService.join(directory, NODE_MODULES_DIRECTORY, packageName)),
    Option.flatMap((manifest) => Option.filter(Option.fromUndefinedOr(manifest.exports), declaresExports)),
  )

const readTsconfigFieldOf = (rt: TSCompilerRuntime, packageDirectory: string): Effect.Effect<Option.Option<string>> =>
  Effect.map(
    readPackageManifestOf(rt, packageDirectory),
    Option.flatMap((manifest) => Option.filter(Option.liftPredicate(manifest.tsconfig, isString), isNonEmptyString)),
  )

const fileCandidatesOf = (fileName: string): ReadonlyArray<string> => [
  ...Arr.filter([fileName], (candidate) => candidate.endsWith(TS_CONFIG_JSON_EXTENSION)),
  `${fileName}${TS_CONFIG_JSON_EXTENSION}`,
]

const directoryConfigOf = (pathService: Path.Path, directory: string): string =>
  normalizeFileName(pathService.join(directory, 'tsconfig.json'))

const legacyAncestorCandidatesOf = (
  rt: TSCompilerRuntime,
  directory: string,
  specifier: string,
): Effect.Effect<AncestorCandidates, never> => {
  const target = normalizeFileName(rt.pathService.join(directory, NODE_MODULES_DIRECTORY, specifier))
  return Effect.map(readTsconfigFieldOf(rt, target), (field) => ({
    candidates: [
      ...fileCandidatesOf(target),
      ...Option.match(field, {
        onNone: (): ReadonlyArray<string> => [],
        onSome: (named) => {
          const fieldTarget = normalizeFileName(rt.pathService.join(target, named))
          return [...fileCandidatesOf(fieldTarget), directoryConfigOf(rt.pathService, fieldTarget)]
        },
      }),
      directoryConfigOf(rt.pathService, target),
    ],
    stops: false,
  }))
}

interface AncestorCandidates {
  readonly candidates: ReadonlyArray<string>
  readonly stops: boolean
}

const exportsCandidatesOf = (
  pathService: Path.Path,
  directory: string,
  spec: PackageSpecifier,
  exportsValue: JsonValue,
): AncestorCandidates =>
  Match.value(
    resolvePackageExports(ResolvePackageExportsCommand.make({ exports: exportsValue, subpath: spec.subpath })).pipe(
      decided,
    ),
  ).pipe(
    Match.tag('PackageExportsResolved', ({ targets, terminal }) => ({
      candidates: Arr.map(targets, (target) =>
        normalizeFileName(pathService.join(directory, NODE_MODULES_DIRECTORY, spec.packageName, target))),
      stops: terminal,
    })),
    Match.tag('PackageExportsExcluded', (): AncestorCandidates => ({ candidates: [], stops: true })),
    Match.tag('PackageExportsUnresolved', (): AncestorCandidates => ({ candidates: [], stops: false })),
    Match.exhaustive,
  )

const bareAncestorCandidatesOf = (
  rt: TSCompilerRuntime,
  directory: string,
  specifier: string,
  maybeSpec: Option.Option<PackageSpecifier>,
): Effect.Effect<AncestorCandidates, never> =>
  Option.match(maybeSpec, {
    onNone: () => legacyAncestorCandidatesOf(rt, directory, specifier),
    onSome: (spec) =>
      readPackageExportsOf(rt, directory, spec.packageName).pipe(
        Effect.flatMap((maybeExports) =>
          Option.match(maybeExports, {
            onNone: () => legacyAncestorCandidatesOf(rt, directory, specifier),
            onSome: (exportsValue) =>
              Effect.succeed(exportsCandidatesOf(rt.pathService, directory, spec, exportsValue)),
          })
        ),
      ),
  })

const throughFirstStopOf = (ancestors: ReadonlyArray<AncestorCandidates>): ReadonlyArray<string> =>
  Arr.flatMap(
    Option.match(Arr.findFirstIndex(ancestors, (ancestor) => ancestor.stops), {
      onNone: () => ancestors,
      onSome: (index) => Arr.take(ancestors, index + 1),
    }),
    (ancestor) => ancestor.candidates,
  )

const tsConfigExtendsCandidatesOf = (
  rt: TSCompilerRuntime,
  fromDirName: string,
  specifier: string,
): Effect.Effect<ReadonlyArray<string>, never> =>
  Boolean.match(rt.pathService.isAbsolute(specifier) || isRelativeSpecifier(specifier), {
    onTrue: () => Effect.succeed(withJsonExtension(normalizeFileName(rt.pathService.resolve(fromDirName, specifier)))),
    onFalse: () => {
      const maybeSpec = packageSpecifierOf(specifier)
      return Effect.map(
        Effect.forEach(
          ancestorDirectoriesOf(rt.pathService, fromDirName),
          (directory) => bareAncestorCandidatesOf(rt, directory, specifier, maybeSpec),
        ),
        throughFirstStopOf,
      )
    },
  })

const isFileOf = (rt: TSCompilerRuntime, fileName: string): Effect.Effect<boolean> =>
  rt.host.stat(fileName).pipe(
    Effect.map((info) => info.type === 'File'),
    Effect.orElseSucceed(() => false),
  )

const firstExistingOf = (
  rt: TSCompilerRuntime,
  candidates: ReadonlyArray<string>,
): Effect.Effect<Option.Option<string>, never> =>
  Option.match(Arr.head(candidates), {
    onNone: () => Effect.succeedNone,
    onSome: (candidate) =>
      Effect.flatMap(isFileOf(rt, candidate), (present) =>
        Boolean.match(present, {
          onTrue: () => Effect.succeedSome(candidate),
          onFalse: () => firstExistingOf(rt, Arr.drop(candidates, 1)),
        })),
  })

const resolveTsConfigExtends = (
  rt: TSCompilerRuntime,
  fromDirName: string,
  specifier: string,
): Effect.Effect<string, CompilerError> =>
  Effect.flatMap(
    tsConfigExtendsCandidatesOf(rt, fromDirName, specifier),
    (candidates) =>
      Effect.flatMap(
        firstExistingOf(rt, candidates),
        (found) =>
          Effect.fromOption(found, () =>
            CompilerFailed.make({
              reason: 'program-digest-unavailable',
              subject: `tsconfig extends "${specifier}"`,
            })),
      ),
  )

const extendedConfigsOf = (
  rt: TSCompilerRuntime,
  fileName: string,
): Effect.Effect<ReadonlyArray<string>, CompilerError> =>
  Effect.flatMap(
    readTsConfigText(rt, HashMap.empty(), fileName),
    (jsonText) =>
      Result.match(parseTsConfig(fileName, jsonText), {
        onFailure: (failure) => Effect.fail(failure),
        onSuccess: (config) =>
          Effect.forEach(
            tsConfigExtendsOf(config),
            (specifier) => resolveTsConfigExtends(rt, rt.pathService.dirname(fileName), specifier),
          ),
      }),
  )

const visitTsConfigChain = (
  rt: TSCompilerRuntime,
  pending: ReadonlyArray<string>,
  visited: HashSet.HashSet<string>,
  chain: ReadonlyArray<string>,
): Effect.Effect<ReadonlyArray<string>, CompilerError> =>
  Option.match(Arr.head(pending), {
    onNone: () => Effect.succeed(chain),
    onSome: (fileName) =>
      Boolean.match(HashSet.has(visited, fileName), {
        onTrue: () => visitTsConfigChain(rt, Arr.drop(pending, 1), visited, chain),
        onFalse: () =>
          Effect.flatMap(extendedConfigsOf(rt, fileName), (extended) =>
            visitTsConfigChain(rt, [...Arr.drop(pending, 1), ...extended], HashSet.add(visited, fileName), [
              ...chain,
              fileName,
            ])),
      }),
  })

const tsConfigChainOf = (
  rt: TSCompilerRuntime,
  seeds: ReadonlyArray<string>,
): Effect.Effect<ReadonlyArray<string>, CompilerError> => visitTsConfigChain(rt, seeds, HashSet.empty(), [])

interface TsConfigWalk {
  readonly overrides: HashMap.HashMap<string, string>
  readonly files: HashSet.HashSet<string>
  readonly processed: HashSet.HashSet<string>
  readonly aliases: ReadonlyArray<PathAlias>
  readonly references: ReferenceGraph
}

const compilerOptionsOf = (config: TsConfigDocument): TsConfigCompilerOptions =>
  Option.getOrElse(Option.fromUndefinedOr(config.compilerOptions), (): TsConfigCompilerOptions => ({}))

const aliasEntriesOf = (
  compilerOptions: TsConfigCompilerOptions,
): ReadonlyArray<readonly [string, ReadonlyArray<string>]> =>
  Object.entries(
    Option.getOrElse(
      S.decodeUnknownOption(PathAliasesSchema)(compilerOptions['paths']),
      (): S.Schema.Type<typeof PathAliasesSchema> => ({}),
    ),
  )

const pathAliasesOf = (
  pathService: Path.Path,
  fileName: string,
  config: TsConfigDocument,
): ReadonlyArray<PathAlias> =>
  aliasEntriesOf(compilerOptionsOf(config)).map(([pattern, targets]): PathAlias => ({
    pattern,
    targets,
    baseDir: pathService.dirname(fileName),
  }))

const recordTsConfig = (
  rt: TSCompilerRuntime,
  buildMode: boolean,
  walk: TsConfigWalk,
  fileName: string,
  jsonText: string,
): TsConfigWalk =>
  Result.match(parseTsConfig(fileName, jsonText), {
    onFailure: () => ({ ...walk, overrides: HashMap.set(walk.overrides, fileName, jsonText) }),
    onSuccess: (config) => {
      const referenced = referencedProjectsOf(rt, config, rt.pathService.dirname(fileName))
      return {
        overrides: HashMap.set(walk.overrides, fileName, overrideTextOf(config, buildMode)),
        aliases: [...walk.aliases, ...pathAliasesOf(rt.pathService, fileName, config)],
        references: { ...walk.references, [fileName]: referenced },
        files: Arr.reduce(referenced, walk.files, (files, project) => HashSet.add(files, normalizeFileName(project))),
        processed: walk.processed,
      }
    },
  })

const enqueueUnseen = (walk: TsConfigWalk, pending: ReadonlyArray<string>): ReadonlyArray<string> =>
  Arr.reduce(
    Arr.fromIterable(walk.files),
    pending,
    (queued, fileName) =>
      Boolean.match(
        HashSet.has(walk.processed, fileName) || queued.includes(fileName),
        { onTrue: () => queued, onFalse: () => [...queued, fileName] },
      ),
  )

const readTsConfigText = (
  rt: TSCompilerRuntime,
  preRead: HashMap.HashMap<string, string>,
  fileName: string,
): Effect.Effect<string, TsConfigNotFoundError> =>
  Option.match(HashMap.get(preRead, fileName), {
    onNone: () =>
      rt.host.readFileString(fileName).pipe(Effect.mapError(() => TsConfigNotFoundError.make({ file: fileName }))),
    onSome: (jsonText) => Effect.succeed(jsonText),
  })

const walkTsConfigs = (
  rt: TSCompilerRuntime,
  buildMode: boolean,
  walk: TsConfigWalk,
  pending: ReadonlyArray<string>,
  preRead: HashMap.HashMap<string, string>,
): Effect.Effect<TsConfigWalk, CompilerError> =>
  Option.match(Option.filter(Arr.head(pending), (fileName) => !HashSet.has(walk.processed, fileName)), {
    onNone: () => Effect.succeed(walk),
    onSome: (fileName) =>
      Effect.flatMap(readTsConfigText(rt, preRead, fileName), (jsonText) => {
        const recorded = recordTsConfig(
          rt,
          buildMode,
          { ...walk, processed: HashSet.add(walk.processed, fileName) },
          fileName,
          jsonText,
        )
        return walkTsConfigs(rt, buildMode, recorded, enqueueUnseen(recorded, pending.slice(1)), preRead)
      }),
  })

const snapshotOf = (state: CompilerState) =>
  Effect.fromOption(Option.fromUndefinedOr(state.snapshot), () => CompilerFailed.make({ reason: 'not-initialized' }))

const projectsOf = (rt: TSCompilerRuntime): Effect.Effect<ReadonlyArray<Project>, CompilerFailed> =>
  Effect.flatMap(SynchronizedRef.get(rt.state), (state) =>
    Effect.flatMap(snapshotOf(state), (snapshot) => {
      const projects = snapshot.getProjects()
      return Boolean.match(projects.length === 0, {
        onTrue: () => Effect.fail(CompilerFailed.make({ reason: 'no-projects', subject: state.tsconfigFile })),
        onFalse: () => Effect.succeed(projects),
      })
    }))

const programsOf = (rt: TSCompilerRuntime): Effect.Effect<ReadonlyArray<Program>, CompilerFailed> =>
  Effect.map(projectsOf(rt), (projects) => Arr.map(projects, (project) => project.program))

const resolveFileName = (rt: TSCompilerRuntime, fileName: string) => normalizeFileName(rt.pathService.resolve(fileName))

const nodeSpanOf = (node: Node): { readonly start: number; readonly end: number } => ({
  start: node.getStart(node.getSourceFile()),
  end: node.end,
})

const childrenOf = (node: Node): ReadonlyArray<Node> => {
  const children: Array<Node> = []
  node.forEachChild((child) => {
    children.push(child)
  })
  return children
}

const spanEqualsOf = (node: Node, start: number, end: number): boolean => {
  const span = nodeSpanOf(node)
  return span.start === start && span.end === end
}

const spanContainsOf = (node: Node, start: number, end: number): boolean => {
  const span = nodeSpanOf(node)
  return span.start <= start && end <= span.end
}

const hasSpanOf = (node: Node, start: number, end: number): boolean => {
  if (spanEqualsOf(node, start, end)) return true
  return Arr.some(
    childrenOf(node),
    (child) => Boolean.and(spanContainsOf(child, start, end), hasSpanOf(child, start, end)),
  )
}

const parseHeldOf = (sourceFile: SourceFile, file: ScriptFile, mutant: Checker.CheckerMutantWire): boolean =>
  Option.match(offsetAt(file.lineStarts, mutant.location.start), {
    onNone: () => true,
    onSome: (start) => hasSpanOf(sourceFile, start, start + mutant.replacement.length),
  })

const currentSourceFileOf = (
  rt: TSCompilerRuntime,
  fileName: string,
): Effect.Effect<Option.Option<SourceFile>, CompilerFailed> =>
  Effect.flatMap(
    projectsOf(rt),
    (projects) =>
      Effect.map(projectOfFile(projects, fileName), (owned) => Option.map(owned, (found) => found.sourceFile)),
  )

interface EditTree {
  readonly sourceFile: SourceFile
  readonly syntaxErrors: boolean
}

const editTreeOf = (rt: TSCompilerRuntime, fileName: string): Effect.Effect<Option.Option<EditTree>, CompilerFailed> =>
  Effect.flatMap(
    projectsOf(rt),
    (projects) =>
      Effect.flatMap(projectOfFile(projects, fileName), (owned) =>
        Option.match(owned, {
          onNone: () => Effect.succeedNone,
          onSome: (found) =>
            Effect.asSome(Effect.map(
              Effect.promise(() => found.project.program.getSyntacticDiagnostics(fileName)),
              (diagnostics): EditTree => ({
                sourceFile: found.sourceFile,
                syntaxErrors: errorDiagnosticsOf(diagnostics).length > 0,
              }),
            )),
        })),
  )

const parseHeldAfterSpliceOf = (
  rt: TSCompilerRuntime,
  file: Option.Option<ScriptFile>,
  mutant: Checker.CheckerMutantWire,
  fileName: string,
): Effect.Effect<boolean, CompilerFailed> =>
  Effect.gen(function*() {
    const sourceFile = yield* currentSourceFileOf(rt, fileName)
    return Option.match(Option.all([file, sourceFile]), {
      onNone: () => true,
      onSome: ([spliced, mutated]) => parseHeldOf(mutated, spliced, mutant),
    })
  })

const parenthesizedSpliceOf = (
  rt: TSCompilerRuntime,
  mutant: Checker.CheckerMutantWire,
  fileName: string,
  changedFiles: ReadonlyArray<string>,
): Effect.Effect<void, CompilerFailed> =>
  Effect.flatMap(applyMutant(rt, mutant, '(' + mutant.replacement + ')'), () =>
    Effect.andThen(
      Ref.update(rt.tally, (tally) => ({ ...tally, resplices: tally.resplices + 1 })),
      refreshSnapshot(rt, changedFiles),
    ))

const applyMutant = (
  rt: TSCompilerRuntime,
  mutant: Checker.CheckerMutantWire,
  replacement: string,
): Effect.Effect<void, CompilerFailed> =>
  Effect.flatMap(getFile(rt.files, resolveFileName(rt, mutant.fileName)), (file) =>
    Effect.flatMap(
      Effect.fromOption(file, () => CompilerFailed.make({ reason: 'file-not-in-project', subject: mutant.fileName })),
      () =>
        Effect.mapError(
          mutateFile(rt.files, resolveFileName(rt, mutant.fileName), { location: mutant.location, replacement }),
          (error) =>
            Match.value(error).pipe(
              Match.tag('HybridFileNotFoundError', () =>
                CompilerFailed.make({ reason: 'file-not-in-project', subject: mutant.fileName })),
              Match.tag('HybridMutantOutsideFileError', () =>
                CompilerFailed.make({ reason: 'mutant-outside-file', subject: mutant.fileName })),
              Match.exhaustive,
            ),
        ),
    ))

const resetMutatedFiles = (rt: TSCompilerRuntime, mutants: readonly Checker.CheckerMutantWire[]) =>
  Effect.forEach(mutants, (mutant) => resetFile(rt.files, resolveFileName(rt, mutant.fileName)), { discard: true })

interface InitializedCompilerState extends CompilerState {
  readonly api: API
  readonly snapshot: Snapshot
}

const hasOpenSnapshot = (state: CompilerState): state is InitializedCompilerState =>
  state.api !== undefined && state.snapshot !== undefined

const updateSnapshot = Effect.fnUntraced(function*(
  rt: TSCompilerRuntime,
  initialized: InitializedCompilerState,
  changedFiles: ReadonlyArray<string>,
) {
  const next = yield* Effect.promise(() =>
    initialized.api.updateSnapshot({
      openProjects: Array.from(initialized.allTSConfigFiles),
      fileChanges: { changed: [...changedFiles] },
    })
  )
  yield* Effect.promise(() => initialized.snapshot.dispose())
  yield* SynchronizedRef.update(rt.state, (prev) => ({ ...prev, snapshot: next }))
  yield* Ref.update(rt.tally, (tally) => ({ ...tally, snapshotUpdates: tally.snapshotUpdates + 1 }))
})

const refreshSnapshot = (rt: TSCompilerRuntime, changedFiles: ReadonlyArray<string>): Effect.Effect<void> =>
  Effect.flatMap(
    SynchronizedRef.get(rt.state),
    (current) =>
      Option.match(Option.liftPredicate(current, hasOpenSnapshot), {
        onNone: () => Effect.void,
        onSome: (initialized) => updateSnapshot(rt, initialized, changedFiles),
      }),
  )

const annotateDiagnosticSample = (diagnostics: readonly DiagnosticDecoded[]): Effect.Effect<void> =>
  Boolean.match(diagnostics.length === 0, {
    onTrue: () => Effect.void,
    onFalse: () =>
      Effect.annotateCurrentSpan({
        'typescript.diagnostics.sample': Arr
          .map(
            Arr.take(diagnostics, 10),
            (diagnostic) => String(diagnostic.fileName) + ':' + diagnostic.code + ': ' + diagnostic.text,
          )
          .join('; '),
      }),
  })

const carriesModuleSpecifier = (statement: SourceFile['statements'][number]): boolean =>
  statement.kind === SyntaxKind.ImportDeclaration || statement.kind === SyntaxKind.ExportDeclaration

const moduleSpecifierOf = (
  statement: SourceFile['statements'][number],
  sourceFile: SourceFile,
): Option.Option<string> =>
  Boolean.match(carriesModuleSpecifier(statement), {
    onTrue: () => {
      const children: Array<Node> = []
      statement.forEachChild((child) => {
        children.push(child)
      })
      return Option.map(
        Arr.findLast(children, (child) => child.kind === SyntaxKind.StringLiteral),
        (literal) => literal.getText(sourceFile),
      )
    },
    onFalse: () => Option.none<string>(),
  })

const keepSome = <A>(option: Option.Option<A>): Result.Result<A, void> =>
  Option.match(option, {
    onNone: () => Result.failVoid,
    onSome: Result.succeed,
  })

const importsOf = (sourceFile: SourceFile): ReadonlyArray<string> => [
  ...Arr.filterMap(sourceFile.statements, (statement) => keepSome(moduleSpecifierOf(statement, sourceFile))),
  ...Arr.map(sourceFile.referencedFiles, (reference) => reference.fileName),
  ...Arr.map(sourceFile.typeReferenceDirectives, (reference) => reference.fileName),
]

interface PathAlias {
  readonly pattern: string
  readonly targets: ReadonlyArray<string>
  readonly baseDir: string
}

const aliasTargetPaths = (
  pathService: Path.Path,
  aliases: ReadonlyArray<PathAlias>,
  specifier: string,
): ReadonlyArray<string> =>
  Arr.flatMap(aliases, (alias) => {
    const command = CaptureAliasSpecifierCommand.make({ pattern: alias.pattern, specifier })
    const decision = decided(captureAliasSpecifier(command))
    return Match.value(decision).pipe(
      Match.tag('AliasSpecifierCaptured', ({ capture }) =>
        Arr.map(
          alias.targets,
          (target) => normalizeFileName(pathService.resolve(alias.baseDir, target.replace('*', capture))),
        )),
      Match.tag('AliasSpecifierUnmatched', (): ReadonlyArray<string> => []),
      Match.exhaustive,
    )
  })

const candidatePathsOf = (pathService: Path.Path, resolved: string): ReadonlyArray<string> => {
  const command = PlanResolutionCandidatesCommand.make({ resolved, extension: pathService.extname(resolved) })
  const decision = decided(planResolutionCandidates(command))
  return Match.value(decision).pipe(
    Match.tag('ExtensionNamedPath', ({ candidates }) => candidates),
    Match.tag('ExtensionlessPath', ({ candidates }) => candidates),
    Match.exhaustive,
  )
}

const existingCandidateOf = (
  pathService: Path.Path,
  sourceFiles: SourceFiles,
  resolved: string,
): Option.Option<string> =>
  Arr.findFirst(candidatePathsOf(pathService, resolved), (candidate) => HashMap.has(sourceFiles, candidate))

const resolveAliasedSpecifier = (
  pathService: Path.Path,
  aliases: ReadonlyArray<PathAlias>,
  sourceFiles: SourceFiles,
  specifier: string,
): Option.Option<string> =>
  Option.firstSomeOf(
    Arr.map(aliasTargetPaths(pathService, aliases, specifier), (target) =>
      existingCandidateOf(pathService, sourceFiles, target)),
  )

const resolveSpecifier = (
  pathService: Path.Path,
  aliases: ReadonlyArray<PathAlias>,
  sourceFiles: SourceFiles,
  fileName: string,
  specifier: string,
): Option.Option<string> => {
  const cleaned = specifier.replace(CLEAN_SPECIFIER_PATTERN, '')
  return Boolean.match(relativeSpecifierPattern.test(cleaned), {
    onFalse: () => resolveAliasedSpecifier(pathService, aliases, sourceFiles, cleaned),
    onTrue: () =>
      Option.filter(
        existingCandidateOf(
          pathService,
          sourceFiles,
          normalizeFileName(pathService.resolve(pathService.dirname(fileName), cleaned)),
        ),
        (candidate) => candidate !== '',
      ),
  })
}

const readFileText = (rt: TSCompilerRuntime, fileName: string): Option.Option<string> =>
  Option.liftPredicate(rt.sourceFileSystem.readFile?.(fileName), isString)

const onlySourceOf = (sources: readonly string[]): Option.Option<string> =>
  Boolean.match(sources.length !== 1, {
    onTrue: () => Option.none<string>(),
    onFalse: () => Option.fromUndefinedOr(sources[0]),
  })

const sourceMapSourcesOf = (rt: TSCompilerRuntime, content: string): Option.Option<string> =>
  Result.match(S.decodeResult(S.fromJsonString(S.Struct({ sources: S.Array(S.String) })))(content), {
    onFailure: () => Option.none<string>(),
    onSuccess: (map) => onlySourceOf(map.sources),
  })

const sourceMappedFileName = (rt: TSCompilerRuntime, declarationFileName: string): Option.Option<string> =>
  Option.flatMap(
    Option.flatMap(
      readFileText(rt, declarationFileName),
      (content) => Option.liftPredicate(getSourceMappingURL(content), isNonEmptyString),
    ),
    (reference) => {
      const sourceMapFileName = normalizeFileName(
        rt.pathService.resolve(rt.pathService.dirname(declarationFileName), reference),
      )
      return Option.flatMap(
        Option.flatMap(readFileText(rt, sourceMapFileName), (content) => sourceMapSourcesOf(rt, content)),
        (source) =>
          Option.some(normalizeFileName(rt.pathService.resolve(rt.pathService.dirname(sourceMapFileName), source))),
      )
    },
  )

const resolveTSInputFile = (rt: TSCompilerRuntime, dependencyFileName: string) =>
  Boolean.match(dependencyFileName.endsWith('.d.ts'), {
    onFalse: () => dependencyFileName,
    onTrue: () => Option.getOrElse(sourceMappedFileName(rt, dependencyFileName), () => dependencyFileName),
  })

const registeredEntry = (fileName: string): Option.Option<readonly [string, SourceFileEntry]> =>
  Boolean.match(ignoredGraphFileNamePattern.test(fileName), {
    onTrue: () => Option.none(),
    onFalse: () => {
      const normalized = normalizeFileName(fileName)
      return Option.some([normalized, { fileName: normalized, imports: HashSet.empty<string>() }] as const)
    },
  })

const registerOwners = (
  owners: HashMap.HashMap<string, Program>,
  program: Program,
  fileNames: ReadonlyArray<string>,
): HashMap.HashMap<string, Program> =>
  Arr.reduce(fileNames, owners, (accumulated, fileName) => {
    const normalized = normalizeFileName(fileName)
    return Boolean.match(HashMap.has(accumulated, normalized), {
      onTrue: () => accumulated,
      onFalse: () => HashMap.set(accumulated, normalized, program),
    })
  })

const sourceFileIn = (program: Program, fileName: string): Effect.Effect<Option.Option<SourceFile>> =>
  Effect.map(Effect.promise(() => program.getSourceFile(fileName)), (found) => Option.fromUndefinedOr(found))

const sourceFileOf = (
  programs: readonly Program[],
  fileName: string,
): Effect.Effect<Option.Option<SourceFile>> =>
  Option.match(Arr.head(programs), {
    onNone: () => Effect.succeed(Option.none<SourceFile>()),
    onSome: (program) =>
      Effect.filterOrElse(
        sourceFileIn(program, fileName),
        Option.isSome,
        () => sourceFileOf(Arr.drop(programs, 1), fileName),
      ),
  })

const linkImport = (
  rt: TSCompilerRuntime,
  aliases: ReadonlyArray<PathAlias>,
  sourceFiles: SourceFiles,
  fileName: string,
  specifier: string,
): SourceFiles =>
  Option.match(
    Option.filter(resolveSpecifier(rt.pathService, aliases, sourceFiles, fileName, specifier), (resolved) =>
      resolved !== ''),
    {
      onNone: () =>
        sourceFiles,
      onSome: (resolved) => {
        const imported = resolveTSInputFile(rt, resolved)
        return Boolean.match(HashMap.has(sourceFiles, imported), {
          onFalse: () => sourceFiles,
          onTrue: () =>
            Option.match(HashMap.get(sourceFiles, fileName), {
              onNone: () => sourceFiles,
              onSome: (entry) =>
                HashMap.set(sourceFiles, fileName, {
                  ...entry,
                  imports: HashSet.add(entry.imports, imported),
                }),
            }),
        })
      },
    },
  )

const ownedSourceFileOf = (
  owners: HashMap.HashMap<string, Program>,
  programs: readonly Program[],
  fileName: string,
): Effect.Effect<Option.Option<SourceFile>> =>
  Option.match(HashMap.get(owners, fileName), {
    onNone: () => sourceFileOf(programs, fileName),
    onSome: (owner) =>
      Effect.filterOrElse(sourceFileIn(owner, fileName), Option.isSome, () => sourceFileOf(programs, fileName)),
  })

const buildGraph = Effect.fnUntraced(function*(rt: TSCompilerRuntime, programs: readonly Program[]) {
  const state = yield* SynchronizedRef.get(rt.state)
  const owners = yield* Effect.reduce(
    programs,
    () => HashMap.empty<string, Program>(),
    (accumulated, program) =>
      Effect.map(
        Effect.promise(() => program.getSourceFileNames()),
        (fileNames) => registerOwners(accumulated, program, fileNames),
      ),
  )
  const registered = owners.pipe(
    Arr.fromIterable,
    Arr.filterMap(([fileName]) => keepSome(registeredEntry(fileName))),
    HashMap.fromIterable,
  )
  const linked = yield* Effect.reduce(
    Arr.fromIterable(registered),
    () => registered,
    (sourceFiles, [fileName]) =>
      Effect.map(
        ownedSourceFileOf(owners, programs, fileName),
        (found) =>
          Option.match(found, {
            onNone: () => sourceFiles,
            onSome: (sourceFile) =>
              Arr.reduce(
                importsOf(sourceFile),
                sourceFiles,
                (accumulated, specifier) => linkImport(rt, state.aliases, accumulated, fileName, specifier),
              ),
          }),
      ),
  )
  yield* SynchronizedRef.update(rt.state, (prev) => ({ ...prev, sourceFiles: linked }))
})

const fileNode = (
  fileName: string,
  children: ReadonlyArray<FileNode>,
  parents: ReadonlyArray<FileNode> = [],
): FileNode => ({
  children,
  fileName,
  parents,
})

const importersOf = (sourceFiles: SourceFiles): HashMap.HashMap<string, ReadonlyArray<string>> =>
  Arr.reduce(
    Arr.fromIterable(sourceFiles),
    HashMap.empty<string, ReadonlyArray<string>>(),
    (accumulated, [importer, file]) =>
      Arr.reduce(
        Arr.fromIterable(file.imports),
        accumulated,
        (into, imported) =>
          HashMap.set(into, imported, [
            ...Option.getOrElse(HashMap.get(into, imported), (): ReadonlyArray<string> => []),
            importer,
          ]),
      ),
  )

const graphNodesOf = (sourceFiles: SourceFiles): GraphNodes => {
  const entries = Arr.fromIterable(sourceFiles)
  const importers = importersOf(sourceFiles)
  const leaves = HashMap.fromIterable(
    Arr.map(entries, ([fileName]): readonly [string, FileNode] => [fileName, fileNode(fileName, [])]),
  )
  return HashMap.fromIterable(
    Arr.map(entries, ([fileName, file]): readonly [string, FileNode] => [
      fileName,
      fileNode(
        fileName,
        Arr.filterMap(Arr.fromIterable(file.imports), (imported) => keepSome(HashMap.get(leaves, imported))),
        Arr.filterMap(
          Option.getOrElse(HashMap.get(importers, fileName), (): ReadonlyArray<string> => []),
          (importer) => keepSome(HashMap.get(leaves, importer)),
        ),
      ),
    ]),
  )
}

const nodesOf = (rt: TSCompilerRuntime) =>
  Effect.flatMap(SynchronizedRef.get(rt.state), (state) =>
    Boolean.match(HashMap.isEmpty(state.nodes), {
      onFalse: () => Effect.succeed(state.nodes),
      onTrue: () => {
        const nodes = graphNodesOf(state.sourceFiles)
        return Effect.as(SynchronizedRef.update(rt.state, (prev) => ({ ...prev, nodes })), nodes)
      },
    }))

export const init = Effect.fn(SpanTaxonomy.Spans.typescriptCheckerCompilerInit.name)(function*(
  self: TSCompiler,
): Effect.fn.Return<readonly Diagnostic[], CompilerError> {
  const rt = runtimeOf(self)
  yield* guardTypescriptVersion(rt)
  const tsconfigFile = normalizeFileName(rt.pathService.resolve(rt.options.tsconfigFile))
  yield* SynchronizedRef.update(rt.state, (prev) => ({
    ...prev,
    baseline: HashMap.empty(),
    tsconfigFile,
    allTSConfigFiles: HashSet.fromIterable([tsconfigFile]),
  }))
  const tsconfigText = yield* Effect.mapError(
    rt.host.readFileString(tsconfigFile),
    () => TsConfigNotFoundError.make({ file: tsconfigFile }),
  )
  const buildMode = tsconfigDeclaresReferences(tsconfigFile, tsconfigText)
  const walk = yield* walkTsConfigs(
    rt,
    buildMode,
    {
      files: HashSet.fromIterable([tsconfigFile]),
      overrides: HashMap.empty(),
      processed: HashSet.empty(),
      aliases: [],
      references: {},
    },
    [tsconfigFile],
    HashMap.fromIterable([[tsconfigFile, tsconfigText] as const]),
  )
  yield* setOverrides(rt.files, walk.overrides)
  yield* SynchronizedRef.update(rt.state, (prev) => ({
    ...prev,
    allTSConfigFiles: walk.files,
    aliases: walk.aliases,
    references: walk.references,
  }))
  const api = new API({ fs: rt.sourceFileSystem })
  const snapshot = yield* Effect.promise(() => api.updateSnapshot({ openProjects: Array.from(walk.files) }))
  yield* SynchronizedRef.update(rt.state, (prev) => ({ ...prev, api, snapshot }))
  const programs = yield* programsOf(rt)
  yield* buildGraph(rt, programs)
  return yield* dryRunDiagnostics(rt)
})

const semanticDiagnosticsOf = Effect.fnUntraced(function*(
  program: Program,
  affectedFileNames: HashSet.HashSet<string>,
): Effect.fn.Return<readonly Diagnostic[]> {
  const presentFileNames = yield* Effect.promise(() => program.getSourceFileNames())
  const request = RequestAffectedFilesCommand.make({
    affectedFileNames: Arr.fromIterable(affectedFileNames),
    presentFileNames: [...presentFileNames],
  })
  const requested = decided(requestAffectedFiles(request))
  const batchPlan = PlanDiagnosticBatchesCommand.make({
    fileNames: Match.value(requested).pipe(
      Match.tag(
        'AffectedFilesRequested',
        ({ fileNames }): ReadonlyArray<string> => fileNames,
      ),
      Match.tag('NoAffectedFileRequested', (): ReadonlyArray<string> => []),
      Match.exhaustive,
    ),
  })
  const batches = decided(planDiagnosticBatches(batchPlan))
  const plannedBatches = Match.value(batches).pipe(
    Match.tag('DiagnosticBatchesPlanned', ({ batches }): ReadonlyArray<ReadonlyArray<string>> => batches),
    Match.tag('NoDiagnosticBatches', (): ReadonlyArray<ReadonlyArray<string>> => []),
    Match.exhaustive,
  )
  const perBatch = yield* Effect.forEach(
    plannedBatches,
    (batch) =>
      Effect.map(
        Effect.promise(() => Promise.all(Arr.map(batch, (fileName) => program.getSemanticDiagnostics(fileName)))),
        (perFile) => Arr.flatten(perFile),
      ),
    { concurrency: 1 },
  )
  return [...perBatch].flat()
})

const programWideDiagnosticsOf = (program: Program): Effect.Effect<readonly Diagnostic[]> =>
  Effect.map(
    Effect.promise(() => Promise.all([program.getConfigFileParsingDiagnostics(), program.getProgramDiagnostics()])),
    ([config, programWide]) => [...config, ...programWide],
  )

const blockingErrors = (program: Program) =>
  Effect.map(
    Effect.all([programWideDiagnosticsOf(program), Effect.promise(() => program.getSyntacticDiagnostics())]),
    ([wide, syntax]) => errorDiagnosticsOf([...wide, ...syntax]),
  )

const wholeProgramDiagnosticsOf = (program: Program): Effect.Effect<readonly Diagnostic[]> =>
  Effect.all(
    [programWideDiagnosticsOf(program), Effect.promise(() => program.getSemanticDiagnostics())],
    { concurrency: 2 },
  ).pipe(Effect.map(([programWide, semantic]) => [...semantic, ...programWide]))

const projectDiagnostics = Effect.fnUntraced(function*(project: Project) {
  const blocking = yield* blockingErrors(project.program)
  const semantic = errorDiagnosticsOf(yield* Effect.promise(() => project.program.getSemanticDiagnostics()))
  return { key: configKeyOf(project), semantic, blocking }
})

const compareRequested = (options: Options.StrykerOptions) =>
  Effect.map(checkerSettings(options), (block) => block?.baseline === 'compare')

const dryRunDiagnostics = Effect.fn(SpanTaxonomy.Spans.typescriptCheckerCompilerDryRun.name)(function*(
  rt: TSCompilerRuntime,
) {
  const projects = yield* projectsOf(rt)
  yield* Effect.annotateCurrentSpan({ 'typescript.projects.count': projects.length })
  const baseline = yield* Effect.forEach(projects, projectDiagnostics)
  const fatal = baseline.flatMap(({ blocking, semantic }) => [
    ...blocking,
    ...semantic.filter((error) => Boolean.or(error.fileName === undefined, error.fileName === '')),
  ])
  const errors = baseline.flatMap(({ semantic }) => semantic)
  if (Boolean.or(fatal.length > 0, errors.length === 0)) return fatal
  return yield* Boolean.match(yield* compareRequested(rt.options), {
    onFalse: () => Effect.succeed(errors),
    onTrue: () =>
      Effect.gen(function*() {
        yield* SynchronizedRef.update(rt.state, (prev) => ({
          ...prev,
          baseline: HashMap.fromIterable(baseline.map(({ key, semantic }) => [key, semantic] as const)),
        }))
        yield* Effect.annotateCurrentSpan('typescript.baseline.errors', errors.length)
        return []
      }),
  })
})

const errorDiagnosticsOf = (diagnostics: readonly Diagnostic[]): readonly Diagnostic[] =>
  Arr.filter(diagnostics, (diagnostic) => diagnostic.category === DiagnosticCategory.Error)

interface OwnedSourceFile {
  readonly project: Project
  readonly sourceFile: SourceFile
}

export interface MutantCheck {
  readonly mutantId: Checker.CheckerMutantWire['id']
  readonly diagnostics: ReadonlyArray<DiagnosticDecoded>
  readonly tce?: TceClassification
}

const firstHolderOf = (
  projects: ReadonlyArray<Project>,
  fileName: string,
): Effect.Effect<Option.Option<OwnedSourceFile>> =>
  Option.match(Arr.head(projects), {
    onNone: () => Effect.succeedNone,
    onSome: (project) =>
      Effect.flatMap(
        Effect.promise(() => project.program.getSourceFile(fileName)),
        (sourceFile) =>
          Option.match(Option.fromUndefinedOr(sourceFile), {
            onNone: () => firstHolderOf(Arr.drop(projects, 1), fileName),
            onSome: (found) => Effect.succeedSome({ project, sourceFile: found }),
          }),
      ),
  })

const listsAsRootFile = (fileName: string) => (project: Project): boolean =>
  Arr.some(project.rootFiles, (rootFile) => normalizeFileName(rootFile) === fileName)

const projectOfFile = (
  projects: ReadonlyArray<Project>,
  fileName: string,
): Effect.Effect<Option.Option<OwnedSourceFile>> =>
  firstHolderOf(
    [
      ...Arr.filter(projects, listsAsRootFile(fileName)),
      ...Arr.filter(projects, (project) => Boolean.not(listsAsRootFile(fileName)(project))),
    ],
    fileName,
  )

const importerErrorsOf = (
  projects: ReadonlyArray<Project>,
  fileNames: HashSet.HashSet<string>,
): Effect.Effect<ReadonlyArray<Diagnostic>> =>
  Effect.map(
    Effect.forEach(projects, (project) => semanticDiagnosticsOf(project.program, fileNames), { concurrency: 1 }),
    (perProject) => errorDiagnosticsOf(Arr.flatten(perProject)),
  )

const wholeProgramErrorsOf = (projects: ReadonlyArray<Project>): Effect.Effect<ReadonlyArray<Diagnostic>> =>
  Effect.map(
    Effect.forEach(projects, (project) => wholeProgramDiagnosticsOf(project.program), { concurrency: 1 }),
    (perProject) => errorDiagnosticsOf(Arr.flatten(perProject)),
  )

const ownErrorsOf = (owned: OwnedSourceFile, fileName: string): Effect.Effect<ReadonlyArray<Diagnostic>> =>
  Effect.map(Effect.promise(() => owned.project.program.getSemanticDiagnostics(fileName)), errorDiagnosticsOf)

const affectedFileNamesOf = (
  state: CompilerState,
  mutatedFileNames: ReadonlyArray<string>,
): HashSet.HashSet<string> => {
  const command = TraceAffectedFilesCommand.make({
    importsByFile: Object.fromEntries(
      Arr.map(Arr.fromIterable(state.sourceFiles), ([fileName, entry]) => [fileName, Arr.fromIterable(entry.imports)]),
    ),
    mutatedFileNames: [...mutatedFileNames],
  })
  const affected = decided(traceAffectedFiles(command))
  return HashSet.fromIterable(Arr.map(affected, (affectedFile) => affectedFile.fileName))
}

const declaresGlobalScope = (sourceFile: SourceFile): boolean =>
  Boolean.or(sourceFile.externalModuleIndicator === undefined, fileFactsOf(sourceFile).declaresGlobal)

const beyondOwnErrorsOf = (
  state: CompilerState,
  projects: ReadonlyArray<Project>,
  owned: OwnedSourceFile,
  fileName: string,
): Effect.Effect<ReadonlyArray<Diagnostic>> =>
  Boolean.match(declaresGlobalScope(owned.sourceFile), {
    onTrue: () => wholeProgramErrorsOf(projects),
    onFalse: () => importerErrorsOf(projects, affectedFileNamesOf(state, [fileName])),
  })

const checkedIn = (
  state: CompilerState,
  projects: ReadonlyArray<Project>,
  owned: OwnedSourceFile,
  fileName: string,
): Effect.Effect<ReadonlyArray<Diagnostic>> =>
  Effect.flatMap(ownErrorsOf(owned, fileName), (own) =>
    Boolean.match(own.length > 0, {
      onTrue: () => Effect.succeed<ReadonlyArray<Diagnostic>>(own),
      onFalse: () => beyondOwnErrorsOf(state, projects, owned, fileName),
    }))

interface CheckSteps {
  readonly resolveFileName: (fileName: string) => string
  readonly fileOf: (fileName: string) => Effect.Effect<Option.Option<ScriptFile>>
  readonly editTreeOf: (fileName: string) => Effect.Effect<Option.Option<EditTree>, CompilerFailed>
  readonly parseHeldAfterSplice: (
    file: Option.Option<ScriptFile>,
    mutant: Checker.CheckerMutantWire,
    fileName: string,
  ) => Effect.Effect<boolean, CompilerFailed>
  readonly parenthesizedSplice: (
    mutant: Checker.CheckerMutantWire,
    fileName: string,
    changedFiles: ReadonlyArray<string>,
  ) => Effect.Effect<void, CompilerFailed>
  readonly applyMutant: (mutant: Checker.CheckerMutantWire, replacement: string) => Effect.Effect<void, CompilerFailed>
  readonly resetMutatedFiles: (mutants: ReadonlyArray<Checker.CheckerMutantWire>) => Effect.Effect<void>
  readonly refreshSnapshot: (changedFiles: ReadonlyArray<string>) => Effect.Effect<void>
  readonly ownErrorsIn: (fileName: string) => Effect.Effect<ReadonlyArray<Diagnostic>, CompilerFailed>
  readonly allErrorsIn: (
    state: CompilerState,
    fileName: string,
  ) => Effect.Effect<ReadonlyArray<Diagnostic>, CompilerFailed>
  readonly compiledElsewhereIn: (fileName: string) => Effect.Effect<boolean, CompilerFailed>
}

const errorsOfOwned = (
  rt: TSCompilerRuntime,
  fileName: string,
  errorsOf: (projects: ReadonlyArray<Project>, owned: OwnedSourceFile) => Effect.Effect<ReadonlyArray<Diagnostic>>,
): Effect.Effect<ReadonlyArray<Diagnostic>, CompilerFailed> =>
  Effect.flatMap(
    projectsOf(rt),
    (projects) =>
      Effect.flatMap(projectOfFile(projects, fileName), (owned) =>
        Option.match(owned, {
          onNone: () => Effect.succeed<ReadonlyArray<Diagnostic>>([]),
          onSome: (found) => errorsOf(projects, found),
        })),
  )

const configKeyOf = (project: Project): string => normalizeFileName(project.configFileName)

const holdersOf = (projects: ReadonlyArray<Project>, fileName: string): Effect.Effect<ReadonlyArray<Project>> =>
  Effect.map(
    Effect.forEach(
      projects,
      (project) =>
        Effect.map(Effect.promise(() => project.program.getSourceFile(fileName)), (sourceFile) => ({
          project,
          held: sourceFile !== undefined,
        })),
      { concurrency: 1 },
    ),
    (checked) => Arr.map(Arr.filter(checked, (entry) => entry.held), (entry) => entry.project),
  )

const compiledElsewhereIn = (rt: TSCompilerRuntime, fileName: string): Effect.Effect<boolean, CompilerFailed> =>
  Effect.flatMap(
    SynchronizedRef.get(rt.state),
    (state) =>
      Effect.flatMap(
        projectsOf(rt),
        (projects) =>
          Effect.flatMap(projectOfFile(projects, fileName), (owned) =>
            Option.match(owned, {
              onNone: () => Effect.succeed(false),
              onSome: (found) =>
                Effect.map(holdersOf(projects, fileName), (holders) =>
                  Arr.isReadonlyArrayNonEmpty(otherCompilersOf({
                    references: state.references,
                    owner: configKeyOf(found.project),
                    holders: Arr.map(holders, configKeyOf),
                  }))),
            })),
      ),
  )

const checkStepsOf = (rt: TSCompilerRuntime): CheckSteps => ({
  resolveFileName: (fileName) => resolveFileName(rt, fileName),
  fileOf: (fileName) => getFile(rt.files, fileName),
  editTreeOf: (fileName) => editTreeOf(rt, fileName),
  parseHeldAfterSplice: (file, mutant, fileName) => parseHeldAfterSpliceOf(rt, file, mutant, fileName),
  parenthesizedSplice: (mutant, fileName, changedFiles) => parenthesizedSpliceOf(rt, mutant, fileName, changedFiles),
  applyMutant: (mutant, replacement) => applyMutant(rt, mutant, replacement),
  resetMutatedFiles: (mutants) => Effect.asVoid(resetMutatedFiles(rt, [...mutants])),
  refreshSnapshot: (changedFiles) => refreshSnapshot(rt, changedFiles),
  ownErrorsIn: (fileName) => errorsOfOwned(rt, fileName, (_, owned) => ownErrorsOf(owned, fileName)),
  allErrorsIn: (state, fileName) =>
    errorsOfOwned(rt, fileName, (projects, owned) => checkedIn(state, projects, owned, fileName)),
  compiledElsewhereIn: (fileName) => compiledElsewhereIn(rt, fileName),
})

const siteKeyOf = (mutant: Checker.CheckerMutantWire): string =>
  `${mutant.fileName}:${mutant.location.start.line}:${mutant.location.start.column}:${mutant.location.end.line}:${mutant.location.end.column}`

const splicedContentOf = (file: ScriptFile, mutant: Checker.CheckerMutantWire): Option.Option<string> =>
  Option.map(
    Option.all([
      offsetAt(file.lineStarts, mutant.location.start),
      offsetAt(file.lineStarts, mutant.location.end),
    ]),
    ([start, end]) => file.originalContent.slice(0, start) + mutant.replacement + file.originalContent.slice(end),
  )

interface TceEntry {
  readonly key: string
  readonly content: string
  readonly site: string
}

const tceEntriesOf = (
  script: ScriptFile,
  fileMutants: readonly Checker.CheckerMutantWire[],
): ReadonlyArray<TceEntry> =>
  Arr.getSomes(
    Arr.map(
      fileMutants,
      (mutant): Option.Option<TceEntry> =>
        Option.map(splicedContentOf(script, mutant), (content) => ({
          key: mutant.id,
          content,
          site: siteKeyOf(mutant),
        })),
    ),
  )

const tceCandidatesOf = (
  entries: ReadonlyArray<TceEntry>,
  byKey: HashMap.HashMap<string, string>,
): ReadonlyArray<TceCandidate> =>
  Arr.getSomes(
    Arr.map(entries, (entry): Option.Option<TceCandidate> =>
      Option.map(HashMap.get(byKey, entry.key), (emit) => ({
        id: entry.key,
        site: entry.site,
        emit,
      }))),
  )

const emitForFile = (
  rt: TSCompilerRuntime,
  tsconfigFile: string,
  fileName: string,
  script: ScriptFile,
  entries: ReadonlyArray<TceEntry>,
) =>
  emitNormalized({
    tsconfigFile,
    sourceExtension: rt.pathService.extname(fileName),
    originalContent: script.originalContent,
    mutants: Arr.map(entries, (entry) => ({ key: entry.key, content: entry.content })),
  }).pipe(
    Effect.provideService(FileSystem.FileSystem, rt.host),
    Effect.provideService(Path.Path, rt.pathService),
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, rt.spawner),
    Effect.timed,
    Effect.flatMap(([elapsed, emitted]) =>
      Effect.as(
        Ref.update(rt.tally, (tally) => ({
          ...tally,
          tceBuilds: tally.tceBuilds + 1,
          tceMs: tally.tceMs + Duration.toMillis(elapsed),
        })),
        emitted,
      )
    ),
  )

const tceScriptOf = <A>(file: Option.Option<A>, fileName: string): Result.Result<A, CompilerFailed> =>
  Option.match(file, {
    onNone: () => Result.fail(CompilerFailed.make({ reason: 'file-not-in-project', subject: fileName })),
    onSome: (script) => Result.succeed(script),
  })

const decisionsOfFile = Effect.fnUntraced(function*(
  rt: TSCompilerRuntime,
  tsconfigFile: string,
  fileName: string,
  fileMutants: readonly Checker.CheckerMutantWire[],
): Effect.fn.Return<ReadonlyArray<TceDecision>, CompilerFailed> {
  const file = yield* getFile(rt.files, fileName)
  const script = yield* Effect.fromResult(tceScriptOf(file, fileName))
  const entries = tceEntriesOf(script, fileMutants)
  const emitted = yield* Option.match(Option.liftPredicate(entries, (present) => present.length > 0), {
    onNone: () => Effect.succeedNone,
    onSome: (present) => emitForFile(rt, tsconfigFile, fileName, script, present),
  })
  return Option.match(emitted, {
    onNone: (): ReadonlyArray<TceDecision> => [],
    onSome: (result) =>
      decided(
        classifyTce(
          ClassifyTceCommand.make({
            originalEmit: result.original,
            candidates: tceCandidatesOf(entries, result.byKey),
          }),
        ),
      ),
  })
})

const classifyBatchTce = Effect.fnUntraced(function*(
  rt: TSCompilerRuntime,
  tsconfigFile: string,
  mutants: readonly Checker.CheckerMutantWire[],
  checked: ReadonlyArray<MutantCheck>,
): Effect.fn.Return<ReadonlyArray<MutantCheck>, CompilerFailed> {
  const passedIds = HashSet.fromIterable(
    Arr.map(Arr.filter(checked, (entry) => entry.diagnostics.length === 0), (entry) => entry.mutantId),
  )
  const passedMutants = Arr.filter(mutants, (mutant) => HashSet.has(passedIds, mutant.id))
  const fileNames = Arr.dedupe(Arr.map(passedMutants, (mutant) => resolveFileName(rt, mutant.fileName)))
  const perFile = yield* Effect.forEach(
    fileNames,
    (fileName) =>
      decisionsOfFile(
        rt,
        tsconfigFile,
        fileName,
        Arr.filter(passedMutants, (mutant) => resolveFileName(rt, mutant.fileName) === fileName),
      ),
  )
  const decisions = Arr.flatten(perFile)
  return Arr.map(
    checked,
    (entry) =>
      Option.match(Arr.findFirst(decisions, (decision) => decision.id === entry.mutantId), {
        onNone: () => entry,
        onSome: (decision) => ({ ...entry, tce: decision.classification }),
      }),
  )
})

export const nodes = Effect.fn(SpanTaxonomy.Spans.typescriptCheckerCompilerNodes.name)(function*(self: TSCompiler) {
  return yield* self.pipe(runtimeOf, nodesOf)
})

const groupedMutants = (mutants: readonly Checker.CheckerMutantWire[]): ReadonlyArray<ReadonlyArray<string>> =>
  Arr.map(
    decided(groupMutants(GroupMutantsCommand.make({ mutants: [...mutants], bound: GROUP_MUTANT_BOUND }))),
    (group) => group.ids,
  )

export const groups = (
  mutants: readonly Checker.CheckerMutantWire[],
): Effect.Effect<ReadonlyArray<ReadonlyArray<string>>> =>
  Effect.sync(() => groupedMutants(mutants)).pipe(
    Effect.withSpan(SpanTaxonomy.Spans.typescriptCheckerCompilerGroups.name),
  )

export const getLineAndCharacterOfPosition: {
  (
    fileName: string,
    position: number,
  ): (self: TSCompiler) => Effect.Effect<{ line: number; character: number } | undefined>
  (
    self: TSCompiler,
    fileName: string,
    position: number,
  ): Effect.Effect<{ line: number; character: number } | undefined>
} = dual(
  3,
  Effect.fn(SpanTaxonomy.Spans.typescriptCheckerCompilerLineAndCharacter.name)(function*(
    self: TSCompiler,
    fileName: string,
    position: number,
  ) {
    const rt = runtimeOf(self)
    const programs = yield* programsOf(rt).pipe(Effect.orElseSucceed((): ReadonlyArray<Program> => []))
    const found = yield* sourceFileOf(programs, fileName)
    return Option.getOrUndefined(
      Option.map(found, (sourceFile) => sourceFile.getLineAndCharacterOfPosition(position)),
    )
  }),
)

const severityOf = (category: Diagnostic['category']): DiagnosticSeverity =>
  Match.value(category).pipe(
    Match.when(DiagnosticCategory.Warning, (): DiagnosticSeverity => 'warning'),
    Match.when(DiagnosticCategory.Error, (): DiagnosticSeverity => 'error'),
    Match.when(DiagnosticCategory.Suggestion, (): DiagnosticSeverity => 'suggestion'),
    Match.orElse((): DiagnosticSeverity => 'message'),
  )

const renderPosition = (fileName: string, at: { line: number; character: number } | undefined): string =>
  Option.match(Option.fromUndefinedOr(at), {
    onNone: () => fileName + '(1,1): ',
    onSome: (position) => fileName + '(' + (position.line + 1) + ',' + (position.character + 1) + '): ',
  })

const positionOf = (self: TSCompiler, diagnostic: Diagnostic): Effect.Effect<string> =>
  Option.match(Option.filter(Option.fromUndefinedOr(diagnostic.fileName), (fileName) => fileName !== ''), {
    onNone: () => Effect.succeed(''),
    onSome: (fileName) =>
      getLineAndCharacterOfPosition(self, fileName, diagnostic.pos).pipe(
        Effect.orElseSucceed(() => undefined),
        Effect.map((at) => renderPosition(fileName, at)),
      ),
  })

const describedOf = (self: TSCompiler, diagnostic: Diagnostic): Effect.Effect<DiagnosticDecoded> =>
  Effect.map(positionOf(self, diagnostic), (position) =>
    DiagnosticLine.make({
      position,
      severity: severityOf(diagnostic.category),
      code: diagnostic.code,
      text: diagnostic.text,
      ...(diagnostic.fileName === undefined ? {} : { fileName: diagnostic.fileName }),
    }))

export const describeDiagnostics: {
  (
    diagnostics: readonly Diagnostic[],
  ): (self: TSCompiler) => Effect.Effect<readonly DiagnosticDecoded[]>
  (
    self: TSCompiler,
    diagnostics: readonly Diagnostic[],
  ): Effect.Effect<readonly DiagnosticDecoded[]>
} = dual(
  2,
  (self: TSCompiler, diagnostics: readonly Diagnostic[]): Effect.Effect<readonly DiagnosticDecoded[]> =>
    Effect.forEach(diagnostics, (diagnostic) => describedOf(self, diagnostic)),
)

const CLOSE_GRACE = '1 second'

export const close = Effect.fn(SpanTaxonomy.Spans.typescriptCheckerCompilerClose.name)(function*(self: TSCompiler) {
  const rt = runtimeOf(self)
  const state = yield* SynchronizedRef.getAndUpdate(rt.state, (prev) => ({
    ...prev,
    snapshot: undefined,
    api: undefined,
  }))
  const released = yield* Option.match(Option.fromUndefinedOr(state.api), {
    onNone: () => Effect.succeed(true),
    onSome: (api) =>
      Effect.tryPromise(() => api.close()).pipe(
        Effect.timeoutOption(CLOSE_GRACE),
        Effect.tapError((error) => Effect.annotateCurrentSpan('typescript.server.close_error', error.message)),
        Effect.match({ onFailure: () => false, onSuccess: Option.isSome }),
      ),
  })
  yield* Effect.annotateCurrentSpan('typescript.server.released', released)
})

if (import.meta.vitest !== void 0) {
  const { it } = await import('@systemfsoftware/vitest')

  const failsNamingTheFile = (refused: CompilerFailed, fileName: string): boolean =>
    refused.reason === 'file-not-in-project' && refused.subject === fileName

  it.prop(
    '∀fs_TceScriptOf_≡ScriptKeptOrRefusalNamingTheFile',
    {
      of: [S.Literals(['present', 'absent']), S.String, S.String],
      subject: (presence: 'present' | 'absent', content: string, fileName: string) =>
        tceScriptOf(presence === 'present' ? Option.some(content) : Option.none(), fileName),
    },
    (subject, [presence, content, fileName]) =>
      Result.match(subject(presence, content, fileName), {
        onFailure: (refused) => presence === 'absent' && failsNamingTheFile(refused, fileName),
        onSuccess: (kept) => presence === 'present' && kept === content,
      }),
  )
}

const decodeCheckerBlock = S.decodeUnknownEffect(S.UndefinedOr(TypescriptCheckerBlock), { onExcessProperty: 'error' })

const checkerSettings = (options: Options.StrykerOptions) =>
  Effect.mapError(
    decodeCheckerBlock(checkerBlockOf(options)),
    (issue) => InvalidCheckerOptions.make({ detail: issue.message }),
  )

type Mutant = Checker.CheckerMutantWire

interface Outcome {
  readonly check: MutantCheck
  readonly decision: Option.Option<ImporterShortcutDecision>
}

interface CallContext {
  readonly self: TSCompiler
  readonly rt: TSCompilerRuntime
  readonly steps: CheckSteps
  readonly state: CompilerState
  readonly originals: HashMap.HashMap<string, Original>
}

interface Original {
  readonly facts: EditSiteFacts
  readonly compiledElsewhere: boolean
}

interface Progress {
  readonly previous: ReadonlyArray<Mutant>
  readonly outcomes: ReadonlyArray<Outcome>
}

const admitted = (original: Original, mutated: EditSiteFacts): ImporterShortcutDecision =>
  decided(
    admitImporterShortcut(
      DecideImporterShortcutCommand.make({
        original: original.facts,
        mutated,
        compiledElsewhere: original.compiledElsewhere,
      }),
    ),
  )

const eligibleOn = (original: Original): boolean => takesShortcut(admitted(original, original.facts))

const fileNamesOf = (steps: CheckSteps, mutants: ReadonlyArray<Mutant>): ReadonlyArray<string> =>
  Arr.dedupe(Arr.map(mutants, (mutant) => steps.resolveFileName(mutant.fileName)))

const spanOf = (script: ScriptFile, mutant: Mutant): Option.Option<Span> =>
  Option.map(
    Option.all([offsetAt(script.lineStarts, mutant.location.start), offsetAt(script.lineStarts, mutant.location.end)]),
    ([start, end]) => ({ start, end }),
  )

const fileOriginalsOf = (
  steps: CheckSteps,
  fileName: string,
  fileMutants: ReadonlyArray<Mutant>,
): Effect.Effect<ReadonlyArray<readonly [string, Original]>, CompilerFailed> =>
  Effect.gen(function*() {
    const file = yield* steps.fileOf(fileName)
    const tree = yield* steps.editTreeOf(fileName)
    const compiledElsewhere = yield* steps.compiledElsewhereIn(fileName)
    return Option.match(Option.all([file, tree]), {
      onNone: (): ReadonlyArray<readonly [string, Original]> => [],
      onSome: ([script, edited]) =>
        Arr.getSomes(
          Arr.map(fileMutants, (mutant) =>
            Option.map(
              spanOf(script, mutant),
              (span) =>
                [mutant.id, {
                  facts: editSiteFactsOf(edited.sourceFile, span, edited.syntaxErrors),
                  compiledElsewhere,
                }] as const,
            )),
        ),
    })
  })

const locationRuleOriginalsOf = (
  steps: CheckSteps,
  mutants: ReadonlyArray<Mutant>,
): Effect.Effect<HashMap.HashMap<string, Original>, CompilerFailed> =>
  Effect.map(
    Effect.forEach(fileNamesOf(steps, mutants), (fileName) =>
      fileOriginalsOf(
        steps,
        fileName,
        Arr.filter(mutants, (mutant) => steps.resolveFileName(mutant.fileName) === fileName),
      )),
    (perFile) => HashMap.fromIterable(Arr.flatten(perFile)),
  )

const originalsOf = (
  steps: CheckSteps,
  mode: ImporterCheck,
  mutants: ReadonlyArray<Mutant>,
): Effect.Effect<HashMap.HashMap<string, Original>, CompilerFailed> =>
  Boolean.match(readsEditSites(mode), {
    onFalse: () => Effect.succeed(HashMap.empty<string, Original>()),
    onTrue: () => locationRuleOriginalsOf(steps, mutants),
  })

const appliedOf = (mutant: Mutant, held: boolean): string =>
  Boolean.match(held, { onTrue: () => mutant.replacement, onFalse: () => `(${mutant.replacement})` })

const mutatedFactsOf = (
  steps: CheckSteps,
  fileName: string,
  original: Original,
  applied: string,
): Effect.Effect<Option.Option<EditSiteFacts>, CompilerFailed> =>
  Effect.map(
    steps.editTreeOf(fileName),
    Option.map((edited: EditTree) =>
      editSiteFactsOf(
        edited.sourceFile,
        { start: original.facts.span.start, end: original.facts.span.start + applied.length },
        edited.syntaxErrors,
      )
    ),
  )

const decisionAfterApplyOf = (
  ctx: CallContext,
  mutant: Mutant,
  fileName: string,
  applied: string,
): Effect.Effect<Option.Option<ImporterShortcutDecision>, CompilerFailed> =>
  Option.match(HashMap.get(ctx.originals, mutant.id), {
    onNone: () => Effect.succeedNone,
    onSome: (original) =>
      Boolean.match(eligibleOn(original), {
        onFalse: () => Effect.succeedSome(admitted(original, original.facts)),
        onTrue: () =>
          Effect.map(
            mutatedFactsOf(ctx.steps, fileName, original, applied),
            Option.map((mutated) => admitted(original, mutated)),
          ),
      }),
  })

const renderedOf = (
  ctx: CallContext,
  mutant: Mutant,
  diagnostics: ReadonlyArray<Diagnostic>,
  decision: Option.Option<ImporterShortcutDecision>,
): Effect.Effect<Outcome> =>
  Effect.map(describeDiagnostics(ctx.self, diagnostics), (rendered) => ({
    check: { mutantId: mutant.id, diagnostics: rendered },
    decision,
  }))

const decidedOutcomeOf = (
  ctx: CallContext,
  mutant: Mutant,
  fileName: string,
  decision: Option.Option<ImporterShortcutDecision>,
): Effect.Effect<Outcome, CompilerFailed> =>
  Effect.flatMap(
    Boolean.match(Option.exists(decision, takesShortcut), {
      onTrue: () => ctx.steps.ownErrorsIn(fileName),
      onFalse: () => ctx.steps.allErrorsIn(ctx.state, fileName),
    }),
    (diagnostics) => renderedOf(ctx, mutant, diagnostics, decision),
  )

const compareBaseline = Effect.fnUntraced(function*(
  ctx: CallContext,
  mutant: Mutant,
  fileName: string,
  file: Option.Option<ScriptFile>,
  applied: string,
) {
  const span = yield* Effect.fromOption(
    Option.flatMap(file, (script) => spanOf(script, mutant)),
    () => CompilerFailed.make({ reason: 'mutant-outside-file', subject: fileName }),
  )
  const edit = { ...span, fileName, delta: applied.length - (span.end - span.start) }
  const projects = yield* projectsOf(ctx.rt)
  const results = yield* Effect.forEach(projects, projectDiagnostics)
  const errors = results.flatMap(({ key, blocking, semantic }) => {
    const baseline = Option.getOrElse(HashMap.get(ctx.state.baseline, key), () => [])
    return [...blocking, ...introducedErrors({ baseline, current: semantic, edit })]
  })
  return yield* renderedOf(ctx, mutant, errors, Option.none())
})

const soloOutcomeOf = (ctx: CallContext, mutant: Mutant, previous: ReadonlyArray<Mutant>) =>
  Effect.gen(function*() {
    yield* ctx.steps.resetMutatedFiles(previous)
    const fileName = ctx.steps.resolveFileName(mutant.fileName)
    const changedFiles = Arr.dedupe([...fileNamesOf(ctx.steps, previous), fileName])
    const file = yield* ctx.steps.fileOf(fileName)
    yield* ctx.steps.applyMutant(mutant, mutant.replacement)
    yield* ctx.steps.refreshSnapshot(changedFiles)
    const held = yield* ctx.steps.parseHeldAfterSplice(file, mutant, fileName)
    yield* Boolean.match(held, {
      onTrue: () => Effect.void,
      onFalse: () => ctx.steps.parenthesizedSplice(mutant, fileName, changedFiles),
    })
    const applied = appliedOf(mutant, held)
    if (HashMap.size(ctx.state.baseline) > 0) return yield* compareBaseline(ctx, mutant, fileName, file, applied)
    const decision = yield* decisionAfterApplyOf(ctx, mutant, fileName, applied)
    return yield* decidedOutcomeOf(ctx, mutant, fileName, decision)
  })

const respliceAll = (
  ctx: CallContext,
  unheld: ReadonlyArray<Mutant>,
  changedFiles: ReadonlyArray<string>,
): Effect.Effect<void, CompilerFailed> =>
  Boolean.match(unheld.length === 0, {
    onTrue: () => Effect.void,
    onFalse: () =>
      Effect.andThen(
        Effect.forEach(unheld, (mutant) => ctx.steps.applyMutant(mutant, `(${mutant.replacement})`), { discard: true }),
        Effect.andThen(
          Ref.update(ctx.rt.tally, (tally) => ({ ...tally, resplices: tally.resplices + unheld.length })),
          ctx.steps.refreshSnapshot(changedFiles),
        ),
      ),
  })

interface Member {
  readonly mutant: Mutant
  readonly fileName: string
  readonly file: Option.Option<ScriptFile>
}

interface AppliedMember extends Member {
  readonly held: boolean
}

interface DecidedMember extends Member {
  readonly decision: Option.Option<ImporterShortcutDecision>
}

const memberOf = (steps: CheckSteps, mutant: Mutant): Effect.Effect<Member> => {
  const fileName = steps.resolveFileName(mutant.fileName)
  return Effect.map(steps.fileOf(fileName), (file) => ({ mutant, fileName, file }))
}

const decidedOutcomesOf = (
  ctx: CallContext,
  members: ReadonlyArray<DecidedMember>,
): Effect.Effect<ReadonlyArray<Outcome>, CompilerFailed> =>
  Effect.forEach(members, (member) => decidedOutcomeOf(ctx, member.mutant, member.fileName, member.decision))

const sharedOutcomesOf = (
  ctx: CallContext,
  mutants: ReadonlyArray<Mutant>,
  previous: ReadonlyArray<Mutant>,
): Effect.Effect<Option.Option<ReadonlyArray<Outcome>>, CompilerFailed> =>
  Effect.gen(function*() {
    yield* ctx.steps.resetMutatedFiles(previous)
    const members = yield* Effect.forEach(mutants, (mutant) => memberOf(ctx.steps, mutant))
    const changedFiles = Arr.dedupe([...fileNamesOf(ctx.steps, previous), ...fileNamesOf(ctx.steps, mutants)])
    yield* Effect.forEach(mutants, (mutant) => ctx.steps.applyMutant(mutant, mutant.replacement), { discard: true })
    yield* ctx.steps.refreshSnapshot(changedFiles)
    const applied = yield* Effect.forEach(members, (member): Effect.Effect<AppliedMember, CompilerFailed> =>
      Effect.map(
        ctx.steps.parseHeldAfterSplice(member.file, member.mutant, member.fileName),
        (held) => ({ ...member, held }),
      ))
    yield* respliceAll(
      ctx,
      Arr.map(Arr.filter(applied, (member) => Boolean.not(member.held)), (member) => member.mutant),
      changedFiles,
    )
    const decidedMembers = yield* Effect.forEach(applied, (member): Effect.Effect<DecidedMember, CompilerFailed> =>
      Effect.map(
        decisionAfterApplyOf(ctx, member.mutant, member.fileName, appliedOf(member.mutant, member.held)),
        (decision) => ({ ...member, decision }),
      ))
    return yield* Match.valueTags(
      decided(
        concludeSharedRound(
          ConcludeSharedRoundCommand.make({
            decisions: Arr.map(decidedMembers, (member) =>
              member.decision),
          }),
        ),
      ),
      {
        SharedRoundRedone: () =>
          Effect.succeedNone,
        SharedRoundKept: () => Effect.asSome(decidedOutcomesOf(ctx, decidedMembers)),
      },
    )
  })

const soloChainOf = (
  ctx: CallContext,
  mutants: ReadonlyArray<Mutant>,
  start: Progress,
): Effect.Effect<Progress, CompilerFailed> =>
  Effect.reduce(
    mutants,
    () => start,
    (progress, mutant) =>
      Effect.map(soloOutcomeOf(ctx, mutant, progress.previous), (outcome): Progress => ({
        previous: [mutant],
        outcomes: [...progress.outcomes, outcome],
      })),
  )

const sharedProgressOf = (
  ctx: CallContext,
  mutants: ReadonlyArray<Mutant>,
  progress: Progress,
): Effect.Effect<Progress, CompilerFailed> =>
  Effect.flatMap(sharedOutcomesOf(ctx, mutants, progress.previous), (outcomes) =>
    Option.match(outcomes, {
      onNone: () => soloChainOf(ctx, mutants, { previous: mutants, outcomes: progress.outcomes }),
      onSome: (shared) => Effect.succeed<Progress>({ previous: mutants, outcomes: [...progress.outcomes, ...shared] }),
    }))

const mutantsOf = (byId: HashMap.HashMap<string, Mutant>, ids: ReadonlyArray<string>): ReadonlyArray<Mutant> =>
  Arr.getSomes(Arr.map(ids, (id) => HashMap.get(byId, id)))

const roundProgressOf = (
  ctx: CallContext,
  byId: HashMap.HashMap<string, Mutant>,
  progress: Progress,
  round: CheckRound,
): Effect.Effect<Progress, CompilerFailed> =>
  Match.valueTags(round, {
    SoloRound: (solo) => soloChainOf(ctx, mutantsOf(byId, [solo.id]), progress),
    SharedRound: (shared) => sharedProgressOf(ctx, mutantsOf(byId, shared.ids), progress),
  })

const decodePlanCheckRoundsCommand = S.decodeEffect(PlanCheckRoundsCommand)

const roundsOf = (
  ctx: CallContext,
  mutants: ReadonlyArray<Mutant>,
): Effect.Effect<CheckRounds, DuplicateMutantIds> =>
  Effect.mapBoth(
    decodePlanCheckRoundsCommand({
      _tag: 'PlanCheckRoundsCommand',
      candidates: Arr.map(mutants, (mutant) => ({
        id: mutant.id,
        fileName: ctx.steps.resolveFileName(mutant.fileName),
        eligible: Option.exists(HashMap.get(ctx.originals, mutant.id), eligibleOn),
      })),
    }),
    {
      onFailure: (issue) => DuplicateMutantIds.make({ detail: issue.message }),
      onSuccess: (command) => decided(planCheckRounds(command)),
    },
  )

const inInputOrder = (mutants: ReadonlyArray<Mutant>, outcomes: ReadonlyArray<Outcome>): ReadonlyArray<Outcome> => {
  const byId = HashMap.fromIterable(Arr.map(outcomes, (outcome) => [outcome.check.mutantId, outcome] as const))
  return Arr.getSomes(Arr.map(mutants, (mutant) => HashMap.get(byId, mutant.id)))
}

export const check: {
  (
    mutants: readonly Checker.CheckerMutantWire[],
  ): (self: TSCompiler) => Effect.Effect<ReadonlyArray<MutantCheck>, CompilerError>
  (
    self: TSCompiler,
    mutants: readonly Checker.CheckerMutantWire[],
  ): Effect.Effect<ReadonlyArray<MutantCheck>, CompilerError>
} = dual(
  2,
  Effect.fn(SpanTaxonomy.Spans.typescriptCheckerCompilerCheck.name)(function*(
    self: TSCompiler,
    mutants: readonly Checker.CheckerMutantWire[],
  ): Effect.fn.Return<ReadonlyArray<MutantCheck>, CompilerError> {
    const rt = runtimeOf(self)
    const steps = checkStepsOf(rt)
    yield* Effect.annotateCurrentSpan({
      'stryker.mutants.count': mutants.length,
      'stryker.mutants.ids': Arr.map(mutants, (mutant) => mutant.id).join(','),
    })
    yield* Ref.set(rt.tally, emptyTally)
    const state = yield* SynchronizedRef.get(rt.state)
    const typescriptChecker = yield* checkerSettings(rt.options)
    // The baseline comparison checks the whole snapshot, so no unrelated edits may share it.
    const mode = HashMap.size(state.baseline) > 0 ? 'always' : importerCheckOf({ typescriptChecker })
    yield* steps.resetMutatedFiles(state.lastMutants)
    yield* steps.refreshSnapshot(Arr.dedupe([...state.lastMutatedFileNames, ...fileNamesOf(steps, mutants)]))
    const originals = yield* originalsOf(steps, mode, mutants)
    const ctx: CallContext = { self, rt, steps, state, originals }
    const byId = HashMap.fromIterable(Arr.map(mutants, (mutant) => [mutant.id, mutant] as const))
    const rounds = yield* roundsOf(ctx, mutants)
    const progress = yield* Effect.reduce(
      rounds,
      (): Progress => ({ previous: [], outcomes: [] }),
      (current, round) => roundProgressOf(ctx, byId, current, round),
    )
    const outcomes = inInputOrder(mutants, progress.outcomes)
    const checked = yield* classifyBatchTce(
      rt,
      state.tsconfigFile,
      mutants,
      Arr.map(outcomes, (outcome) => outcome.check),
    )
    yield* SynchronizedRef.update(rt.state, (prev) => ({
      ...prev,
      lastMutants: [...progress.previous],
      lastMutatedFileNames: fileNamesOf(steps, progress.previous),
    }))
    const failed = Arr.filter(checked, (entry) => entry.diagnostics.length > 0)
    const equivalentToOriginal = Arr.filter(checked, (entry) => entry.tce === 'original').length
    const duplicateAtSite = Arr.filter(checked, (entry) => entry.tce === 'sibling').length
    const tally = yield* Ref.get(rt.tally)
    yield* Effect.annotateCurrentSpan({
      'typescript.diagnostics.count': Arr.reduce(checked, 0, (total, entry) => total + entry.diagnostics.length),
      'typescript.compile_errors.count': failed.length,
      'typescript.tce.equivalent_to_original.count': equivalentToOriginal,
      'typescript.tce.duplicate_at_site.count': duplicateAtSite,
      'typescript.counts.schema_version': 1,
      'typescript.snapshot_updates.count': tally.snapshotUpdates,
      'typescript.resplices.count': tally.resplices,
      'typescript.tce_builds.count': tally.tceBuilds,
      'typescript.tce.ms': tally.tceMs,
      ...shortcutCountsOf({ importerCheck: mode, decisions: Arr.map(outcomes, (outcome) => outcome.decision) }),
    })
    yield* annotateDiagnosticSample(Arr.flatten(Arr.map(failed, (entry) => entry.diagnostics)))
    return checked
  }),
)
