// JSON lines on stdout, one per event: `{ time, level, role, event, ... }`. CloudWatch alarms count
// `level = "error"` per role. Fields that look like secrets are redacted, whatever the caller passes.

export type Level = "debug" | "info" | "warn" | "error"
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 }
const SECRET = /secret|token|password|authorization|cookie|private|signing|user_?data|jwt/i

export type Fields = Record<string, unknown>

export interface Log {
  debug(event: string, fields?: Fields): void
  info(event: string, fields?: Fields): void
  warn(event: string, fields?: Fields): void
  error(event: string, fields?: Fields): void
  child(fields: Fields): Log
}

function clean(fields: Fields): Fields {
  const out: Fields = {}
  for (const [k, v] of Object.entries(fields)) {
    if (SECRET.test(k)) out[k] = "[redacted]"
    else if (v instanceof Error) out[k] = v.message
    else out[k] = v
  }
  return out
}

export function createLog(
  base: Fields = {},
  opts: { level?: Level; write?: (line: string) => void } = {},
): Log {
  const min = ORDER[opts.level ?? "info"]
  const write = opts.write ?? ((line: string) => process.stdout.write(`${line}\n`))
  const at =
    (level: Level) =>
    (event: string, fields: Fields = {}) => {
      if (ORDER[level] < min) return
      const line = {
        time: new Date().toISOString(),
        level,
        ...clean(base),
        event,
        ...clean(fields),
      }
      write(JSON.stringify(line))
    }
  return {
    debug: at("debug"),
    info: at("info"),
    warn: at("warn"),
    error: at("error"),
    child: (fields) => createLog({ ...base, ...fields }, opts),
  }
}

export const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err))
