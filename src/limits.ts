// The limits of a relay. An operator changes one with its environment variable (README.md, "Settings").
import { sealedFileSize } from "./crypto/index.ts"

const MB = 1024 * 1024
const GB = 1024 * MB

export const DEFAULT_LIMITS = {
  /** A sealed form: the letterhead with its logo and font, the cover note and the questions. */
  formBytes: 4 * MB,
  linksPerForm: 50,
  /** A sealed answer without its files. */
  answerBytes: MB,
  /** A file as the relay holds it: 25 MB and the bytes that the seal adds. */
  fileBytes: sealedFileSize(25 * MB),
  filesPerLink: 20,
  bytesPerLink: 250 * MB,
  bytesPerForm: GB,
  bytesPerCredential: 20 * GB,
  formsPerCredential: 20_000,
  /** The free space that the relay leaves on its volume, so that an answer can always be stored. */
  freeBytes: GB,
  daysAhead: 186,
  daysAfterEnd: 7,
  /** The firm can hear for this time that an answer was deleted before it came for it. */
  expiredEventDays: 90,
  /** An upload that no answer took is deleted after this time. */
  uploadHours: 24,
  eventsPerPage: 200,
  /** The JSON bodies in memory at the same time: of all callers, and of the firm and the links of one credential. */
  memoryBytes: 64 * MB,
  memoryPerCredential: 16 * MB,
  /** The limits of rate are for one minute. */
  requestsPerAddress: 300,
  failuresPerAddress: 20,
  requestsPerCredential: 600,
  postsPerCredential: 120,
  /** A connection that sends nothing for this time is closed. */
  idleSeconds: 30,
  /** A request that takes longer is closed: 25 MB at 250 kbit/s takes 14 minutes. */
  requestSeconds: 900,
}

export type Limits = typeof DEFAULT_LIMITS

/** RELAY_FILE_BYTES sets fileBytes, and so on for each limit. */
export function limitsFrom(env: Record<string, string | undefined>): Limits {
  const limits = { ...DEFAULT_LIMITS }
  for (const name of Object.keys(limits) as (keyof Limits)[]) {
    const variable = `RELAY_${name.replace(/[A-Z]/g, "_$&").toUpperCase()}`
    limits[name] = wholeNumber(env, variable, limits[name])
  }
  return limits
}

export function wholeNumber(env: Record<string, string | undefined>, variable: string, otherwise: number): number {
  const text = env[variable]
  if (text === undefined) return otherwise
  if (!/^\d{1,15}$/.test(text)) throw new Error(`${variable} is not a whole number`)
  return Number(text)
}
