// The HTTP side of the relay. PROTOCOL.md describes each route for the two sides that call it.
import { open } from "node:fs/promises"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { finished } from "node:stream"
import { pipeline } from "node:stream/promises"
import { answerPostLimit, formPostLimit, readAnswerPost, readConfirmation, readFormPost } from "./bodies.ts"
import { Memory } from "./memory.ts"
import { callerOf, Rate } from "./rate.ts"
import { REFUSALS, Refusal } from "./refusal.ts"
import type { Credential, Link, Store } from "./store.ts"

const MINUTE = 60_000
/** How often Node looks for a request that takes too long. */
const CHECK_REQUESTS = 5000
const CONFIRMATION_LIMIT = 1000

type Call = {
  request: IncomingMessage
  response: ServerResponse
  ids: string[]
  query: URLSearchParams
  /** Read the JSON body, at most this long. It counts in the memory of the credential. */
  json: (most: number) => Promise<unknown>
}
/** The status and the JSON of an answer. A route that writes its own answer returns null. */
type Reply = [status: number, body?: object] | null
type FirmRun = (call: Call, credential: Credential) => Reply | Promise<Reply>
type PersonRun = (call: Call, link: Link) => Reply | Promise<Reply>
type Route = { name: string; path: RegExp } & (
  | { by: "anyone"; run: () => [status: number, body: object] }
  | { by: "firm"; run: FirmRun }
  | { by: "person"; run: PersonRun }
)

export type RelayOptions = {
  store: Store
  port: number
  host: string
  /** How many proxies of the operator stand before the relay. */
  proxyHops: number
  log: (line: string) => void
  now?: () => number
}

export async function startRelay({ store, port, host, proxyHops, log, now = Date.now }: RelayOptions) {
  const { limits } = store
  const rate = new Rate()
  const memory = new Memory(limits)
  // A line of the log has the name of a route and the code of a fault. It never has a path, an id, an address or the text of an error.
  const write = (event: string, fields: object = {}) => log(JSON.stringify({ at: new Date(now()).toISOString(), event, ...fields }))
  const routes = routesOf(store, memory)

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // Not `new URL`: it throws on a path such as "//".
    const [pathname, search] = request.url!.split("?") as [string, string?]
    const route = routes.find(({ name, path }) => name.startsWith(`${request.method} `) && path.test(pathname))
    try {
      if (!route) throw new Refusal("not_found")
      const ids = route.path.exec(pathname)!.slice(1)
      await run(route, request, response, { ids, query: new URLSearchParams(search) })
    } catch (error) {
      refuse(response, error, route?.name)
    }
  }

  async function run(route: Route, request: IncomingMessage, response: ServerResponse, parts: Pick<Call, "ids" | "query">): Promise<void> {
    if (route.by === "anyone") return send(response, ...route.run())
    const caller = callerOf(String(request.socket.remoteAddress), request.headers["x-forwarded-for"] as string | undefined, proxyHops)
    const bearer = /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1] ?? ""
    // After too many guesses each call of the address is refused before the look-up, so the answer does not tell a right guess.
    rate.check("failure", caller, limits.failuresPerAddress)
    if (route.by === "firm") {
      const credential = store.credentialOf(bearer)
      if (!credential) return failure("unauthorized")
      rate.count("credential", credential.id, limits.requestsPerCredential)
      if (request.method === "PUT") rate.count("post", credential.id, limits.postsPerCredential)
      return finish(credential.id, (call) => route.run(call, credential))
    }
    rate.count("address", caller, limits.requestsPerAddress)
    const link = store.linkOf(bearer)
    if (!link) return failure("not_found")
    return finish(link.credential_id, (call) => route.run(call, link))

    async function finish(credentialId: string, work: (call: Call) => Reply | Promise<Reply>): Promise<void> {
      const json = (most: number) => readJson(request, most, memory, credentialId)
      const reply = await work({ request, response, ...parts, json })
      if (!reply) return
      const [status, body] = reply
      const text = body && JSON.stringify(body)
      // A caller can read slowly, so an answer of the relay stays in memory until it is sent.
      if (text) finished(response, memory.hold(credentialId, text.length))
      sendText(response, status, text)
    }

    function failure(code: "unauthorized" | "not_found"): never {
      rate.count("failure", caller, limits.failuresPerAddress)
      throw new Refusal(code)
    }
  }

  function refuse(response: ServerResponse, error: unknown, route = "none"): void {
    const reason = reasonOf(error)
    const code = error instanceof Refusal ? error.code : reason === DISK_FULL ? "relay_full" : "fault"
    // A caller that goes away in the middle of a transfer is no fault of the relay.
    const wentAway = reason === "ERR_STREAM_PREMATURE_CLOSE" || reason === "ECONNRESET"
    if (!(error instanceof Refusal) && !wentAway) write("fault", { route, reason })
    if (response.headersSent) response.destroy()
    else {
      if (code === "too_many_requests") response.setHeader("retry-after", "60")
      if (code === "busy") response.setHeader("retry-after", "5")
      send(response, REFUSALS[code], { error: code })
    }
  }

  function sweep(): void {
    try {
      const { forms, files, answersLost, clockJumped } = store.sweep()
      if (clockJumped) write("clock_jumped")
      if (forms || files) write("swept", { forms, files })
      if (answersLost) write("answers_lost", { count: answersLost })
    } catch (error) {
      write("fault", { route: "sweep", reason: reasonOf(error) })
    }
  }

  const server = createServer({ requestTimeout: limits.requestSeconds * 1000, connectionsCheckingInterval: CHECK_REQUESTS }, handle)
  server.setTimeout(limits.idleSeconds * 1000)
  await new Promise<void>((done, fail) => server.once("error", fail).listen(port, host, done))
  sweep()
  const timer = setInterval(() => {
    rate.forget()
    sweep()
  }, MINUTE)
  const address = server.address() as AddressInfo
  write("started", { port: address.port })

  return {
    port: address.port,
    /** Stop: take no new call and let each open call end. */
    async close(): Promise<void> {
      clearInterval(timer)
      await new Promise((done) => {
        server.close(done)
        server.closeIdleConnections()
      })
      write("stopped")
    },
  }
}

const SHAPES: Record<string, string> = { form: "([\\w-]{22})", file: "([\\w-]{22})", link: "([\\w-]{43})" }

/** "GET /v1/forms/:form/answer" gives the name for the log and the pattern of the path. */
function at(name: string): { name: string; path: RegExp } {
  const path = name.slice(name.indexOf("/")).replace(/:(\w+)/g, (_, part: string) => SHAPES[part]!)
  return { name, path: new RegExp(`^${path}$`) }
}
const anyone = (name: string, run: () => [status: number, body: object]): Route => ({ ...at(name), by: "anyone", run })
const firm = (name: string, run: FirmRun): Route => ({ ...at(name), by: "firm", run })
const person = (name: string, run: PersonRun): Route => ({ ...at(name), by: "person", run })

function routesOf(store: Store, memory: Memory): Route[] {
  const { limits } = store
  /** The links whose answer is arriving. */
  const answering = new Set<string>()
  return [
    anyone("GET /healthz", () => {
      store.check()
      return [200, { ok: true }]
    }),

    firm("PUT /v1/forms/:form", async ({ json, ids: [form] }, credential) => {
      const post = readFormPost(await json(formPostLimit(limits)), limits)
      const { created, state } = store.post(credential, form!, post)
      return [created ? 201 : 200, { state }]
    }),
    firm("GET /v1/events", ({ query }, { id }) => {
      const after = query.get("after") ?? "0"
      if (!/^\d{1,15}$/.test(after)) throw new Refusal("invalid")
      return [200, store.events(id, Number(after))]
    }),
    firm("GET /v1/forms/:form/answer", ({ ids: [form] }, { id }) => [200, store.answer(id, form!)]),
    firm("GET /v1/forms/:form/files/:file", async ({ response, ids: [form, file] }, { id }) => {
      const { path, size } = store.file(id, form!, file!)
      const content = await open(path)
      response.writeHead(200, { ...HEADERS, "content-type": "application/octet-stream", "content-length": size })
      await pipeline(content.createReadStream(), response)
      return null
    }),
    firm("POST /v1/forms/:form/confirm", async ({ json, ids: [form] }, credential) => {
      const digest = readConfirmation(await json(CONFIRMATION_LIMIT))
      return [200, store.confirm(credential, form!, digest)]
    }),
    firm("DELETE /v1/forms/:form", ({ ids: [form] }, credential) => [200, store.withdraw(credential, form!)]),
    firm("DELETE /v1/forms/:form/links/:link", ({ ids: [form, link] }, credential) => [200, store.withdrawLink(credential, form!, link!)]),

    person("GET /v1/link", (_, link) => {
      // Before the form is read from the disk: a refused call must cost nothing.
      memory.check(link.credential_id, link.bytes)
      return [200, store.view(link)]
    }),
    person("PUT /v1/link/files/:file", async ({ request, ids: [file] }, link) => {
      const { created } = await store.upload(link, file!, lengthOf(request), request)
      return [created ? 201 : 200, {}]
    }),
    person("DELETE /v1/link/files/:file", ({ ids: [file] }, link) => {
      store.removeUpload(link, file!)
      return [204]
    }),
    person("POST /v1/link/answer", async ({ json }, link) => {
      store.checkAnswer(link)
      if (answering.has(link.id)) throw new Refusal("busy")
      answering.add(link.id)
      try {
        const post = readAnswerPost(await json(answerPostLimit(limits)), limits)
        return [200, store.sendAnswer(link, post)]
      } finally {
        answering.delete(link.id)
      }
    }),
  ]
}

const DISK_FULL = "disk_full"
const SQLITE_FULL = 13

/** The code of a system fault or the class of another one. The text of an error can hold a path or an id, so it is never used. */
function reasonOf(error: unknown): string {
  const { code, errcode, name } = error as { code?: string; errcode?: number; name: string }
  return code === "ENOSPC" || errcode === SQLITE_FULL ? DISK_FULL : (code ?? name)
}

const HEADERS = {
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
}

function send(response: ServerResponse, status: number, body: object): void {
  sendText(response, status, JSON.stringify(body))
}

function sendText(response: ServerResponse, status: number, json?: string): void {
  response.writeHead(status, { ...HEADERS, ...(json ? { "content-type": "application/json" } : {}) })
  response.end(json)
}

/** Node ends a body at this length and fails a shorter one, so a check of the length is a check of the body. */
function lengthOf(request: IncomingMessage): number {
  const length = request.headers["content-length"]
  if (length === undefined) throw new Refusal("length_required")
  return Number(length)
}

async function readJson(request: IncomingMessage, most: number, memory: Memory, credentialId: string): Promise<unknown> {
  const length = lengthOf(request)
  if (length > most) throw new Refusal("too_large")
  const release = memory.hold(credentialId, length)
  try {
    // One buffer of the length that is counted. A list of small parts could take much more.
    const body = Buffer.allocUnsafe(length)
    let at = 0
    for await (const part of request) at += part.copy(body, at)
    return parse(body.toString())
  } finally {
    release()
  }
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new Refusal("invalid")
  }
}
