import type { CallExpression, Expression, Node } from '@systemfsoftware/stryker-ignorer-interface'
import { MutatorProvider } from '@systemfsoftware/stryker-js-plugin-interface'
import { Schema } from 'effect'
import { resolve } from 'node:path'
import ts from 'typescript'

const rules = [
  ['SkipEffect', 'skip-effect', 'Skip a discarded effect', 'yield* action()', 'void 0'],
  ['DisableRetry', 'disable-retry', 'Make only the initial attempt', 'Effect.retry(job, policy)', 'job'],
  ['RemoveTimeout', 'remove-timeout', 'Remove a deadline', 'Effect.timeout(job, duration)', 'job'],
  ['RemoveRecovery', 'remove-recovery', 'Propagate an otherwise handled failure', 'Effect.catch(job, recover)', 'job'],
  [
    'FailFast',
    'fail-fast',
    'Propagate failures instead of capturing them as exits',
    'Effect.exit(job)',
    'Effect.map(job, Exit.succeed)',
  ],
  ['SkipFinalizer', 'skip-finalizer', 'Omit the cleanup effect', 'Effect.ensuring(job, cleanup)', 'job'],
  [
    'DisableCache',
    'disable-cache',
    'Look the value up on every access',
    'Cache.make({ lookup, capacity, timeToLive })',
    'Cache.make({ lookup, capacity, timeToLive: 0 })',
  ],
  [
    'CacheForever',
    'cache-forever',
    'Keep every lookup result, failures included',
    'Cache.makeWith(lookup, { capacity, timeToLive })',
    'Cache.makeWith(lookup, { capacity, timeToLive: () => "Infinity" })',
  ],
] as const

type Rule = typeof rules[number][0]
type Policy = Exclude<Rule, 'SkipEffect' | 'FailFast' | 'DisableCache' | 'CacheForever'>
const policies = new Map<string, Policy>([
  ['retry', 'DisableRetry'],
  ['timeout', 'RemoveTimeout'],
  ['timeoutOrElse', 'RemoveTimeout'],
  ['catch', 'RemoveRecovery'],
  ['catchTag', 'RemoveRecovery'],
  ['catchTags', 'RemoveRecovery'],
  ['catchDefect', 'RemoveRecovery'],
  ['ensuring', 'SkipFinalizer'],
  ['onExit', 'SkipFinalizer'],
  ['onInterrupt', 'SkipFinalizer'],
])

type Edit =
  | { rule: 'SkipEffect' }
  | { rule: 'FailFast'; exit: string }
  | { rule: 'SkipFinalizer'; release: 1 | 2 }
  | { rule: 'SkipFinalizer'; dispose: true }
  | { rule: 'DisableCache' | 'CacheForever'; options: 0 | 1 }
  | { rule: Policy; remove: number | 'wrapper' }

const effectBrand = '~effect/Effect'
const clientBrand = '~effect/http/HttpClient'
const runtimeBrand = '~effect/ManagedRuntime'

const isTimeToLive = (property: ts.ObjectLiteralElementLike) =>
  ts.isPropertyAssignment(property) && ts.isIdentifier(property.name) && property.name.text === 'timeToLive'

function imported(checker: ts.TypeChecker, node: ts.Expression): string | undefined {
  const declaration = checker.getSymbolAtLocation(node)?.declarations?.[0]
  if (!declaration) return
  if (ts.isImportSpecifier(declaration)) {
    const clause = declaration.parent.parent
    const source = clause.parent.moduleSpecifier
    if (clause.isTypeOnly || declaration.isTypeOnly || !ts.isStringLiteral(source)) return
    const name = (declaration.propertyName ?? declaration.name).text
    return source.text + '/' + name
  }
  if (ts.isNamespaceImport(declaration) && !declaration.parent.isTypeOnly) {
    const source = declaration.parent.parent.moduleSpecifier
    if (ts.isStringLiteral(source)) return source.text
  }
}

function operation(checker: ts.TypeChecker, node: ts.Expression) {
  if (ts.isIdentifier(node)) return imported(checker, node)
  if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return
  const module = imported(checker, node.expression)
  return module && module + '/' + node.name.text
}

function analyze(file: ts.SourceFile, checker: ts.TypeChecker) {
  const sites = new Map<string, Edit[]>()
  const branded = (node: ts.Expression, brand: string) =>
    checker.getTypeAtLocation(node).getProperty(brand) !== undefined
  const op = (node: ts.Expression) => operation(checker, node)
  const record = (node: ts.Node, edit: Edit) => {
    const span = node.getStart(file) + ':' + node.end
    const edits = sites.get(span)
    if (edits) edits.push(edit)
    else sites.set(span, [edit])
  }

  function policy(call: ts.CallExpression, piped: boolean) {
    const name = op(call.expression)
    if (!name || call.arguments.some(ts.isSpreadElement)) return
    const first = call.arguments[0]
    const client = name === 'effect/http/HttpClient/retryTransient'
    const rule = client
      ? 'DisableRetry'
      : name.startsWith('effect/Effect/')
      ? policies.get(name.slice('effect/Effect/'.length))
      : undefined
    if (!rule) return
    const arity = name === 'effect/Effect/catchTag' ? 3 : 2
    if (call.arguments.length !== arity - Number(piped)) return
    const brand = client ? clientBrand : effectBrand
    if (!piped) return first && branded(first, brand) ? rule : undefined
    // The instantiated pipe overload describes the value entering this step, not just the initial receiver.
    const input = checker.getContextualType(call)?.getCallSignatures()[0]?.parameters[0]
    if (input && checker.getTypeOfSymbolAtLocation(input, call).getProperty(brand)) return rule
  }

  function visitCall(call: ts.CallExpression) {
    if (call.questionDotToken || call.arguments.some(ts.isSpreadElement)) return
    const callee = call.expression
    const first = call.arguments[0]
    const name = op(callee)
    const method = ts.isPropertyAccessExpression(callee) && callee.name.text === 'pipe' && !callee.questionDotToken
    const pipe = name === 'effect/pipe' || name === 'effect/Function/pipe'
    if (method || pipe) {
      call.arguments.forEach((step, index) => {
        if ((pipe && index === 0) || !ts.isCallExpression(step)) return
        const rule = policy(step, true)
        if (rule) record(call, { rule, remove: index })
      })
      return
    }
    if (
      ts.isPropertyAccessExpression(callee) && callee.name.text === 'dispose' && !call.arguments.length &&
      branded(callee.expression, runtimeBrand)
    ) {
      record(call, { rule: 'SkipFinalizer', dispose: true })
      return
    }
    if (name === 'effect/Cache/make' || name === 'effect/Cache/makeWith') {
      const index = name === 'effect/Cache/make' ? 0 : 1
      const options = call.arguments[index]
      if (call.arguments.length !== index + 1 || !options || !ts.isObjectLiteralExpression(options)) return
      if (
        !options.properties.every(property =>
          ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)
        )
      ) return
      record(call, { rule: 'DisableCache', options: index })
      // Without an explicit timeToLive, Cache keeps every result forever already.
      if (options.properties.some(isTimeToLive)) record(call, { rule: 'CacheForever', options: index })
      return
    }
    if (!first) return
    if (
      (name === 'effect/Effect/acquireRelease' || name === 'effect/Effect/acquireUseRelease') &&
      ts.isPropertyAccessExpression(callee) && branded(first, effectBrand)
    ) {
      const release = name === 'effect/Effect/acquireRelease' ? 1 : 2
      if (call.arguments[release]) record(call, { rule: 'SkipFinalizer', release })
      return
    }
    if (name === 'effect/Effect/exit' && ts.isPropertyAccessExpression(callee) && branded(first, effectBrand)) {
      const exit = checker.getSymbolsInScope(call, ts.SymbolFlags.Alias).find(symbol => {
        const decl = symbol.declarations?.[0]
        return decl && (ts.isImportSpecifier(decl) || ts.isNamespaceImport(decl)) &&
          imported(checker, decl.name) === 'effect/Exit' &&
          checker.resolveName(symbol.name, call, ts.SymbolFlags.Value, false) === symbol
      })
      if (exit) record(call, { rule: 'FailFast', exit: exit.name })
      return
    }
    const rule = policy(call, false)
    if (rule) record(call, { rule, remove: 'wrapper' })
  }

  function visit(node: ts.Node) {
    if (ts.isCallExpression(node)) visitCall(node)
    if (ts.isYieldExpression(node) && node.asteriskToken && node.expression && ts.isExpressionStatement(node.parent)) {
      const fn = ts.findAncestor(node, ts.isFunctionLike)
      if (fn && ts.isFunctionExpression(fn) && ts.isCallExpression(fn.parent)) {
        const factory = fn.parent.expression
        const owner = op(ts.isCallExpression(factory) ? factory.expression : factory)
        if (
          (owner === 'effect/Effect/gen' || owner === 'effect/Effect/fn' || owner === 'effect/Effect/fnUntraced') &&
          branded(node.expression, effectBrand)
        ) record(node, { rule: 'SkipEffect' })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return sites
}

const member = (object: Expression, name: string): Expression => ({
  type: 'MemberExpression',
  object,
  computed: false,
  optional: false,
  property: { type: 'Identifier', name },
})

function replacement(node: Node, edit: Edit): Expression | undefined {
  if (edit.rule === 'SkipEffect') {
    return {
      type: 'UnaryExpression',
      operator: 'void',
      prefix: true,
      argument: { type: 'Literal', value: 0, raw: '0' },
    }
  }
  if (node.type !== 'CallExpression') return
  if ('dispose' in edit) {
    return {
      type: 'CallExpression',
      optional: false,
      callee: member({ type: 'Identifier', name: 'Promise' }, 'resolve'),
      arguments: [],
    }
  }
  if ('options' in edit) return cacheReplacement(node, edit)
  const first = node.arguments[0]
  if (!first || first.type === 'SpreadElement') return
  if (edit.rule === 'FailFast') {
    if (node.callee.type !== 'MemberExpression' || node.callee.object.type === 'Super') return
    return {
      type: 'CallExpression',
      optional: false,
      callee: member(node.callee.object, 'map'),
      arguments: [first, member({ type: 'Identifier', name: edit.exit }, 'succeed')],
    }
  }
  if ('release' in edit) {
    if (node.callee.type !== 'MemberExpression' || node.callee.object.type === 'Super') return
    const noop: Expression = {
      type: 'ArrowFunctionExpression',
      id: null,
      generator: false,
      async: false,
      expression: true,
      params: [],
      body: member(node.callee.object, 'void'),
    }
    return {
      type: 'CallExpression',
      callee: node.callee,
      optional: false,
      arguments: node.arguments.map((arg, index) => index === edit.release ? noop : arg),
    }
  }
  if (edit.remove === 'wrapper') return first
  const args = node.arguments.filter((_, index) => index !== edit.remove)
  if (!args.length && node.callee.type === 'MemberExpression' && node.callee.object.type !== 'Super') {
    return node.callee.object
  }
  const call: CallExpression = { type: 'CallExpression', callee: node.callee, arguments: args, optional: false }
  return call
}

function cacheReplacement(node: CallExpression, edit: { rule: 'DisableCache' | 'CacheForever'; options: 0 | 1 }) {
  const options = node.arguments[edit.options]
  if (options?.type !== 'ObjectExpression') return
  const literal: Expression = edit.rule === 'DisableCache'
    ? { type: 'Literal', value: 0, raw: '0' }
    : { type: 'Literal', value: 'Infinity', raw: '"Infinity"' }
  // makeWith takes a function of the lookup's exit; make takes a duration.
  const value: Expression = edit.options === 1
    ? {
      type: 'ArrowFunctionExpression',
      id: null,
      generator: false,
      async: false,
      expression: true,
      params: [],
      body: literal,
    }
    : literal
  const kept = options.properties.filter(property =>
    property.type !== 'Property' || property.computed || property.key.type !== 'Identifier' ||
    property.key.name !== 'timeToLive'
  )
  const timeToLive = {
    type: 'Property',
    kind: 'init',
    key: { type: 'Identifier', name: 'timeToLive' },
    value,
    method: false,
    shorthand: false,
    computed: false,
  } as const
  const call: CallExpression = {
    type: 'CallExpression',
    callee: node.callee,
    optional: false,
    arguments: node.arguments.map((arg, index) =>
      index === edit.options ? { type: 'ObjectExpression', properties: [...kept, timeToLive] } : arg
    ),
  }
  return call
}

export function effectMutators(program: ts.Program, root = program.getCurrentDirectory()) {
  return mutatorsForProjects(() => program, root)
}

export function mutatorsForProjects(programFor: (path: string) => ts.Program, root: string) {
  type Source = NonNullable<MutatorProvider.MutatorContext['source']>
  const cache = new WeakMap<Source, ReturnType<typeof analyze>>()
  const sitesFor = (source: Source) => {
    const cached = cache.get(source)
    if (cached) return cached
    const path = resolve(root, source.fileName)
    const program = programFor(path)
    const file = program.getSourceFile(path)
    // The same path can refer to generated or edited text with different offsets.
    const sites = file && file.text === source.text
      ? analyze(file, program.getTypeChecker())
      : new Map<string, Edit[]>()
    cache.set(source, sites)
    return sites
  }
  const implementation = (rule: Rule): MutatorProvider.Mutator =>
    function*(node, { source }) {
      if (
        !source || node.start === undefined || (node.type !== 'CallExpression' && node.type !== 'YieldExpression')
      ) return
      const edits = sitesFor(source).get(node.start + ':' + node.end)
      if (!edits) return
      for (const edit of edits) {
        if (edit.rule !== rule) continue
        const result = replacement(node, edit)
        if (result) yield result
      }
    }
  return Schema.decodeUnknownSync(MutatorProvider.Contribution)({
    namespace: 'effects',
    entries: rules.map(([rule, id, definition, before, after]) => ({
      id,
      definition,
      name: 'effects/' + rule,
      tier: 'default',
      examples: [{ before, after: [after] }],
      implementation: implementation(rule),
    })),
  })
}
