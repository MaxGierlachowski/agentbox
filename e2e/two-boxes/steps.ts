/** Runs one step of a check and says how long it took. */
export async function step(name: string, run: () => Promise<unknown>) {
  const start = performance.now()
  await run()
  console.log(`ok   ${name} (${Math.round(performance.now() - start)} ms)`)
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
