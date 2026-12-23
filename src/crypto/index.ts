// The crypto of client forms. The firm server (Node) and the page of the person (a browser) use this one module, with WebCrypto and no
// package. PROTOCOL.md says who holds which key. The relay itself uses only `sealedFileSize`.
import { type Bytes, concat, fromBase64url, toBase64url } from "./bytes.ts"
import { checkVersion, derive, label, openBox, pack, sealBox, unpack, VERSION } from "./box.ts"
import type { FormContent } from "../form/index.ts"
import * as hpke from "./hpke.ts"
import { checkAnswer, checkForm, checkNotice } from "./shapes.ts"

export { type Bytes, fromBase64url, toBase64url } from "./bytes.ts"

const FORM_BLOCK = 4096
const ANSWER_BLOCK = 4096
const NOTICE_BLOCK = 256
const FILE_CHUNK = 65_536
const TAG_BYTES = 16
const CURVE = { name: "ECDH", namedCurve: "P-256" }

/** Base64url of random or hashed bytes: 22 letters for 128 bits, 43 letters for 256 bits. */
export type Id = string

/** The key pair of a firm. The private key never leaves the firm server. */
export type FirmKeys = { publicKey: string; privateKey: string }

/** What another holder sees after an answer: who answered, and whom to write to. The firm makes it when it sends the form. */
export type Notice = { answeredBy: string; writeTo: string }

/** One file of an answer. It travels inside the sealed answer, so the relay never sees the name, the type or the key. */
export type FileEntry = { id: Id; key: string; name: string; type: string; size: number }

/** `endsAt` is the end date as the firm wrote it. The end date that the relay gives is only the word of the relay. */
export type OpenedForm = { firmPublicKey: string; endsAt: string; content: FormContent }

export type Answer = { values: Record<string, unknown>; files: FileEntry[] }

/** The part of one recipient. The firm keeps `secret` (it is in the address of the link) and posts the other fields to the relay. */
export type SealedLink = { id: Id; secret: string; key: Bytes; notice: Bytes }

/** Refuse before the seal what the other side would refuse after it opens. JSON drops some values, so the check reads what JSON keeps. */
const packChecked = <T>(check: (value: unknown) => T, value: T, block: number): Bytes =>
  pack(check(JSON.parse(JSON.stringify(value ?? null))), block)

const random = (bytes: number) => crypto.getRandomValues(new Uint8Array(bytes))

/** A new random id of 128 bits, for a form or a file. */
export const newId = (): Id => toBase64url(random(16))

/** SHA-256 as base64url. */
export const digest = async (bytes: Bytes): Promise<string> => toBase64url(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)))

export async function newFirmKeys(): Promise<FirmKeys> {
  const pair = await crypto.subtle.generateKey(CURVE, true, ["deriveBits"])
  return {
    publicKey: toBase64url(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))),
    privateKey: toBase64url(new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey))),
  }
}

/** The proof of a link for the relay. The relay stores only its digest, which is the id of the link. */
export const linkToken = async (formId: Id, secret: string): Promise<string> =>
  toBase64url(await derive(fromBase64url(secret), "link token", formId))

const linkIdOf = async (formId: Id, secret: string): Promise<Id> => digest(fromBase64url(await linkToken(formId, secret)))

export const linkAddress = (relay: string, formId: Id, secret: string): string => new URL(`/f/${formId}#v1.${secret}`, relay).href

export function readLinkAddress(address: string): { formId: Id; secret: string } | null {
  const url = new URL(address)
  const formId = /^\/f\/([\w-]{22})$/.exec(url.pathname)?.[1]
  const secret = /^#v1\.([\w-]{43})$/.exec(url.hash)?.[1]
  return formId && secret ? { formId, secret } : null
}

/** Seal one form for its recipients. Each call makes new keys, so the firm stores the result before it posts it, and a retry posts the same. */
export async function sealForm(input: {
  formId: Id
  firmPublicKey: string
  /** The same ISO time as in the post to the relay. */
  endsAt: string
  content: FormContent
  recipients: { notice: Notice }[]
}): Promise<{ form: Bytes; links: SealedLink[] }> {
  const { formId, firmPublicKey, endsAt, content, recipients } = input
  const contentKey = random(32)
  const formKey = await derive(contentKey, "form", formId)
  const noticeKey = await derive(contentKey, "notice", formId)
  const form = await sealBox(formKey, label("form", formId), packChecked(checkForm, { firmPublicKey, endsAt, content }, FORM_BLOCK))
  const formDigest = fromBase64url(await digest(form))
  const links = await Promise.all(
    recipients.map(async ({ notice }) => {
      const secret = toBase64url(random(32))
      const id = await linkIdOf(formId, secret)
      // Each holder has the content key. The digest binds the link to this form, so no other holder can make a form for it.
      const key = await sealBox(
        await derive(fromBase64url(secret), "link key", formId),
        label("link key", formId, id),
        concat(contentKey, formDigest),
      )
      return {
        id,
        secret,
        key,
        notice: await sealBox(noticeKey, label("notice", formId, id), packChecked(checkNotice, notice, NOTICE_BLOCK)),
      }
    }),
  )
  return { form, links }
}

type OfLink = { formId: Id; secret: string; key: Bytes }

async function openLinkKey({ formId, secret, key }: OfLink): Promise<{ contentKey: Bytes; formDigest: string }> {
  const place = label("link key", formId, await linkIdOf(formId, secret))
  const plain = await openBox(await derive(fromBase64url(secret), "link key", formId), place, key)
  return { contentKey: plain.slice(0, 32), formDigest: toBase64url(plain.slice(32)) }
}

export async function openForm(input: OfLink & { form: Bytes }): Promise<OpenedForm> {
  const { contentKey, formDigest } = await openLinkKey(input)
  if ((await digest(input.form)) !== formDigest) throw new Error("this is not the form that the firm sent to this link")
  return checkForm(unpack(await openBox(await derive(contentKey, "form", input.formId), label("form", input.formId), input.form)))
}

export async function openNotice(input: OfLink & { answeredLinkId: Id; notice: Bytes }): Promise<Notice> {
  const { contentKey } = await openLinkKey(input)
  const place = label("notice", input.formId, input.answeredLinkId)
  return checkNotice(unpack(await openBox(await derive(contentKey, "notice", input.formId), place, input.notice)))
}

/** The bytes that the relay stores for a file of `size` bytes. */
export const sealedFileSize = (size: number): number => 1 + size + chunksOf(size) * TAG_BYTES

const chunksOf = (size: number) => Math.max(1, Math.ceil(size / FILE_CHUNK))

/** AES-256-GCM of one chunk. The key is new for each file, so the number of the chunk is a safe IV and holds the order. */
function chunkAlgorithm(place: { formId: Id; linkId: Id }, entry: { id: Id; size: number }, chunk: number) {
  const iv = new Uint8Array(12)
  new DataView(iv.buffer).setUint32(8, chunk)
  return { name: "AES-GCM", iv, additionalData: label("file", place.formId, place.linkId, entry.id, entry.size) }
}

/**
 * Seal one file, chunk by chunk. The key is made here and used for one pass, so `bytes` can be read once: to send the file again, keep the
 * sealed bytes or seal it again, which gives a new id and a new key.
 */
export async function sealFile(input: {
  formId: Id
  linkId: Id
  file: Blob & { name: string }
}): Promise<{ entry: FileEntry; bytes: AsyncGenerator<Bytes> }> {
  const { file } = input
  const raw = random(32)
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"])
  const entry = { id: newId(), key: toBase64url(raw), name: file.name, type: file.type, size: file.size }
  async function* sealed(): AsyncGenerator<Bytes> {
    yield new Uint8Array([VERSION])
    for (let chunk = 0; chunk < chunksOf(entry.size); chunk++) {
      const plain = await file.slice(chunk * FILE_CHUNK, (chunk + 1) * FILE_CHUNK).arrayBuffer()
      yield new Uint8Array(await crypto.subtle.encrypt(chunkAlgorithm(input, entry, chunk), key, plain))
    }
  }
  return { entry, bytes: sealed() }
}

/** Open a file, chunk by chunk. Each chunk is checked, but only the end of the loop proves the whole file: use no part of it before. */
export async function* openFile(input: {
  formId: Id
  linkId: Id
  entry: FileEntry
  bytes: AsyncIterable<Uint8Array>
}): AsyncGenerator<Bytes> {
  const { entry } = input
  const key = await crypto.subtle.importKey("raw", fromBase64url(entry.key), "AES-GCM", false, ["decrypt"])
  const total = chunksOf(entry.size)
  let rest: Bytes = new Uint8Array(0)
  let started = false
  let chunk = 0
  // The last chunk is shorter, and `sealedLength` gives its end from the size in the entry.
  const sealedLength = () => Math.min(FILE_CHUNK, entry.size - chunk * FILE_CHUNK) + TAG_BYTES
  for await (const part of input.bytes) {
    rest = concat(rest, part)
    if (!started && rest.length) {
      checkVersion(rest)
      rest = rest.slice(1)
      started = true
    }
    let at = 0
    while (chunk < total && rest.length - at >= sealedLength()) {
      const sealed = rest.subarray(at, at + sealedLength())
      yield new Uint8Array(await crypto.subtle.decrypt(chunkAlgorithm(input, entry, chunk), key, sealed))
      at += sealed.length
      chunk++
    }
    rest = rest.slice(at)
  }
  if (chunk !== total || rest.length) throw new Error("the file does not have the length that the answer says")
}

const ANSWER_HEAD = 1 + hpke.PUBLIC_KEY_BYTES

/** The secret of the link is a part of the key of the answer, so the private key of the firm alone does not open it. */
async function ofAnswer(formId: Id, secret: string) {
  const linkId = await linkIdOf(formId, secret)
  const place = label("answer", formId, linkId)
  return { info: place, aad: place, psk: await derive(fromBase64url(secret), "answer", formId), pskId: label("link", linkId) }
}

/** Seal an answer for the firm. The caller cannot open the result again. An answer has at most 100 files. */
export async function sealAnswer(input: { formId: Id; secret: string; firmPublicKey: string; answer: Answer }): Promise<Bytes> {
  const shared = await ofAnswer(input.formId, input.secret)
  const plaintext = packChecked(checkAnswer, input.answer, ANSWER_BLOCK)
  const { enc, ciphertext } = await hpke.seal({ ...shared, publicKey: fromBase64url(input.firmPublicKey), plaintext })
  return concat(new Uint8Array([VERSION]), enc, ciphertext)
}

/**
 * Open an answer. Its form is checked: an id is safe in a path. The values, and the name and the type of a file, are the words of the sender:
 * check them against the questions, and never use a name as a path.
 */
export async function openAnswer(input: { formId: Id; secret: string; keys: FirmKeys; sealed: Bytes }): Promise<Answer> {
  checkVersion(input.sealed)
  const recipient = {
    publicKey: fromBase64url(input.keys.publicKey),
    privateKey: await crypto.subtle.importKey("pkcs8", fromBase64url(input.keys.privateKey), CURVE, false, ["deriveBits"]),
  }
  const shared = await ofAnswer(input.formId, input.secret)
  const enc = input.sealed.slice(1, ANSWER_HEAD)
  return checkAnswer(unpack(await hpke.open({ ...shared, recipient, enc, ciphertext: input.sealed.slice(ANSWER_HEAD) })))
}
