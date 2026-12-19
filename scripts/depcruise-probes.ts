#!/usr/bin/env -S deno run --config=scripts/deno.json --allow-read=. --allow-write=. --allow-run=bin/depcruise

import { parseArgs } from '@std/cli/parse-args'
import { fromFileUrl } from '@std/path'

const usage = [
  'usage: depcruise-probes.ts [--help]',
  "Proves every rule in .dependency-cruiser.cjs fires by planting a violation in a folder on the rule's from side,",
  'running depcruise on the planted file alone, deleting the file, and exiting 0 only when the expected rule fired.',
  'The cycle rule is proved with a planted two-file fixture written under the probe folder and removed afterwards,',
  'and its type-only counterpart must not fire.',
].join('\n')

const args = parseArgs(Deno.args, { boolean: ['help'] })
if (args.help) {
  console.log(usage)
  Deno.exit(0)
}

const root = fromFileUrl(new URL('..', import.meta.url)).replace(/\/$/, '')
const depcruise = `${root}/bin/depcruise`
const config = '.dependency-cruiser.cjs'
const probeExt = '.ts'
const runtimeCycleRule = 'no-runtime-cycle'
const decoder = new TextDecoder()

interface Violation {
  readonly from: string
  readonly rule: { readonly name: string }
}

interface ProbeResult {
  readonly summary: { readonly violations: readonly Violation[] }
}

const cruise = async (files: readonly string[]): Promise<ProbeResult> => {
  const out = await new Deno.Command(depcruise, {
    args: ['--config', config, '--output-type', 'json', ...files],
    cwd: root,
    stdout: 'piped',
    stderr: 'piped',
  }).output()
  const text = decoder.decode(out.stdout)
  if (text.trim() === '') {
    throw new Error(`depcruise produced no JSON: ${decoder.decode(out.stderr)}`)
  }
  return JSON.parse(text) as ProbeResult
}

const onProbe = (result: ProbeResult, files: readonly string[]): readonly Violation[] =>
  result.summary.violations.filter((v) => files.some((f) => v.from === f || v.from.endsWith(`/${f}`)))

interface Probe {
  readonly rule: string
  readonly dir: string
  readonly specifier: string
}

const probes: readonly Probe[] = [
  {
    rule: 'no-unresolvable-import',
    dir: 'packages/stryker-js/src',
    specifier: './__missing_boundary_probe__.js',
  },
  {
    rule: 'no-dev-dependency-in-production-code',
    dir: 'packages/stryker-js-instrumenter/src',
    specifier: 'oxlint',
  },
  {
    rule: 'package-reaches-no-other-package-internals',
    dir: 'packages/stryker-js/src',
    specifier: '../../stryker-js-instrumenter/src/mod',
  },
  {
    rule: 'e2e-reaches-no-stryker-implementation',
    dir: 'test/e2e/tests',
    specifier: '@systemfsoftware/stryker-js',
  },
  {
    rule: 'e2e-reaches-no-stryker-implementation',
    dir: 'test/e2e-core/src',
    specifier: '@systemfsoftware/stryker-js',
  },
  {
    rule: 'ignorer-kit-root-reaches-no-parser',
    dir: 'packages/ignorers/kit/src',
    specifier: 'oxc-parser',
  },
]

const failures: string[] = []
const removePlanted = async (rel: string): Promise<void> => {
  await Deno.remove(`${root}/${rel}`).catch((error) => {
    if (!(error instanceof Deno.errors.NotFound)) throw error
  })
}

for (const probe of probes) {
  const rel = `${probe.dir}/__boundary_probe__${probeExt}`
  const file = `${root}/${rel}`
  try {
    await Deno.writeTextFile(file, `import ${JSON.stringify(probe.specifier)}\nexport {}\n`, { createNew: true })
  } catch (error) {
    console.error(`cannot write ${rel} (delete a leftover from an interrupted run by hand): ${error}`)
    Deno.exit(2)
  }
  try {
    const violations = onProbe(await cruise([rel]), [rel])
    const names = violations.map((v) => v.rule.name)
    if (names.includes(probe.rule)) {
      console.log(`fired ${probe.rule} for ${rel} importing ${probe.specifier}`)
    } else {
      failures.push(
        `${probe.rule} did not fire for ${rel} importing ${probe.specifier} (reported ${
          names.length === 0 ? 'nothing' : names.join('; ')
        })`,
      )
    }
  } catch (error) {
    throw new Error(`depcruise failed for ${rel}: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    await removePlanted(rel)
  }
}

const cycleDir = 'packages/stryker-js/src'
const cycleA = `${cycleDir}/__boundary_cycle_probe_a${probeExt}`
const cycleB = `${cycleDir}/__boundary_cycle_probe_b${probeExt}`
const typeCycleA = `${cycleDir}/__boundary_type_cycle_probe_a${probeExt}`
const typeCycleB = `${cycleDir}/__boundary_type_cycle_probe_b${probeExt}`
const mixedCycleA = `${cycleDir}/__boundary_mixed_cycle_probe_a${probeExt}`
const mixedCycleB = `${cycleDir}/__boundary_mixed_cycle_probe_b${probeExt}`

const planted = [
  { rel: cycleA, body: `import { b } from './__boundary_cycle_probe_b'\nexport const a = (): number => b()\n` },
  { rel: cycleB, body: `import { a } from './__boundary_cycle_probe_a'\nexport const b = (): number => a()\n` },
  {
    rel: typeCycleA,
    body: `import type { TypeB } from './__boundary_type_cycle_probe_b'\nexport type TypeA = { b: TypeB }\n`,
  },
  {
    rel: typeCycleB,
    body: `import type { TypeA } from './__boundary_type_cycle_probe_a'\nexport type TypeB = { a: TypeA }\n`,
  },
  {
    rel: mixedCycleA,
    body:
      `import { b } from './__boundary_mixed_cycle_probe_b'\nexport const a = (): number => b()\nexport type MixedTypeA = { b: typeof b }\n`,
  },
  {
    rel: mixedCycleB,
    body:
      `import { type MixedTypeA } from './__boundary_mixed_cycle_probe_a'\nexport const b = (): number => 1\nexport type MixedTypeB = { a: MixedTypeA }\n`,
  },
]

const written: string[] = []
try {
  for (const file of planted) {
    await Deno.writeTextFile(`${root}/${file.rel}`, file.body, { createNew: true })
    written.push(file.rel)
  }
  const runtimeViolations = onProbe(await cruise([cycleA, cycleB]), [cycleA, cycleB])
  if (runtimeViolations.some((v) => v.rule.name === runtimeCycleRule)) {
    console.log(`fired ${runtimeCycleRule} for ${cycleA} <-> ${cycleB}`)
  } else {
    failures.push(`${runtimeCycleRule} did not fire for a two-file runtime import cycle`)
  }
  const typeViolations = onProbe(await cruise([typeCycleA, typeCycleB]), [typeCycleA, typeCycleB])
  if (typeViolations.length > 0) {
    failures.push(
      `type-only cycle fixture raised ${typeViolations.map((v) => v.rule.name).join('; ')}`,
    )
  } else {
    console.log('allowed type-only import cycle as expected')
  }
  const mixedViolations = onProbe(await cruise([mixedCycleA, mixedCycleB]), [mixedCycleA, mixedCycleB])
  if (mixedViolations.length > 0) {
    failures.push(`mixed runtime/type-only cycle fixture raised ${mixedViolations.map((v) => v.rule.name).join('; ')}`)
  } else {
    console.log('allowed mixed runtime/type-only import cycle as expected')
  }
} catch (error) {
  throw new Error(`depcruise failed for the cycle fixture: ${error instanceof Error ? error.message : String(error)}`)
} finally {
  for (const rel of written) {
    await removePlanted(rel)
  }
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`OPEN: ${failure}`)
  Deno.exit(1)
}
console.log(`every rule fired: ${probes.length + 1} probes passed`)
