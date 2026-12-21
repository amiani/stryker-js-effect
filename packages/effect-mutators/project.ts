import { resolve } from 'node:path'
import ts from 'typescript'
import { mutatorsForProjects } from './provider.ts'

function parse(path: string) {
  const parsed = ts.getParsedCommandLineOfConfigFile(path, { noEmit: true }, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic(error) {
      throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'))
    },
  })
  if (!parsed || parsed.errors.length > 0) {
    throw new Error(
      parsed?.errors.map(e => ts.flattenDiagnosticMessageText(e.messageText, '\n')).join('\n') ||
        'Cannot load ' + path,
    )
  }
  return parsed
}

const canonical = (path: string) => ts.sys.useCaseSensitiveFileNames ? path : path.toLowerCase()

export function fromTsConfig(config: string) {
  const owners = new Map<string, () => ts.Program>()
  const visited = new Set<string>()

  function register(path: string) {
    visited.add(canonical(path))
    const parsed = parse(path)
    // Each leaf needs its own compiler options. Only construct a program for projects we instrument.
    let program: ts.Program | undefined
    const load = () =>
      program ??= ts.createProgram({
        rootNames: parsed.fileNames,
        options: parsed.options,
        ...(parsed.projectReferences && { projectReferences: parsed.projectReferences }),
      })
    for (const file of parsed.fileNames) {
      const key = canonical(file)
      if (!owners.has(key)) owners.set(key, load)
    }
    for (const reference of parsed.projectReferences ?? []) {
      const child = ts.resolveProjectReferencePath(reference)
      if (!visited.has(canonical(child))) register(child)
    }
    return load
  }

  const root = register(resolve(config))
  return mutatorsForProjects(path => (owners.get(canonical(path)) ?? root)(), process.cwd())
}
