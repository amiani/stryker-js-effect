import { Effect as E, Exit as Result, pipe } from 'effect'
import { timeout as deadline } from 'effect/Effect'
import { HttpClient as Client } from 'effect/http'

export const work = E.fn('work')(function*(job: E.Effect<number, string>) {
  yield* E.log('start')
  const value = yield* E.exit(job)
  return Result.isSuccess(value) ? value.value : 0
})

export const attempt = (job: E.Effect<number, string>) =>
  job.pipe(E.retry({ times: 2 }), deadline('1 second'), E.catch(() => E.succeed(0)))

export const close = (job: E.Effect<number>) => E.ensuring(job, E.void)
export const request = (client: Client.HttpClient) => client.pipe(Client.retryTransient({ times: 2 }))
export const timeout = (job: E.Effect<number>) => pipe(job, E.timeout('1 second'))
export const recover = (job: E.Effect<number, { _tag: 'Invalid' }>) => E.catchTag(job, 'Invalid', () => E.succeed(0))

export const resource = (job: E.Effect<number>, release: () => E.Effect<void>) =>
  E.acquireRelease(job, release, { interruptible: true })

export const bracket = (job: E.Effect<number>, release: () => E.Effect<void>) =>
  E.acquireUseRelease(job, E.succeed, release)

export const nested = (job: E.Effect<number>) => E.timeout(job, 10).pipe(E.retry({ times: 1 }))
