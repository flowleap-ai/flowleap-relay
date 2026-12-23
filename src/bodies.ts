// The bodies that a caller sends. A body with one more field is refused: a caller must not leave a name or a note at the relay by mistake.
import type { Limits } from "./limits.ts"
import { Refusal } from "./refusal.ts"

export type FormPost = { endsAt: number; form: Buffer; links: { id: string; key: Buffer; notice: Buffer }[] }
export type AnswerPost = { answer: Buffer; files: string[] }

export const RANDOM_ID = /^[\w-]{22}$/
export const DIGEST = /^[\w-]{43}$/
/** The key and the notice of a link are 77 and 285 bytes today. The limit leaves room for a later version. */
const SMALL_BYTES = 1024
const base64Length = (bytes: number) => Math.ceil((bytes * 4) / 3)

export const formPostLimit = ({ formBytes, linksPerForm }: Limits) =>
  base64Length(formBytes) + linksPerForm * (2 * base64Length(SMALL_BYTES) + 200) + 200
export const answerPostLimit = ({ answerBytes, filesPerLink }: Limits) => base64Length(answerBytes) + filesPerLink * 30 + 200

function object(value: unknown, ...names: string[]): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Refusal("invalid")
  if (Object.keys(value).sort().join() !== names.sort().join()) throw new Refusal("invalid")
  return value as Record<string, unknown>
}

function list(value: unknown, most: number): unknown[] {
  if (!Array.isArray(value)) throw new Refusal("invalid")
  if (value.length > most) throw new Refusal("too_large")
  return value
}

function sealed(value: unknown, most: number, over: "invalid" | "too_large"): Buffer {
  if (typeof value !== "string" || !/^[\w-]+$/.test(value) || value.length % 4 === 1) throw new Refusal("invalid")
  if (value.length > base64Length(most)) throw new Refusal(over)
  return Buffer.from(value, "base64url")
}

function text(value: unknown, shape: RegExp): string {
  if (typeof value !== "string" || !shape.test(value)) throw new Refusal("invalid")
  return value
}

function time(value: unknown): number {
  const at = typeof value === "string" ? Date.parse(value) : Number.NaN
  if (Number.isNaN(at) || new Date(at).toISOString() !== value) throw new Refusal("invalid")
  return at
}

export function readFormPost(body: unknown, limits: Limits): FormPost {
  const { endsAt, form, links } = object(body, "endsAt", "form", "links")
  const read = list(links, limits.linksPerForm).map((entry) => {
    const { id, key, notice } = object(entry, "id", "key", "notice")
    return { id: text(id, DIGEST), key: sealed(key, SMALL_BYTES, "invalid"), notice: sealed(notice, SMALL_BYTES, "invalid") }
  })
  if (!read.length || new Set(read.map((link) => link.id)).size !== read.length) throw new Refusal("invalid")
  return { endsAt: time(endsAt), form: sealed(form, limits.formBytes, "too_large"), links: read }
}

export function readAnswerPost(body: unknown, limits: Limits): AnswerPost {
  const { answer, files } = object(body, "answer", "files")
  const ids = list(files, limits.filesPerLink).map((id) => text(id, RANDOM_ID))
  return { answer: sealed(answer, limits.answerBytes, "too_large"), files: [...new Set(ids)] }
}

export const readConfirmation = (body: unknown): string => text(object(body, "digest").digest, DIGEST)
