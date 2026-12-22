export const DEFAULT_REFRESH_EXPIRY = '30d'

const DURATION_UNITS_MS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }

/** Parse a duration such as '90s', '15m', '2h', '30d' or '2w' into milliseconds. */
export function parseDurationMs(name: string, value: string): number {
  const match = /^(\d+)\s*([smhdw])$/.exec(value)
  if (!match) throw new Error(`${name} must look like '15m', '12h' or '30d' (received '${value}')`)
  return Number(match[1]) * DURATION_UNITS_MS[match[2] as keyof typeof DURATION_UNITS_MS]
}
