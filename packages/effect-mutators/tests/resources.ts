import { Cache, Duration, Effect, Exit, Layer, ManagedRuntime } from 'effect'

const runtime = ManagedRuntime.make(Layer.empty)
const ordinary = { dispose: () => Promise.resolve() }

export async function run() {
  try {
    return await runtime.runPromise(Effect.succeed(1))
  } finally {
    await runtime.dispose()
  }
}

export const close = () => runtime.dispose()
export const other = () => ordinary.dispose()

export const fixed = Cache.make({
  lookup: (key: string) => Effect.succeed(key),
  capacity: 1,
  timeToLive: Duration.hours(1),
})
export const policy = Cache.makeWith((key: string) => Effect.succeed(key), {
  capacity: 1,
  timeToLive: (exit) => Exit.isSuccess(exit) ? Duration.hours(1) : Duration.zero,
})
export const unbounded = Cache.make({ lookup: (key: string) => Effect.succeed(key), capacity: 1 })
