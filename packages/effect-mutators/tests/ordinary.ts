import { Effect as E } from 'effect'

export function* iterate() {
  yield* [1, 2]
  yield* E.succeed(1)
}

export const nested = E.gen(function*() {
  const value = yield* E.succeed(1)
  return value
})

export const shadowed = (E: { timeout: (job: E.Effect<number>, ms: number) => number }, job: E.Effect<number>) =>
  E.timeout(job, 10)
export function plain<T>(value: T) {
  return { pipe: (..._args: unknown[]) => value }.pipe(E.timeout(10))
}
