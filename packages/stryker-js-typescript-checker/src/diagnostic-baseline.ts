import * as Boolean from 'effect/Boolean'
import type { Diagnostic } from 'typescript/unstable/async'
import type { Span } from './edit-site.schema.js'

interface Edit extends Span {
  readonly fileName: string
  readonly delta: number
}

interface Comparison {
  readonly baseline: readonly Diagnostic[]
  readonly current: readonly Diagnostic[]
  readonly edit: Edit
}

const shiftFor = (error: Diagnostic, edit: Edit): number =>
  Boolean.and(error.fileName === edit.fileName, error.pos >= edit.end) ? edit.delta : 0

type Identity = readonly [string | undefined, number, number, number, string, Identity[], Identity[]]

const identityOf = (error: Diagnostic, edit?: Edit): Identity => {
  const shift = edit === undefined ? 0 : shiftFor(error, edit)
  return [
    error.fileName,
    error.pos + shift,
    error.end + shift,
    error.code,
    error.text,
    childrenOf(error.messageChain, edit),
    childrenOf(error.relatedInformation, edit),
  ]
}

const childrenOf = (children: readonly Diagnostic[] | undefined, edit?: Edit) =>
  (children ?? []).map((child) => identityOf(child, edit))

const unaffected = (error: Diagnostic, edit: Edit) =>
  Boolean.or(error.fileName !== edit.fileName, Boolean.or(error.end <= edit.start, error.pos >= edit.end))

const countOf = (counts: ReadonlyMap<string, number>, key: string) => counts.get(key) ?? 0

export const introducedErrors = ({ baseline, current, edit }: Comparison): readonly Diagnostic[] => {
  // Replaced text has no reliable correspondence. Duplicate diagnostics cancel one for one.
  const counts = new Map<string, number>()
  baseline.filter((error) => unaffected(error, edit)).forEach((error) => {
    const key = JSON.stringify(identityOf(error, edit))
    counts.set(key, countOf(counts, key) + 1)
  })
  return current.filter((error) => {
    const key = JSON.stringify(identityOf(error))
    const remaining = countOf(counts, key)
    if (remaining === 0) return true
    counts.set(key, remaining - 1)
    return false
  })
}
