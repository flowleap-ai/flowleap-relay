// The content of a client form: one small schema with a version. The firm server makes it, and `sealForm` checks it. The page of the person
// shows it, and `openForm` checks it again, because the page trusts nothing. It has no HTML: only words, and the few forms that they have.
import { fromBase64url } from "../crypto/bytes.ts"
import { isLogo, type LogoType } from "./logo.ts"

export { fitsLogo } from "./logo.ts"

/** A change of the schema gets a new number. A page refuses a number that it does not know. */
export const CONTENT_VERSION = 1

export type Language = "en" | "de" | "fr"

/** Some words with one look. `link` is an address with http or https. */
export type Span = { text: string; bold?: boolean; italic?: boolean; link?: string }

export type Option = { id: string; label: string }

/** The record of a question, as `questionsOf` of the firm app gives it. */
export type Question = { id: string; label: string; required: boolean } & (
  | { kind: "choice"; options: Option[]; multiple: boolean }
  | { kind: "text" | "date" | "file" }
)

/** One part of the form. The cover note and the questions are in one list, because the firm can write between two questions. */
export type Block =
  | { type: "paragraph"; words: Span[] }
  | { type: "heading"; level: 1 | 2 | 3; words: Span[] }
  | { type: "list"; ordered: boolean; items: Span[][] }
  | { type: "question"; question: Question }

export type Letterhead = {
  name: string
  /** One line of the address in each line. */
  address: string
  /** The page takes a font of the device: it loads no font. */
  font: "sans" | "serif"
  /** The bytes of the picture as base64url: at most 512 kB and 16 million pixels. */
  logo: { type: LogoType; data: string } | null
}

export type FormContent = {
  version: typeof CONTENT_VERSION
  /** The language of the words of the page itself. */
  language: Language
  letterhead: Letterhead
  title: string
  /** The person of the firm who asks. */
  from: string
  blocks: Block[]
  /** The largest file that the firm takes, in bytes. */
  fileBytes: number
}

/**
 * The value of one question in `Answer.values`, under the id of the question: the ids of the options, the words, a day as YYYY-MM-DD, or the
 * ids of the files in `Answer.files`. A question with no answer has the value null.
 */
export type AnswerValue = string | string[] | null

const NAME_LETTERS = 1000
const TEXT_LETTERS = 100_000
const LINK_LETTERS = 2000
const LIST_ENTRIES = 2000
/** 50 answers of 5,000 letters fit into the largest sealed answer that a relay takes (1 MB). */
const QUESTIONS = 50
const ANSWER_LETTERS = 5000

type Fields = Record<string, unknown>

/** The text names the place and never the value, so an error can go into a log. */
function refuse(place: string): never {
  throw new Error(`form content: ${place}`)
}

function object(value: unknown, place: string): Fields {
  if (typeof value !== "object" || value === null || Array.isArray(value)) refuse(`${place}is not an object`)
  return value as Fields
}

function text(value: unknown, place: string, most = NAME_LETTERS): string {
  if (typeof value !== "string" || value.length > most) refuse(place)
  return value
}

function flag(value: unknown, place: string): boolean {
  if (typeof value !== "boolean") refuse(place)
  return value
}

function oneOf<const T>(value: unknown, known: readonly T[], place: string): T {
  if (!known.includes(value as T)) refuse(place)
  return value as T
}

function list<T>(value: unknown, place: string, read: (entry: unknown, place: string) => T): T[] {
  if (!Array.isArray(value) || value.length > LIST_ENTRIES) refuse(place)
  return value.map((entry, at) => read(entry, `${place}[${at}]`))
}

/** An id is a name of a field in the answer, so it cannot be a name that JavaScript uses, such as __proto__. */
const isId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9][\w-]{0,63}$/.test(value)

const areDifferent = (values: string[]) => new Set(values).size === values.length

function isWebAddress(address: string): boolean {
  if (!/^https?:\/\//i.test(address)) return false
  try {
    // "https://example.com@evil.example" looks like the first name and goes to the second one.
    const { username, password } = new URL(address)
    return !username && !password
  } catch {
    return false
  }
}

function readSpan(value: unknown, place: string): Span {
  const { text: words, bold, italic, link } = object(value, `${place} `)
  const span: Span = { text: text(words, `${place}.text`, TEXT_LETTERS) }
  if (bold !== undefined) span.bold = flag(bold, `${place}.bold`)
  if (italic !== undefined) span.italic = flag(italic, `${place}.italic`)
  if (link !== undefined) {
    span.link = text(link, `${place}.link`, LINK_LETTERS)
    if (!isWebAddress(span.link)) refuse(`${place}.link`)
  }
  return span
}

const readWords = (value: unknown, place: string): Span[] => list(value, place, readSpan)

function readOption(value: unknown, place: string): Option {
  const { id, label } = object(value, `${place} `)
  if (!isId(id)) refuse(`${place}.id`)
  return { id, label: text(label, `${place}.label`) }
}

function readQuestion(value: unknown, place: string): Question {
  const { id, kind, label, required, options, multiple } = object(value, `${place} `)
  if (!isId(id)) refuse(`${place}.id`)
  const base = { id, label: text(label, `${place}.label`), required: flag(required, `${place}.required`) }
  const known = oneOf(kind, ["choice", "text", "date", "file"], `${place}.kind`)
  if (known === "choice") {
    const read = list(options, `${place}.options`, readOption)
    if (!read.length || !areDifferent(read.map((option) => option.id))) refuse(`${place}.options`)
    return { ...base, kind: known, options: read, multiple: flag(multiple, `${place}.multiple`) }
  }
  if (options !== undefined || multiple !== undefined) refuse(`${place}.options`)
  return { ...base, kind: known }
}

function readBlock(value: unknown, place: string): Block {
  const block = object(value, `${place} `)
  const type = oneOf(block.type, ["paragraph", "heading", "list", "question"], `${place}.type`)
  switch (type) {
    case "paragraph":
      return { type, words: readWords(block.words, `${place}.words`) }
    case "heading":
      return { type, level: oneOf(block.level, [1, 2, 3], `${place}.level`), words: readWords(block.words, `${place}.words`) }
    case "list":
      return { type, ordered: flag(block.ordered, `${place}.ordered`), items: list(block.items, `${place}.items`, readWords) }
    case "question":
      return { type, question: readQuestion(block.question, `${place}.question`) }
  }
}

function readLogo(value: unknown): Letterhead["logo"] {
  if (value === null) return null
  const place = "letterhead.logo"
  const { type, data } = object(value, `${place} `)
  if (typeof data !== "string" || !/^[\w-]*$/.test(data) || data.length % 4 === 1 || !isLogo(type, fromBase64url(data))) refuse(place)
  return { type, data }
}

function readLetterhead(value: unknown): Letterhead {
  const { name, address, font, logo } = object(value, "letterhead ")
  const firm = text(name, "letterhead.name")
  // The page says who has the key. With an empty name it would say nothing.
  if (!/[\p{L}\p{N}]/u.test(firm)) refuse("letterhead.name")
  return {
    name: firm,
    address: text(address, "letterhead.address"),
    font: oneOf(font, ["sans", "serif"], "letterhead.font"),
    logo: readLogo(logo),
  }
}

export const questionsIn = (content: FormContent): Question[] =>
  content.blocks.flatMap((block) => (block.type === "question" ? [block.question] : []))

/** Only the known fields come back. A value that does not fit the schema throws, with its place. */
export function checkContent(value: unknown): FormContent {
  const { version, language, letterhead, title, from, blocks, fileBytes } = object(value, "")
  if (version !== CONTENT_VERSION) refuse("version")
  if (!Number.isSafeInteger(fileBytes) || (fileBytes as number) < 1) refuse("fileBytes")
  const content: FormContent = {
    version,
    language: oneOf(language, ["en", "de", "fr"], "language"),
    letterhead: readLetterhead(letterhead),
    title: text(title, "title"),
    from: text(from, "from"),
    blocks: list(blocks, "blocks", readBlock),
    fileBytes: fileBytes as number,
  }
  const ids = questionsIn(content).map((question) => question.id)
  if (ids.length > QUESTIONS || !areDifferent(ids)) refuse("blocks have too many questions, or two with one id")
  return content
}

export type Problem = "required" | "invalid" | "too_long"

/** A space, a control character, or one that no page shows, such as a zero width space, a soft hyphen or an empty letter of Braille. */
const UNSEEN = /[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/gu

/** A person can see something of these words. An invisible character between real words, as in an emoji, is a part of them. */
const hasWords = (value: string) => value.replace(UNSEEN, "") !== ""

/** What is wrong with a value for this question, or null. The page asks before it sends, and the firm server after it opens an answer. */
export function problemOf(question: Question, value: unknown): Problem | null {
  if (value === null || (Array.isArray(value) && !value.length) || (typeof value === "string" && !hasWords(value)))
    return question.required ? "required" : null
  switch (question.kind) {
    case "text":
      if (typeof value !== "string") return "invalid"
      return value.length > ANSWER_LETTERS ? "too_long" : null
    case "date":
      return typeof value === "string" && isDay(value) ? null : "invalid"
    case "choice":
      if (!areIds(value) || (value.length > 1 && !question.multiple)) return "invalid"
      return value.every((id) => question.options.some((option) => option.id === id)) ? null : "invalid"
    case "file":
      return areIds(value) ? null : "invalid"
  }
}

const areIds = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((id) => typeof id === "string") && areDifferent(value)

/** A day that exists, from 1900 to 2199: a person can type "24" for the year 2024, and a browser reads the year 24. */
function isDay(value: string): boolean {
  if (!/^(19|20|21)\d\d-\d\d-\d\d$/.test(value)) return false
  const day = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(value)
}
