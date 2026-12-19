import * as nodeModule from 'node:module'

const missing = new Set(['default', 'module.exports', 'registerHooks'])
const names = Object.keys(nodeModule).filter((name) => !missing.has(name))

const source = [
  "import nodeModule from 'node:module'",
  `export const { ${names.join(', ')} } = nodeModule`,
  'const { registerHooks: _, ...rest } = nodeModule',
  'export default rest',
].join('\n')
const url = `data:text/javascript,${encodeURIComponent(source)}`

nodeModule.registerHooks({
  resolve: (specifier, context, nextResolve) =>
    specifier === 'node:module' && context.conditions.includes('import') && context.parentURL !== url
      ? { url, shortCircuit: true }
      : nextResolve(specifier, context),
})
