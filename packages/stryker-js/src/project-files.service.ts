import { SpanTaxonomy } from '@systemfsoftware/stryker-js-cli-contract'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Path from 'effect/Path'
import type { PlatformError } from 'effect/PlatformError'
import * as Stream from 'effect/Stream'

import type { ProjectFile } from './Project.schema.js'

const CONCURRENCY = 24

type ContentPair = readonly [ProjectFile, string]

type PathPair = readonly [string, string]

export interface InPlaceTarget {
  readonly backupDirectory: string
  readonly basePath: string
}

export interface SandboxTarget {
  readonly workingDirectory: string
  readonly basePath: string
}

export interface ProjectFilesShape {
  readonly read: (file: ProjectFile) => Effect.Effect<string, PlatformError>
  readonly readAll: (files: Iterable<ProjectFile>) => Effect.Effect<readonly ContentPair[], PlatformError>
  readonly readAllOriginal: (files: Iterable<ProjectFile>) => Effect.Effect<readonly ContentPair[], PlatformError>
  readonly writeAllInPlace: (
    files: Iterable<readonly [string, ProjectFile]>,
    target: InPlaceTarget,
  ) => Effect.Effect<readonly PathPair[], PlatformError>
  readonly writeAllToSandbox: (
    files: Iterable<readonly [string, ProjectFile]>,
    target: SandboxTarget,
  ) => Effect.Effect<readonly PathPair[], PlatformError>
}

const collect = <A, E, R>(stream: Stream.Stream<A, E, R>): Effect.Effect<readonly A[], E, R> =>
  Stream.runCollect(stream).pipe(Effect.map((chunk) => [...chunk]))

export class ProjectFiles extends Context.Service<ProjectFiles, ProjectFilesShape>()(
  '@systemfsoftware/stryker-js/project-files.service/ProjectFiles',
) {
  static readonly layer: Layer.Layer<ProjectFiles, never, FileSystem.FileSystem | Path.Path> = Layer.effect(
    ProjectFiles,
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const pathService = yield* Path.Path

      const currentContent = (file: ProjectFile) =>
        Option.orElse(Option.fromUndefinedOr(file.content), () => Option.fromUndefinedOr(file.originalContent))
      const readFromDisk = (file: ProjectFile) => fs.readFileString(file.name)
      const readOriginal = (file: ProjectFile) =>
        Option.match(Option.fromUndefinedOr(file.originalContent), {
          onSome: (content) => Effect.succeed(content),
          onNone: () => readFromDisk(file),
        })
      const read = Effect.fn(SpanTaxonomy.Spans.projectFilesRead.name)(function*(file: ProjectFile) {
        const current = currentContent(file)
        return yield* Option.match(current, {
          onSome: (content) => Effect.succeed(content),
          onNone: () => readFromDisk(file),
        })
      })
      const changed = (file: ProjectFile) => file.content !== undefined && file.content !== file.originalContent
      const overwriteInPlace = (file: ProjectFile) =>
        Option.match(Option.filter(Option.fromUndefinedOr(file.content), () => changed(file)), {
          onNone: () => Effect.void,
          onSome: (text) => fs.writeFileString(file.name, text),
        })
      const writeInto = Effect.fn(SpanTaxonomy.Spans.projectFilesWriteInto.name)(function*(
        directory: string,
        file: ProjectFile,
        basePath: string,
        write: (file: ProjectFile, targetFileName: string) => Effect.Effect<void, PlatformError>,
      ) {
        const targetFileName = pathService.join(directory, pathService.relative(basePath, file.name))
        yield* fs.makeDirectory(pathService.dirname(targetFileName), { recursive: true })
        yield* write(file, targetFileName)
        return targetFileName
      })
      const writeCurrent = (file: ProjectFile, targetFileName: string) =>
        Effect.flatMap(read(file), (content) => fs.writeFileString(targetFileName, content))
      const copyFromDisk = (file: ProjectFile, targetFileName: string) => fs.copyFile(file.name, targetFileName)

      return ProjectFiles.of({
        read,
        readAll: (files) =>
          collect(
            Stream.fromIterable(files).pipe(
              Stream.mapEffect(
                (file) => Effect.map(read(file), (content): ContentPair => [file, content]),
                { concurrency: CONCURRENCY },
              ),
            ),
          ),
        readAllOriginal: (files) =>
          collect(
            Stream.fromIterable(files).pipe(
              Stream.mapEffect(
                (file) => Effect.map(readOriginal(file), (content): ContentPair => [file, content]),
                { concurrency: CONCURRENCY },
              ),
            ),
          ),
        writeAllInPlace: Effect.fnUntraced(function*(files, target) {
          const entries = [...files]
          const overwritten = Stream.fromIterable(entries.map(([, file]) => file).filter(changed))
          yield* overwritten.pipe(
            Stream.mapEffect(
              (file) =>
                writeInto(target.backupDirectory, file, target.basePath, copyFromDisk).pipe(
                  Effect.andThen(Effect.logDebug('Stored backup file')),
                ),
              { concurrency: CONCURRENCY },
            ),
            Stream.runDrain,
          )
          yield* overwritten.pipe(
            Stream.mapEffect(overwriteInPlace, { concurrency: CONCURRENCY }),
            Stream.runDrain,
          )
          return entries.map(([name]): PathPair => [name, name])
        }),
        writeAllToSandbox: (files, target) =>
          collect(
            Stream.fromIterable(files).pipe(
              Stream.mapEffect(
                ([name, file]) =>
                  Effect.map(
                    writeInto(target.workingDirectory, file, target.basePath, writeCurrent),
                    (targetFileName): PathPair => [name, targetFileName],
                  ),
                { concurrency: CONCURRENCY },
              ),
            ),
          ),
      })
    }),
  )
}
