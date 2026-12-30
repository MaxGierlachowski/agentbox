/** Runs one step of a check and says how it went. The next ones run all the same. */
export async function step(name: string, run: () => Promise<unknown>) {
  const start = performance.now()
  const error = await run().then(
    () => null,
    (err: Error) => err,
  )
  if (error) process.exitCode = 1
  const took = Math.round(performance.now() - start)
  console.log(
    `${error ? "FAIL" : "ok  "} ${name} (${took} ms)${error ? `\n     ${error.message}` : ""}`,
  )
}

/** Asks again until there is something. */
export async function until<T>(
  what: string,
  look: () => Promise<T | undefined | false>,
  seconds = 20,
) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await Bun.sleep(300)) {
    const found = await look()
    if (found) return found
  }
  throw new Error(`Not within ${seconds} seconds: ${what}`)
}
