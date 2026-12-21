import { Effect, Function, pipe, Stream } from 'effect'
import * as F from 'effect/Function'

export const qualified = (job: Effect.Effect<number>) => Function.pipe(job, Effect.timeout(10))
export const aliased = (job: Effect.Effect<number>) => F.pipe(job, Effect.retry({ times: 2 }))

export const collect = (stream: Stream.Stream<number>) => stream.pipe(Stream.runCollect, Effect.timeout(10))

export const retry = (stream: Stream.Stream<number>) => pipe(stream, Stream.runCollect, Effect.retry({ times: 2 }))
