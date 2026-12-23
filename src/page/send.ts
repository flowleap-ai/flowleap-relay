// How the answer leaves the page: each file is sealed and uploaded, then the answer is sealed once and sent. After a lost connection the
// same sealed bytes go again.
import { type FileEntry, type Id, sealAnswer, sealedFileSize, sealFile, toBase64url } from "../crypto/index.ts"
import type { AnswerValue } from "../form/index.ts"
import { type Calls, Refused, untilAnswered } from "./calls.ts"

export type Target = { formId: Id; linkId: Id; secret: string; firmPublicKey: string }

/** The answer as the page holds it: the files are still files. */
export type Draft = { values: Record<string, AnswerValue>; files: Record<string, File[]> }

export type Progress =
  /** The browser still reads the files that the person chose. */
  | { stage: "read" }
  | { stage: "file"; at: number; all: number; name: string; share: number }
  /** The answer itself. It cannot be taken back, so there is no way to cancel. */
  | { stage: "answer" }

export class Unreadable extends Error {
  file: File
  constructor(file: File) {
    super("a file cannot be read")
    this.file = file
  }
}

/** The bytes that wait in the memory of the page before the browser takes them as a Blob, which it can put on the disk. */
const PART_BYTES = 1024 * 1024
/**
 * The relay can lose an upload: after a day, or when another tab of this link needs its place. The page then sends the files again, but not
 * without end, because two tabs could take the place from each other.
 */
const ROUNDS = 3

type Upload = { entry: FileEntry /** null: the relay has it. */; sealed: Blob | null }

async function seal(target: Target, file: File): Promise<Upload> {
  try {
    const { entry, bytes } = await sealFile({ ...target, file })
    const blobs: Blob[] = []
    let parts: Uint8Array<ArrayBuffer>[] = []
    let held = 0
    for await (const part of bytes) {
      parts.push(part)
      held += part.length
      if (held < PART_BYTES) continue
      blobs.push(new Blob(parts))
      parts = []
      held = 0
    }
    const sealed = new Blob([...blobs, ...parts])
    if (sealed.size === sealedFileSize(file.size)) return { entry, sealed }
  } catch {}
  // The person moved, changed or deleted the file after the choice. Safari and Firefox read what is there now, also when it is shorter than
  // the size in the entry, and the firm could not open that.
  throw new Unreadable(file)
}

export function senderOf(target: Target, calls: Calls) {
  /** It outlives a cancelled try, so the next one goes on with the files that the relay has. */
  const uploads = new Map<File, Upload>()

  async function uploadAll(files: File[], signal: AbortSignal, report: (progress: Progress) => void, waiting: (lost: boolean) => void) {
    // Safari asks the disk for the size at each time, so it can change after the choice.
    const empty = files.find((file) => !file.size)
    if (empty) throw new Unreadable(empty)
    const total = files.reduce((sum, file) => sum + file.size, 0)
    let before = 0
    for (const [at, file] of files.entries()) {
      const say = (bytes: number) =>
        report({ stage: "file", at: at + 1, all: files.length, name: file.name, share: Math.min(1, (before + bytes) / total) })
      say(0)
      const upload = uploads.get(file) ?? (await seal(target, file))
      uploads.set(file, upload)
      signal.throwIfAborted()
      const { entry, sealed } = upload
      if (sealed) await untilAnswered(() => calls.upload(entry.id, sealed, signal, say), waiting, signal)
      upload.sealed = null
      before += file.size
    }
  }

  return {
    /** Forget a file that the person took away. */
    drop(file: File): void {
      const upload = uploads.get(file)
      uploads.delete(file)
      if (upload && !upload.sealed) calls.removeFile(upload.entry.id)
    },

    /** Gives the time of the answer. Throws what the relay refused, an unreadable file, or the reason of `signal`. */
    async send(
      { values, files }: Draft,
      signal: AbortSignal,
      report: (progress: Progress) => void,
      waiting: (lost: boolean) => void,
    ): Promise<string> {
      const all = Object.values(files).flat()
      for (let round = 1; ; round++) {
        await uploadAll(all, signal, report, waiting)
        report({ stage: "answer" })
        const entryOf = (file: File) => uploads.get(file)!.entry
        const ids = Object.entries(files).map(([question, list]): [string, AnswerValue] => [
          question,
          list.length ? list.map((file) => entryOf(file).id) : null,
        ])
        const entries = all.map(entryOf)
        const sealed = await sealAnswer({ ...target, answer: { values: { ...values, ...Object.fromEntries(ids) }, files: entries } })
        const body = JSON.stringify({ answer: toBase64url(sealed), files: entries.map((entry) => entry.id) })
        try {
          return await untilAnswered(() => calls.answer(body), waiting)
        } catch (error) {
          if (!(error instanceof Refused) || error.code !== "file_missing" || round === ROUNDS) throw error
          uploads.clear()
        }
      }
    },
  }
}
