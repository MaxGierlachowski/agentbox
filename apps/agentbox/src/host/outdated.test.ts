import { expect, test } from "bun:test"
import { usesReplacedFiles } from "./outdated"

test("only code that an update replaced makes a service outdated", () => {
  const line = (mode: string, path: string) => `7f00-7f01 ${mode} 00001000 08:01 42    ${path}`
  expect(usesReplacedFiles(line("r-xp", "/usr/lib/x86_64-linux-gnu/libssl.so.3 (deleted)"))).toBe(
    true,
  )
  expect(usesReplacedFiles(line("r-xp", "/opt/google/chrome/chrome (deleted)"))).toBe(true)
  expect(usesReplacedFiles(line("r-xp", "/usr/lib/x86_64-linux-gnu/libssl.so.3"))).toBe(false)
  expect(usesReplacedFiles(line("rw-s", "/dev/shm/.com.google.Chrome.x (deleted)"))).toBe(false)
})
