import { connect, type Socket } from "node:net"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { TestContext } from "node:test"
import {
  digest,
  type Answer,
  type Bytes,
  type FileEntry,
  type FirmKeys,
  type Id,
  linkToken,
  newFirmKeys,
  newId,
  type SealedLink,
  sealAnswer,
  sealFile,
  sealForm,
  toBase64url,
} from "../../src/crypto/index.ts"
import type { FormContent } from "../../src/form/index.ts"
import { DEFAULT_LIMITS, type Limits } from "../../src/limits.ts"
import { startRelay } from "../../src/server.ts"
import { Store } from "../../src/store.ts"
import { note } from "./content.ts"

export const DAY = 24 * 60 * 60 * 1000

export function dataFolder(t: TestContext): string {
  const folder = mkdtempSync(join(tmpdir(), "relay-"))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

export type TestRelay = {
  url: string
  data: string
  store: Store
  logs: string[]
  /** `now` is the time on the wall. `jumped` is the part of it that did not really pass. */
  clock: { now: number; jumped: number }
  firm: () => Firm
}

/** A relay in this process, on its own folder, with a clock that a test can move. */
export async function testRelay(
  t: TestContext,
  limits: Partial<Limits> = {},
  options: { proxyHops?: number; data?: string } = {},
): Promise<TestRelay> {
  const data = options.data ?? dataFolder(t)
  const logs: string[] = []
  const clock = { now: Date.parse("2026-12-01T10:00:00Z"), jumped: 0 }
  const store = new Store({
    data,
    limits: { ...DEFAULT_LIMITS, ...limits },
    now: () => clock.now,
    monotonic: () => clock.now - clock.jumped,
  })
  const running = await startRelay({
    store,
    port: 0,
    host: "127.0.0.1",
    proxyHops: options.proxyHops ?? 0,
    log: (line) => logs.push(line),
    now: () => clock.now,
  })
  // A test that fails can leave a request open. The stop of the relay waits for it, so the test would hang and not fail.
  t.after(() => {
    for (const socket of sockets) socket.destroy()
    return running.close()
  })
  const url = `http://127.0.0.1:${running.port}`
  return { url, data, store, logs, clock, firm: () => new Firm(url, store.createCredential(), () => clock.now) }
}

type Reply = { status: number; body: any }

async function call(url: string, method: string, bearer: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
  const answer = await fetch(url, {
    method,
    headers: { authorization: `Bearer ${bearer}`, ...headers },
    ...(body === undefined ? {} : { body: body instanceof Blob ? body : JSON.stringify(body) }),
  })
  const text = await answer.text()
  return { status: answer.status, body: text ? JSON.parse(text) : null }
}

async function download(url: string, bearer: string): Promise<{ status: number; bytes: Bytes }> {
  const reply = await fetch(url, { headers: { authorization: `Bearer ${bearer}` } })
  return { status: reply.status, bytes: new Uint8Array(await reply.arrayBuffer()) }
}

export type SentForm = {
  formId: Id
  keys: FirmKeys
  links: SealedLink[]
  form: Bytes
  post: { endsAt: string; form: string; links: unknown[] }
}

/** A firm server, as small as a test needs it. */
export class Firm {
  url: string
  credential: string
  now: () => number
  constructor(url: string, credential: string, now: () => number) {
    this.url = url
    this.credential = credential
    this.now = now
  }
  call(method: string, path: string, body?: unknown): Promise<Reply> {
    return call(`${this.url}/v1${path}`, method, this.credential, body)
  }
  async seal(
    options: { content?: FormContent; names?: string[]; writeTo?: string; days?: number; keys?: FirmKeys } = {},
  ): Promise<SentForm> {
    const formId = newId()
    const keys = options.keys ?? (await newFirmKeys())
    const names = options.names ?? ["Person One", "Person Two"]
    const endsAt = new Date(this.now() + (options.days ?? 30) * DAY).toISOString()
    const { form, links } = await sealForm({
      formId,
      endsAt,
      firmPublicKey: keys.publicKey,
      content: options.content ?? note("Which claims?"),
      recipients: names.map((answeredBy) => ({ notice: { answeredBy, writeTo: options.writeTo ?? "Person Zero" } })),
    })
    const post = {
      endsAt,
      form: toBase64url(form),
      links: links.map((link) => ({ id: link.id, key: toBase64url(link.key), notice: toBase64url(link.notice) })),
    }
    return { formId, keys, links, form, post }
  }
  async send(options: Parameters<Firm["seal"]>[0] = {}): Promise<SentForm> {
    const sent = await this.seal(options)
    const reply = await this.call("PUT", `/forms/${sent.formId}`, sent.post)
    if (reply.status !== 201) throw new Error(`the post was refused: ${reply.status} ${JSON.stringify(reply.body)}`)
    return sent
  }
  file(formId: Id, fileId: Id): Promise<{ status: number; bytes: Bytes }> {
    return download(`${this.url}/v1/forms/${formId}/files/${fileId}`, this.credential)
  }
  answerBytes(formId: Id): Promise<{ status: number; bytes: Bytes }> {
    return download(`${this.url}/v1/forms/${formId}/answer/bytes`, this.credential)
  }
  events(after = 0): Promise<{ type: string; formId: Id; linkId: Id }[]> {
    return this.page(`/events?after=${after}`)
  }
  waiting(): Promise<{ type: string; formId: Id; linkId: Id }[]> {
    return this.page("/waiting")
  }
  private async page(path: string): Promise<{ type: string; formId: Id; linkId: Id }[]> {
    const { body } = await this.call("GET", path)
    return body.events.map(({ type, formId, linkId }: any) => ({ type, formId, linkId }))
  }
}

/** The page of a person, as small as a test needs it. */
export class Person {
  url: string
  sent: SentForm
  link: SealedLink
  headers: Record<string, string>
  constructor(url: string, sent: SentForm, place: number, headers: Record<string, string> = {}) {
    this.url = url
    this.sent = sent
    this.link = sent.links[place]!
    this.headers = headers
  }
  async call(method: string, path: string, body?: unknown): Promise<Reply> {
    return call(`${this.url}/v1/link${path}`, method, await linkToken(this.sent.formId, this.link.secret), body, this.headers)
  }
  async form(): Promise<{ status: number; bytes: Bytes }> {
    return download(`${this.url}/v1/link/form`, await linkToken(this.sent.formId, this.link.secret))
  }
  async upload(words: string | Bytes, name = "power.pdf"): Promise<{ entry: FileEntry; sealed: Blob; reply: Reply }> {
    const { entry, bytes } = await sealFile({ formId: this.sent.formId, linkId: this.link.id, file: new File([words], name) })
    const sealed = new Blob(await Array.fromAsync(bytes))
    return { entry, sealed, reply: await this.call("PUT", `/files/${entry.id}`, sealed) }
  }
  async seal(values: Answer["values"], files: FileEntry[] = []): Promise<{ answer: string; files: Id[] }> {
    const { formId, keys } = this.sent
    const answer = { values, files }
    const sealed = await sealAnswer({ formId, secret: this.link.secret, firmPublicKey: keys.publicKey, answer })
    return { answer: toBase64url(sealed), files: files.map((file) => file.id) }
  }
  async answer(values: Answer["values"], files: FileEntry[] = []): Promise<Reply> {
    return this.call("POST", "/answer", await this.seal(values, files))
  }
}

/** The firm fetches the answer and says that it has it. */
export async function confirm(firm: Firm, { formId }: SentForm): Promise<Reply> {
  const { bytes } = await firm.answerBytes(formId)
  return firm.call("POST", `/forms/${formId}/confirm/${await digest(bytes)}`)
}

/** All bytes that the relay has on the disk: the database, its side files and the uploads. */
export function wholeStore(data: string): Buffer {
  const files = readdirSync(data, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
  return Buffer.concat(files.map((entry) => readFileSync(join(entry.parentPath, entry.name))))
}

/** The bytes or any 24 bytes from their middle: a store that keeps a part of a value is found too. */
export function holds(store: Buffer, value: Uint8Array): boolean {
  const middle = Math.floor(value.length / 2)
  return [value.slice(0, 24), value.slice(middle, middle + 24), value.slice(-24)].some((part) => store.includes(Buffer.from(part)))
}

const sockets = new Set<Socket>()
const SPACES = new Uint8Array(1_500_000).fill(32)

/** A request that sends its head and the first bytes of its body, and then nothing. `reply` is all that comes back until the close. */
export async function halfRequest(
  url: string,
  bearer: string,
  route: string,
  body: { length: number; send?: number; forwarded?: string },
): Promise<{ socket: Socket; reply: Promise<string> }> {
  const { hostname, port } = new URL(url)
  const socket = connect(Number(port), hostname)
  sockets.add(socket)
  const reply = new Promise<string>((done) => {
    let text = ""
    socket.on("data", (part) => (text += part)).on("error", () => {})
    socket.on("close", () => {
      sockets.delete(socket)
      done(text)
    })
  })
  const head = [
    `${route} HTTP/1.1`,
    "Host: relay",
    "Connection: close",
    `Authorization: Bearer ${bearer}`,
    `Content-Length: ${body.length}`,
  ]
  if (body.forwarded) head.push(`X-Forwarded-For: ${body.forwarded}`)
  socket.write(`${head.join("\r\n")}\r\n\r\n`)
  if (body.send) socket.write(SPACES.subarray(0, body.send))
  return { socket, reply }
}
