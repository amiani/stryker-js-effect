import { describe } from '@systemfsoftware/vitest'
import * as Arbitrary from 'effect/Arbitrary'
import * as Arr from 'effect/Array'
import * as Boolean from 'effect/Boolean'
import * as Option from 'effect/Option'
import * as Result from 'effect/Result'
import * as S from 'effect/Schema'
import type { SourceFile } from 'typescript/unstable/ast'
import { createVirtualFileSystem } from 'typescript/unstable/fs'
import { API } from 'typescript/unstable/sync'

import { admitImporterShortcut } from '../admit-importer-shortcut.workflow.js'
import { DecideImporterShortcutCommand } from '../CheckerCommands.schema.js'
import { type EditSiteFacts, editSiteFactsOf, type FunctionLikeFacts, type Span } from '../edit-site.schema.js'
import {
  type ImporterShortcutDecision,
  ImportersRechecked,
  type ShortcutClause,
  ShortcutTaken,
  type ShortcutTree,
} from '../ImporterShortcut.schema.js'

interface Knobs {
  readonly offset: number
  readonly kind: number
  readonly header: string
  readonly delta: number
}

interface Overrides {
  readonly typescriptModule?: boolean
  readonly declaresGlobal?: boolean
  readonly moduleReference?: boolean
  readonly syntaxErrors?: boolean
}

const OFFSET = Arbitrary.schema(S.Int.check(S.isBetween({ minimum: 0, maximum: 10_000 })))
const KIND = Arbitrary.schema(S.Int.check(S.isBetween({ minimum: 0, maximum: 1_000 })))
const HEADER = Arbitrary.schema(S.String)
const DELTA = Arbitrary.schema(S.Int.check(S.isBetween({ minimum: 0, maximum: 8 })))

const SPAN_START = 10
const SPAN_END = 12
const BODY_START = 8
const BODY_END = 20

const factsAt = (
  knobs: Knobs,
  startOffset: number,
  bodyStartOffset: number,
  bodyEndOffset: number,
  bodyIndependentSignature: boolean,
  header: string,
  blockBody = true,
): FunctionLikeFacts => ({
  kind: knobs.kind,
  start: knobs.offset + startOffset,
  bodyStart: knobs.offset + bodyStartOffset,
  bodyEnd: knobs.offset + bodyEndOffset,
  header,
  blockBody,
  bodyIndependentSignature,
})

const outerOf = (knobs: Knobs, bodyEndOffset: number): FunctionLikeFacts =>
  factsAt(knobs, 0, BODY_START, bodyEndOffset, true, knobs.header)

const originalSite = (
  knobs: Knobs,
  enclosing: ReadonlyArray<FunctionLikeFacts>,
  overrides: Overrides = {},
): EditSiteFacts => ({
  span: { start: knobs.offset + SPAN_START, length: SPAN_END - SPAN_START },
  typescriptModule: true,
  declaresGlobal: false,
  syntaxErrors: false,
  moduleReference: false,
  enclosing,
  ...overrides,
})

const mutatedSite = (
  knobs: Knobs,
  enclosing: ReadonlyArray<FunctionLikeFacts>,
  overrides: Overrides = {},
): EditSiteFacts => ({
  span: { start: knobs.offset + SPAN_START, length: SPAN_END - SPAN_START + knobs.delta },
  typescriptModule: true,
  declaresGlobal: false,
  syntaxErrors: false,
  moduleReference: false,
  enclosing,
  ...overrides,
})

const outsideBodyCommand = (knobs: Knobs): DecideImporterShortcutCommand =>
  DecideImporterShortcutCommand.make({
    compiledElsewhere: false,
    original: originalSite(knobs, [factsAt(knobs, 0, BODY_START, SPAN_END - 1, true, knobs.header)]),
    mutated: mutatedSite(knobs, [outerOf(knobs, BODY_END + knobs.delta)]),
  })

const dependentSignatureCommand = (knobs: Knobs): DecideImporterShortcutCommand =>
  DecideImporterShortcutCommand.make({
    compiledElsewhere: false,
    original: originalSite(knobs, [factsAt(knobs, 0, BODY_START, BODY_END, false, knobs.header)]),
    mutated: mutatedSite(knobs, [outerOf(knobs, BODY_END + knobs.delta)]),
  })

const originalModuleCommand = (knobs: Knobs): DecideImporterShortcutCommand =>
  DecideImporterShortcutCommand.make({
    compiledElsewhere: false,
    original: originalSite(knobs, [outerOf(knobs, BODY_END)], { typescriptModule: false }),
    mutated: mutatedSite(knobs, [outerOf(knobs, BODY_END + knobs.delta)]),
  })

const originalReferenceCommand = (knobs: Knobs): DecideImporterShortcutCommand =>
  DecideImporterShortcutCommand.make({
    compiledElsewhere: false,
    original: originalSite(knobs, [outerOf(knobs, BODY_END)], { moduleReference: true }),
    mutated: mutatedSite(knobs, [outerOf(knobs, BODY_END + knobs.delta)]),
  })

const sharedFileCommand = (knobs: Knobs): DecideImporterShortcutCommand =>
  DecideImporterShortcutCommand.make({
    compiledElsewhere: true,
    original: originalSite(knobs, [outerOf(knobs, BODY_END)]),
    mutated: mutatedSite(knobs, [outerOf(knobs, BODY_END + knobs.delta)]),
  })

const mutatedModuleCommand = (knobs: Knobs): DecideImporterShortcutCommand =>
  DecideImporterShortcutCommand.make({
    compiledElsewhere: false,
    original: originalSite(knobs, [outerOf(knobs, BODY_END)]),
    mutated: mutatedSite(knobs, [outerOf(knobs, BODY_END + knobs.delta)], { typescriptModule: false }),
  })

const mutatedReferenceCommand = (knobs: Knobs): DecideImporterShortcutCommand =>
  DecideImporterShortcutCommand.make({
    compiledElsewhere: false,
    original: originalSite(knobs, [outerOf(knobs, BODY_END)]),
    mutated: mutatedSite(knobs, [outerOf(knobs, BODY_END + knobs.delta)], { moduleReference: true }),
  })

const originalSyntaxCommand = (knobs: Knobs): DecideImporterShortcutCommand =>
  DecideImporterShortcutCommand.make({
    compiledElsewhere: false,
    original: originalSite(knobs, [outerOf(knobs, BODY_END)], { syntaxErrors: true }),
    mutated: mutatedSite(knobs, [outerOf(knobs, BODY_END + knobs.delta)]),
  })

const mutatedSyntaxCommand = (knobs: Knobs): DecideImporterShortcutCommand =>
  DecideImporterShortcutCommand.make({
    compiledElsewhere: false,
    original: originalSite(knobs, [outerOf(knobs, BODY_END)]),
    mutated: mutatedSite(knobs, [outerOf(knobs, BODY_END + knobs.delta)], { syntaxErrors: true }),
  })

const BODY_ENDS = ['before-last-character', 'on-last-character'] as const

const unmatchedMutatedCommand = (knobs: Knobs): DecideImporterShortcutCommand =>
  DecideImporterShortcutCommand.make({
    compiledElsewhere: false,
    original: originalSite(knobs, [outerOf(knobs, BODY_END)]),
    mutated: mutatedSite(knobs, []),
  })

const lengthDriftCommand = (knobs: Knobs): DecideImporterShortcutCommand =>
  DecideImporterShortcutCommand.make({
    compiledElsewhere: false,
    original: originalSite(knobs, [outerOf(knobs, BODY_END)]),
    mutated: mutatedSite(knobs, [outerOf(knobs, BODY_END + knobs.delta + 1)]),
  })

const headerDriftCommand = (knobs: Knobs): DecideImporterShortcutCommand =>
  DecideImporterShortcutCommand.make({
    compiledElsewhere: false,
    original: originalSite(knobs, [outerOf(knobs, BODY_END)]),
    mutated: mutatedSite(knobs, [factsAt(knobs, 0, BODY_START, BODY_END + knobs.delta, true, knobs.header + 'x')]),
  })

interface ClauseCase {
  readonly clause: ShortcutClause
  readonly tree: ShortcutTree
  readonly build: (knobs: Knobs) => DecideImporterShortcutCommand
}

const CLAUSE_CASES: ReadonlyArray<ClauseCase> = [
  { clause: 'outside-function-body', tree: 'original', build: outsideBodyCommand },
  { clause: 'body-dependent-signature', tree: 'original', build: dependentSignatureCommand },
  { clause: 'not-typescript-module', tree: 'original', build: originalModuleCommand },
  { clause: 'module-reference', tree: 'original', build: originalReferenceCommand },
  { clause: 'syntax-error', tree: 'original', build: originalSyntaxCommand },
  { clause: 'shared-file', tree: 'original', build: sharedFileCommand },
  { clause: 'not-typescript-module', tree: 'mutated', build: mutatedModuleCommand },
  { clause: 'module-reference', tree: 'mutated', build: mutatedReferenceCommand },
  { clause: 'syntax-error', tree: 'mutated', build: mutatedSyntaxCommand },
  { clause: 'body-dependent-signature', tree: 'mutated', build: unmatchedMutatedCommand },
  { clause: 'outside-function-body', tree: 'mutated', build: lengthDriftCommand },
]

const CASE_INDEX = Arbitrary.schema(
  S.Int.check(S.isBetween({ minimum: 0, maximum: CLAUSE_CASES.length - 1 })),
)

const knobsOf = ([offset, kind, header, delta]: readonly [number, number, string, number]): Knobs => ({
  offset,
  kind,
  header,
  delta,
})

const rechecked = (decision: ImporterShortcutDecision, clause: ShortcutClause, tree: ShortcutTree): boolean =>
  S.is(ImportersRechecked)(decision) && decision.clause === clause && decision.tree === tree

const succeeded = (decision: ImporterShortcutDecision): boolean => S.is(ShortcutTaken)(decision)

const holdsRechecked = (
  decision: Result.Result<ImporterShortcutDecision, never>,
  clause: ShortcutClause,
  tree: ShortcutTree,
): boolean => Result.match(decision, { onFailure: () => false, onSuccess: (value) => rechecked(value, clause, tree) })

const holdsSucceeded = (decision: Result.Result<ImporterShortcutDecision, never>): boolean =>
  Result.match(decision, { onFailure: () => false, onSuccess: succeeded })

const TSCONFIG = '/law/tsconfig.json'
const SITE = '/law/site.ts'
const TSCONFIG_TEXT = JSON.stringify({
  compilerOptions: { noEmit: true, target: 'es2022', module: 'esnext', types: [] },
})
const tsCompiled = new Map<string, Option.Option<SourceFile>>()

const compileSite = (fileName: string, text: string): Option.Option<SourceFile> => {
  const api = new API({ fs: createVirtualFileSystem({ [TSCONFIG]: TSCONFIG_TEXT, [fileName]: text }) })
  const snapshot = api.updateSnapshot({ openProjects: [TSCONFIG] })
  const sourceFile = Option.flatMap(
    Option.fromUndefinedOr(snapshot.getProject(TSCONFIG)),
    (project) => Option.fromUndefinedOr(project.program.getSourceFile(fileName)),
  )
  api.close()
  return sourceFile
}

const compiledSiteOf = (fileName: string, text: string): Option.Option<SourceFile> => {
  const key = JSON.stringify([fileName, text])
  const known = tsCompiled.get(key)
  if (known !== undefined) return known
  const sourceFile = compileSite(fileName, text)
  tsCompiled.set(key, sourceFile)
  return sourceFile
}

const readSiteFile = <A>(fileName: string, text: string, read: (sourceFile: SourceFile) => A): Option.Option<A> =>
  Option.map(compiledSiteOf(fileName, text), read)

const readSite = <A>(text: string, read: (sourceFile: SourceFile) => A): Option.Option<A> =>
  readSiteFile(SITE, text, read)

const admitsFacts = (facts: EditSiteFacts): boolean =>
  Result.match(
    admitImporterShortcut(
      DecideImporterShortcutCommand.make({ original: facts, mutated: facts, compiledElsewhere: false }),
    ),
    {
      onFailure: () => false,
      onSuccess: S.is(ShortcutTaken),
    },
  )

const EDIT_SHAPES = {
  function: { header: 'export function f(x: number): number ', tail: '\n' },
  method: { header: 'export class C {\n  m(x: number): number ', tail: '\n}\n' },
  arrow: { header: 'export const f = (x: number): number => ', tail: '\n' },
} as const
const EditShape = Arbitrary.schema(S.Literals(['function', 'method', 'arrow']))
type EditShape = 'function' | 'method' | 'arrow'
const EDIT_BODY = '{\n  return x + 1\n}'

interface EditSiteText {
  readonly text: string
  readonly bodyStart: number
  readonly closingBrace: number
}

const editSiteOf = (shape: EditShape, later: number): EditSiteText => {
  const { header, tail } = EDIT_SHAPES[shape]
  const bodyStart = header.length
  const later_ = Arr.makeBy(later, (index) => `export function g${index}(): number {\n  return ${index}\n}\n`).join(
    '',
  )
  return {
    text: header + EDIT_BODY + tail + later_,
    bodyStart,
    closingBrace: bodyStart + EDIT_BODY.length - 1,
  }
}

const EditOffset = Arbitrary.schema(S.Int.check(S.isBetween({ minimum: 0, maximum: EDIT_BODY.length })))

const editSpanOf = (site: EditSiteText, from: number, to: number): Span => ({
  start: site.bodyStart + Math.min(from, to),
  end: site.bodyStart + Math.max(from, to),
})

describe('admitImporterShortcut', (it) => {
  it.prop(
    '∀case_FirstFailingCheck_≡NamedClauseAndTree',
    {
      of: [CASE_INDEX, OFFSET, KIND, HEADER, DELTA],
      subject: admitImporterShortcut,
      cover: {
        originalClause: [
          (index, _offset, _kind, _header, _delta) => typeof index === 'number' && index < 6,
          0.05,
        ],
        mutatedClause: [
          (index, _offset, _kind, _header, _delta) => typeof index === 'number' && index >= 6,
          0.05,
        ],
      },
    },
    (subject, [index, offset, kind, header, delta]) => {
      const chosen = CLAUSE_CASES[index]
      if (chosen === undefined) return false
      return holdsRechecked(subject(chosen.build(knobsOf([offset, kind, header, delta]))), chosen.clause, chosen.tree)
    },
  )

  it.prop(
    '∀knobs_AllChecksHold_≡ShortcutTakenOnlyWhileTheMutatedMatchSurvives',
    {
      of: [OFFSET, KIND, HEADER, DELTA],
      subject: admitImporterShortcut,
      cover: {
        atZeroDelta: [
          (_offset, _kind, _header, delta) => typeof delta === 'number' && delta === 0,
          0.05,
        ],
        pastZeroDelta: [(_offset, _kind, _header, delta) => typeof delta === 'number' && delta > 0, 0.05],
      },
    },
    (subject, [offset, kind, header, delta]) => {
      const knobs = knobsOf([offset, kind, header, delta])
      const allChecksHold = DecideImporterShortcutCommand.make({
        compiledElsewhere: false,
        original: originalSite(knobs, [outerOf(knobs, BODY_END)]),
        mutated: mutatedSite(knobs, [outerOf(knobs, BODY_END + knobs.delta)]),
      })
      const mutatedFailsToMatch = DecideImporterShortcutCommand.make({
        compiledElsewhere: false,
        original: originalSite(knobs, [outerOf(knobs, BODY_END)]),
        mutated: mutatedSite(knobs, []),
      })
      return Boolean.and(
        holdsSucceeded(subject(allChecksHold)),
        holdsRechecked(subject(mutatedFailsToMatch), 'body-dependent-signature', 'mutated'),
      )
    },
  )

  it.prop(
    '∀knobs_HeaderDiffers_≡RecheckedBodyDependentSignatureOnMutated',
    {
      of: [OFFSET, KIND, HEADER, DELTA],
      subject: admitImporterShortcut,
      cover: {
        atZeroDelta: [
          (_offset, _kind, _header, delta) => typeof delta === 'number' && delta === 0,
          0.05,
        ],
        pastZeroDelta: [(_offset, _kind, _header, delta) => typeof delta === 'number' && delta > 0, 0.05],
      },
    },
    (subject, [offset, kind, header, delta]) =>
      holdsRechecked(
        subject(headerDriftCommand(knobsOf([offset, kind, header, delta]))),
        'body-dependent-signature',
        'mutated',
      ),
  )

  it.prop(
    '∀knobs_SpanInsideUnannotatedInnerInsideAnnotatedOuter_≡ShortcutTakenOnlyWhileTheOuterBodyIsIndependent',
    {
      of: [OFFSET, KIND, HEADER, DELTA, S.Boolean],
      subject: admitImporterShortcut,
      cover: {
        outerIndependent: [
          (_offset, _kind, _header, _delta, outerIndependent) =>
            typeof outerIndependent === 'boolean' && outerIndependent,
          0.05,
        ],
        noOuterCandidate: [
          (_offset, _kind, _header, _delta, outerIndependent) =>
            typeof outerIndependent === 'boolean' && !outerIndependent,
          0.05,
        ],
      },
    },
    (subject, [offset, kind, header, delta, outerIndependent]) => {
      if (typeof outerIndependent !== 'boolean') return false
      const knobs = knobsOf([offset, kind, header, delta])
      const innerHeader = knobs.header + '-inner'
      const outer = (bodyEndOffset: number) =>
        factsAt(knobs, 0, BODY_START, bodyEndOffset, outerIndependent, knobs.header)
      const inner = (bodyEndOffset: number) => factsAt(knobs, 1, BODY_START + 1, bodyEndOffset, false, innerHeader)
      const command = DecideImporterShortcutCommand.make({
        compiledElsewhere: false,
        original: originalSite(knobs, [outer(30), inner(15)]),
        mutated: mutatedSite(knobs, [outer(30 + knobs.delta), inner(15 + knobs.delta)]),
      })
      const decision = subject(command)
      return outerIndependent
        ? holdsSucceeded(decision)
        : holdsRechecked(decision, 'body-dependent-signature', 'original')
    },
  )

  it.prop(
    '∀knobs_MutatedBodyLengthOffByOne_≡RecheckedOutsideFunctionBodyOnMutated',
    {
      of: [OFFSET, KIND, HEADER, DELTA],
      subject: admitImporterShortcut,
      cover: {
        atZeroDelta: [
          (_offset, _kind, _header, delta) => typeof delta === 'number' && delta === 0,
          0.05,
        ],
        pastZeroDelta: [(_offset, _kind, _header, delta) => typeof delta === 'number' && delta > 0, 0.05],
      },
    },
    (subject, [offset, kind, header, delta]) =>
      holdsRechecked(
        subject(lengthDriftCommand(knobsOf([offset, kind, header, delta]))),
        'outside-function-body',
        'mutated',
      ),
  )

  it.prop(
    '∀knobs_SpanReachingTheBodysLastCharacter_≡ShortcutOnlyWhenThatCharacterIsNotAClosingBrace',
    {
      of: [OFFSET, KIND, HEADER, DELTA, S.Literals(BODY_ENDS), S.Boolean],
      subject: admitImporterShortcut,
      cover: {
        closingBrace: [
          (_offset, _kind, _header, _delta, bodyEnd, blockBody) =>
            typeof bodyEnd === 'string' &&
            typeof blockBody === 'boolean' &&
            blockBody &&
            bodyEnd === 'on-last-character',
          0.05,
        ],
        shortcut: [
          (_offset, _kind, _header, _delta, bodyEnd, blockBody) =>
            typeof bodyEnd === 'string' &&
            typeof blockBody === 'boolean' &&
            !(blockBody && bodyEnd === 'on-last-character'),
          0.05,
        ],
      },
    },
    (subject, [offset, kind, header, delta, bodyEnd, blockBody]) => {
      const knobs = knobsOf([offset, kind, header, delta])
      const end = bodyEnd === 'on-last-character' ? SPAN_END : SPAN_END + 1
      const command = DecideImporterShortcutCommand.make({
        compiledElsewhere: false,
        original: originalSite(knobs, [factsAt(knobs, 0, BODY_START, end, true, knobs.header, blockBody)]),
        mutated: mutatedSite(knobs, [factsAt(knobs, 0, BODY_START, end + knobs.delta, true, knobs.header, blockBody)]),
      })
      const decision = subject(command)
      return blockBody && bodyEnd === 'on-last-character'
        ? holdsRechecked(decision, 'outside-function-body', 'original')
        : holdsSucceeded(decision)
    },
  )

  it.prop(
    '∀s_EditSiteFactsOf_≡AdmittedOnlyWhenTheSpanStopsBeforeTheClosingBrace',
    {
      of: [EditShape, EditOffset, EditOffset],
      subject: editSiteFactsOf,
      cover: {
        beforeClosingBrace: [
          (_shape, from, to) =>
            typeof from === 'number' && typeof to === 'number' && Math.max(from, to) <= EDIT_BODY.length - 1,
          0.05,
        ],
        pastClosingBrace: [
          (_shape, from, to) =>
            typeof from === 'number' && typeof to === 'number' && Math.max(from, to) > EDIT_BODY.length - 1,
          0.05,
        ],
      },
    },
    (subject, [shape, from, to]) => {
      const site = editSiteOf(shape, 0)
      const span = editSpanOf(site, from, to)
      return Option.exists(
        readSite(site.text, (sourceFile) => admitsFacts(subject(sourceFile, span, false))),
        (admitted) => admitted === (span.end <= site.closingBrace),
      )
    },
  )

  it.prop(
    '∀w_EditSiteFactsOf_≡WideningNeverTurnsARefusalIntoAnAdmit',
    {
      of: [EditShape, EditOffset, EditOffset, EditOffset, EditOffset],
      subject: editSiteFactsOf,
      cover: {
        narrowBeforeClosingBrace: [
          (_shape, from, to, _before, _after) =>
            typeof from === 'number' && typeof to === 'number' && Math.max(from, to) <= EDIT_BODY.length - 1,
          0.05,
        ],
        narrowPastClosingBrace: [
          (_shape, from, to, _before, _after) =>
            typeof from === 'number' && typeof to === 'number' && Math.max(from, to) > EDIT_BODY.length - 1,
          0.05,
        ],
      },
    },
    (subject, [shape, from, to, before, after]) => {
      const site = editSiteOf(shape, 0)
      const narrow = editSpanOf(site, from, to)
      const wide = { start: Math.max(0, narrow.start - before), end: Math.min(site.text.length, narrow.end + after) }
      return Option.exists(
        readSite(site.text, (sourceFile) => ({
          narrow: admitsFacts(subject(sourceFile, narrow, false)),
          wide: admitsFacts(subject(sourceFile, wide, false)),
        })),
        (admitted) => Boolean.or(Boolean.not(admitted.wide), admitted.narrow),
      )
    },
  )
})
