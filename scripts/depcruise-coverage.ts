#!/usr/bin/env -S deno run --config=scripts/deno.json

import { parseArgs } from '@std/cli/parse-args'

type PathSpec = string | readonly string[] | undefined

interface Side {
  readonly path?: PathSpec
  readonly pathNot?: PathSpec
  readonly [key: string]: unknown
}

interface Rule {
  readonly name?: string
  readonly severity?: string
  readonly from?: Side
  readonly module?: Side
  readonly to?: Side & { readonly couldNotResolve?: boolean }
}

interface Dependency {
  readonly resolved: string
  readonly couldNotResolve: boolean
}

interface Module {
  readonly source: string
  readonly dependencies: readonly Dependency[]
}

interface Violation {
  readonly rule: { readonly name: string; readonly severity: string }
}

interface Transpiler {
  readonly name: string
  readonly available: boolean
  readonly currentVersion: string
}

interface CruiseResult {
  readonly modules: readonly Module[]
  readonly summary: {
    readonly totalCruised: number
    readonly totalDependenciesCruised?: number
    readonly violations: readonly Violation[]
    readonly ruleSetUsed?: {
      readonly forbidden?: readonly Rule[]
      readonly allowed?: readonly Rule[]
      readonly required?: readonly Rule[]
    }
    readonly environment?: { readonly transpilersFound?: readonly Transpiler[] }
  }
}

const usage = [
  'usage: depcruise --config <config> --output-type json <roots...> | depcruise-coverage.ts',
  'Fails (exit 1) when the cruise could not have caught a violation: no own module cruised, no TypeScript',
  'transpiler, a rule whose from/module path matches no module, or unresolved imports no error rule owns.',
  'Prints per rule: severity, modules its from side matches, violations raised. Exit 2: bad input.',
].join('\n')

const args = parseArgs(Deno.args, { boolean: ['help'] })
if (args.help) {
  console.log(usage)
  Deno.exit(0)
}

const asList = (spec: PathSpec): readonly string[] => {
  if (spec === undefined) return []
  return typeof spec === 'string' ? [spec] : spec
}

interface CompiledSide {
  readonly path: readonly RegExp[]
  readonly pathNot: readonly RegExp[]
}

const compilePatterns = (patterns: PathSpec): readonly RegExp[] => asList(patterns).map((p) => new RegExp(p))

const compileSide = (side: Side): CompiledSide => ({
  path: compilePatterns(side.path),
  pathNot: compilePatterns(side.pathNot),
})

const matchesCompiled = (side: CompiledSide, source: string): boolean =>
  (side.path.length === 0 || side.path.some((p) => p.test(source))) &&
  side.pathNot.every((p) => !p.test(source))

const restrictsByPath = (side: Side | undefined): side is Side =>
  side !== undefined && (side.path !== undefined || side.pathNot !== undefined)

const text = await new Response(Deno.stdin.readable).text()
let result: CruiseResult
try {
  result = JSON.parse(text) as CruiseResult
  if (!Array.isArray(result.modules) || result.summary === undefined) throw new Error('shape')
} catch {
  console.error(`input is not a dependency-cruiser JSON result (--output-type json)\n${usage}`)
  Deno.exit(2)
}

const findings: string[] = []
const notes: string[] = []
const sources = result.modules.map((m) => m.source)
const localSources = sources.filter((s) => !s.includes('node_modules/'))

if (result.summary.totalCruised === 0 || localSources.length === 0) {
  findings.push('the cruise read no module of your own: check the roots and the exclude option')
} else if (result.summary.totalDependenciesCruised === 0) {
  findings.push(
    'the cruise followed no import at all: check the roots, exclude, and that the transpilers are installed',
  )
}

const tsLike = localSources.filter((s) => /\.(c|m)?tsx?$/.test(s))
const typescript = result.summary.environment?.transpilersFound?.find((t) => t.name === 'typescript')
if (tsLike.length > 0 && (typescript === undefined || !typescript.available)) {
  findings.push(
    'dependency-cruiser found no TypeScript transpiler beside itself: it skips every .ts file and still passes ' +
      '(install typescript where the cruiser resolves it; `depcruise --info` lists it)',
  )
}

const rules: readonly Rule[] = [
  ...(result.summary.ruleSetUsed?.forbidden ?? []),
  ...(result.summary.ruleSetUsed?.allowed ?? []),
  ...(result.summary.ruleSetUsed?.required ?? []),
]

const violationsByRule = new Map<string, number>()
for (const v of result.summary.violations) {
  violationsByRule.set(v.rule.name, (violationsByRule.get(v.rule.name) ?? 0) + 1)
}

const ownsUnresolvable = (result.summary.ruleSetUsed?.forbidden ?? []).some((r) =>
  r.to?.couldNotResolve === true && r.severity === 'error' && !restrictsByPath(r.from) && !restrictsByPath(r.module)
)
const unresolved: string[] = []
let unresolvedCount = 0
for (const m of result.modules) {
  for (const d of m.dependencies) {
    if (!d.couldNotResolve) continue
    unresolvedCount++
    if (unresolved.length < 5) unresolved.push(`${m.source} -> ${d.resolved}`)
  }
}
if (unresolvedCount > 0 && !ownsUnresolvable) {
  findings.push(
    `${unresolvedCount} import(s) could not be resolved and no error rule owns them (to.couldNotResolve): ` +
      `every to.path rule misses those edges. First: ${unresolved.join(', ')}`,
  )
}

const rows: string[] = []
for (const [index, rule] of rules.entries()) {
  const name = rule.name ?? `(unnamed rule #${index})`
  const side = restrictsByPath(rule.from) ? rule.from : restrictsByPath(rule.module) ? rule.module : undefined
  const compiled = side === undefined ? undefined : compileSide(side)
  const matched = compiled === undefined ? 0 : sources.filter((s) => matchesCompiled(compiled, s)).length
  const raised = violationsByRule.get(name) ?? 0
  const forbidsExistence = rule.to !== undefined && Object.keys(rule.to).length === 0
  const kind = forbidsExistence ? 'guard' : 'rule'
  rows.push(`${name}\t${kind}\t${rule.severity ?? 'warn'}\t${side === undefined ? 'all' : matched}\t${raised}`)
  if (rule.severity !== 'error') {
    findings.push(
      `rule ${name}: severity ${rule.severity ?? 'warn'} never fails the gate; only error rules hold a boundary`,
    )
  }
  const toPaths = asList(rule.to?.path)
  const toMatcher = toPaths.length > 0 && !toPaths.some((p) => /\$\d/.test(p)) ? compilePatterns(toPaths) : undefined
  if (
    toMatcher !== undefined &&
    !sources.some((s) => matchesCompiled({ path: toMatcher, pathNot: [] }, s))
  ) {
    notes.push(
      `rule ${name}: its to.path matches no cruised module; a ban nobody imports yet is fine, a path left by a rename is dead`,
    )
  }
  if (compiled === undefined) continue
  if (forbidsExistence) {
    if (sources.filter((s) => matchesCompiled({ path: compiled.path, pathNot: [] }, s)).length === 0) {
      findings.push(`guard ${name}: its from.path matches no cruised module, so the area it fences does not exist`)
    }
  } else if (matched === 0) {
    findings.push(`rule ${name}: its from/module side matches no cruised module, so it can never fire`)
  }
}

console.log(
  `cruised ${result.summary.totalCruised} modules (${tsLike.length} TypeScript of your own)` +
    (typescript === undefined
      ? ''
      : `; typescript transpiler: ${typescript.available ? typescript.currentVersion : 'MISSING'}`),
)
console.log(`unresolved imports: ${unresolvedCount}${ownsUnresolvable ? ' (owned by a couldNotResolve rule)' : ''}`)
console.log('rule\tkind\tseverity\tfrom-matches\tviolations')
for (const row of rows) console.log(row)
for (const note of notes) console.error(`NOTE ${note}`)

if (findings.length > 0) {
  for (const f of findings) console.error(`FAIL ${f}`)
  Deno.exit(1)
}
