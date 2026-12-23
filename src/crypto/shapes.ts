// The check of a value after it is opened. The seal proves who could write it, not that it has the right form: any program that has the
// link can seal an answer. This file is not public: use index.ts.
import { checkContent } from "../form/index.ts"
import type { Answer, FileEntry, Notice, OpenedForm } from "./index.ts"

/** The most files that one answer can name. */
const MOST_FILES = 100
const NAME_LETTERS = 1000

type Fields = Record<string, unknown>

const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value)
const isText = (value: unknown, shape: RegExp): value is string => typeof value === "string" && shape.test(value)
const isWords = (value: unknown): value is string => typeof value === "string" && value.length <= NAME_LETTERS

function isFile(value: unknown): value is FileEntry {
  if (!isObject(value)) return false
  const { id, key, name, type, size } = value
  return (
    isText(id, /^[\w-]{22}$/) &&
    isText(key, /^[\w-]{43}$/) &&
    isWords(name) &&
    isWords(type) &&
    Number.isSafeInteger(size) &&
    (size as number) >= 0
  )
}

/** Only the known fields come back. */
export function checkAnswer(value: unknown): Answer {
  if (isObject(value) && isObject(value.values) && Array.isArray(value.files) && value.files.length <= MOST_FILES) {
    const files = value.files.filter(isFile)
    if (files.length === value.files.length && new Set(files.map((file) => file.id)).size === files.length)
      return { values: value.values, files: files.map(({ id, key, name, type, size }) => ({ id, key, name, type, size })) }
  }
  throw new Error("the sealed value is not an answer")
}

export function checkNotice(value: unknown): Notice {
  if (isObject(value) && isWords(value.answeredBy) && isWords(value.writeTo))
    return { answeredBy: value.answeredBy, writeTo: value.writeTo }
  throw new Error("the sealed value is not a notice")
}

export function checkForm(value: unknown): OpenedForm {
  if (isObject(value) && "content" in value) {
    const { firmPublicKey, endsAt, content } = value
    // 87 letters are the 65 bytes of a public key. WebCrypto checks that it is a point of the curve.
    if (isText(firmPublicKey, /^[\w-]{87}$/) && isText(endsAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/))
      return { firmPublicKey, endsAt, content: checkContent(content) }
  }
  throw new Error("the sealed value is not a form")
}
