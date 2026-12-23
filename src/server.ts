// The HTTP side of the relay. PROTOCOL.md describes each route for the two sides that call it.
import { createReadStream, openSync } from "node:fs"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo, Socket } from "node:net"
import { pipeline } from "node:stream/promises"
import { answerPostLimit, formPostLimit, readAnswerPost, readFormPost } from "./bodies.ts"
import { HEADERS, PAGE, PAGE_HEADERS, type PageFile, pageFiles } from "./pageFiles.ts"
import { callerOf, Rate } from "./rate.ts"
import { REFUSALS, Refusal } from "./refusal.ts"
import type { Credential, Link, Store, StoredFile } from "./store.ts"

const MINUTE = 60_000
/** How often Node looks for a request that takes too long. */
const CHECK_REQUESTS = 5000
/** What a caller that does not read holds in memory of a file. */
const PART_BYTES = 16 * 1024

type Call = {
  request: IncomingMessage
  response: ServerResponse
  ids: string[]
  query: URLSearchParams
}
/** The status and the JSON of an answer, which is always small. A route that sends a file returns null. */
type Reply = [status: number, body?: object] | null
type FirmRun = (call: Call, credential: Credential) => Reply | Promise<Reply>
type PersonRun = (call: Call, link: Link) => Reply | Promise<Reply>
type Route = { name: string; path: RegExp } & (
  | { by: "anyone"; run: (call: Call) => Reply }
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
  /** The connections with a call that is not at its end. */
  const calling = new WeakSet<Socket>()
  // A line of the log has the name of a route and the code of a fault. It never has a path, an id, an address or the text of an error.
  const write = (event: string, fields: object = {}) => log(JSON.stringify({ at: new Date(now()).toISOString(), event, ...fields }))
  const routes = routesOf(store)

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // Node starts each call of a connection when it arrives, also before the last one ended. Such a caller could pile up calls, so it is cut off.
    const { socket } = request
    if (calling.has(socket)) return void socket.destroy()
    calling.add(socket)
    response.once("close", () => calling.delete(socket))
    // Not `new URL`: it throws on a path such as "//".
    const [pathname, search] = request.url!.split("?") as [string, string?]
    const route = routes.find(({ name, path }) => name.startsWith(`${request.method} `) && path.test(pathname))
    try {
      if (!route) throw new Refusal("not_found")
      const ids = route.path.exec(pathname)!.slice(1)
      const reply = await run(route, { request, response, ids, query: new URLSearchParams(search) })
      if (reply) send(response, ...reply)
    } catch (error) {
      refuse(response, error, route?.name)
    }
  }

  function run(route: Route, call: Call): Reply | Promise<Reply> {
    const { request } = call
    if (route.by === "anyone") return route.run(call)
    const caller = callerOf(String(request.socket.remoteAddress), request.headers["x-forwarded-for"] as string | undefined, proxyHops)
    const bearer = /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1] ?? ""
    // After too many guesses each call of the address is refused before the look-up, so the answer does not tell a right guess.
    rate.check("failure", caller, limits.failuresPerAddress)
    if (route.by === "firm") {
      const credential = store.credentialOf(bearer)
      if (!credential) return failure("unauthorized")
      rate.count("credential", credential.id, limits.requestsPerCredential)
      if (request.method === "PUT") rate.count("post", credential.id, limits.postsPerCredential)
      return route.run(call, credential)
    }
    rate.count("address", caller, limits.requestsPerAddress)
    const link = store.linkOf(bearer)
    if (!link) return failure("not_found")
    return route.run(call, link)

    function failure(code: "unauthorized" | "not_found"): never {
      rate.count("failure", caller, limits.failuresPerAddress)
      throw new Refusal(code)
    }
  }

  function refuse(response: ServerResponse, error: unknown, route = "none"): void {
    const reason = reasonOf(error)
    const code = error instanceof Refusal ? error.code : reason === DISK_FULL ? "relay_full" : "fault"
    // A caller that goes away in the middle of a transfer, or takes too long for it, is no fault of the relay.
    const wentAway = reason === "ERR_STREAM_PREMATURE_CLOSE" || reason === "ECONNRESET"
    if (!(error instanceof Refusal) && !wentAway) write("fault", { route, reason })
    if (response.headersSent) response.destroy()
    else {
      if (code === "too_many_requests") response.setHeader("retry-after", "60")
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

const SHAPES: Record<string, string> = {
  form: "([\\w-]{22})",
  file: "([\\w-]{22})",
  link: "([\\w-]{43})",
  digest: "([\\w-]{43})",
  any: "(.*)",
  asset: "(src/.+)",
}

/** "GET /v1/forms/:form/answer" gives the name for the log and the pattern of the path. */
function at(name: string): { name: string; path: RegExp } {
  const path = name.slice(name.indexOf("/")).replace(/:(\w+)/g, (_, part: string) => SHAPES[part]!)
  return { name, path: new RegExp(`^${path}$`) }
}
const anyone = (name: string, run: (call: Call) => Reply): Route => ({ ...at(name), by: "anyone", run })
const firm = (name: string, run: FirmRun): Route => ({ ...at(name), by: "firm", run })
const person = (name: string, run: PersonRun): Route => ({ ...at(name), by: "person", run })

function routesOf(store: Store): Route[] {
  const { limits } = store
  const files = pageFiles()
  /** The open form and the open answer of each link. */
  const open = new Map<string, ServerResponse>()
  /**
   * The system keeps up to some MB for a connection that does not read, so a link has only one open call of each of these kinds. A new one
   * ends the one before: a person who lost the connection can go on at once.
   */
  function onlyOne(call: string, response: ServerResponse): void {
    open.get(call)?.destroy()
    open.set(call, response)
    response.once("close", () => {
      if (open.get(call) === response) open.delete(call)
    })
  }
  return [
    anyone("GET /healthz", () => {
      store.check()
      return [200, { ok: true }]
    }),
    // Each address under /f gives the page, also a cut one: the page then says so in words.
    anyone("GET /f/:any", ({ request, response }) => sendPage(request, response, files.get(PAGE)!)),
    anyone("GET /:asset", ({ request, response, ids: [name] }) => {
      const file = files.get(name!)
      if (!file) throw new Refusal("not_found")
      return sendPage(request, response, file)
    }),

    firm("PUT /v1/forms/:form", async ({ request, ids: [form] }, credential) => {
      const length = lengthOf(request, formPostLimit(limits))
      const post = readFormPost(parse(await store.receivePost(credential, form!, length, request)), limits)
      const { created, state } = store.post(credential, form!, post)
      return [created ? 201 : 200, { state }]
    }),
    firm("GET /v1/events", ({ query }, { id }) => [200, store.events(id, placeOf(query))]),
    firm("GET /v1/waiting", ({ query }, { id }) => [200, store.events(id, placeOf(query), "waiting")]),
    firm("GET /v1/forms/:form/answer", ({ ids: [form] }, { id }) => [200, store.answer(id, form!)]),
    firm("GET /v1/forms/:form/answer/bytes", ({ response, ids: [form] }, { id }) => sendFile(response, store.answerBytes(id, form!))),
    firm("GET /v1/forms/:form/files/:file", ({ response, ids: [form, file] }, { id }) => sendFile(response, store.file(id, form!, file!))),
    firm("POST /v1/forms/:form/confirm/:digest", ({ ids: [form, digest] }, credential) => [200, store.confirm(credential, form!, digest!)]),
    firm("DELETE /v1/forms/:form", ({ ids: [form] }, credential) => [200, store.withdraw(credential, form!)]),
    firm("DELETE /v1/forms/:form/links/:link", ({ ids: [form, link] }, credential) => [200, store.withdrawLink(credential, form!, link!)]),

    person("GET /v1/link", (_, link) => [200, store.view(link)]),
    person("GET /v1/link/form", ({ response }, link) => {
      onlyOne(`form ${link.id}`, response)
      return sendFile(response, store.form(link))
    }),
    person("PUT /v1/link/files/:file", async ({ request, ids: [file] }, link) => {
      const { created } = await store.upload(link, file!, lengthOf(request, limits.fileBytes), request)
      return [created ? 201 : 200, {}]
    }),
    person("DELETE /v1/link/files/:file", ({ ids: [file] }, link) => {
      store.removeUpload(link, file!)
      return [204]
    }),
    person("POST /v1/link/answer", async ({ request, response }, link) => {
      store.checkAnswer(link)
      const length = lengthOf(request, answerPostLimit(limits))
      onlyOne(`answer ${link.id}`, response)
      return [200, store.sendAnswer(link, readAnswerPost(parse(await store.receiveAnswer(length, request)), limits))]
    }),
  ]

  /** Send a file part by part, as fast as the caller reads. A file that is deleted meanwhile stays readable until this ends. */
  async function sendFile(response: ServerResponse, { path, size }: StoredFile): Promise<null> {
    // Opened in the same moment as the look-up, so no deletion comes between the two.
    const content = createReadStream(path, { fd: openSync(path, "r"), highWaterMark: PART_BYTES })
    // The caller has the last byte before this call is at its end here. A new call on the connection would come too early, so it closes.
    const headers = { "content-type": "application/octet-stream", "content-length": size, connection: "close" }
    response.writeHead(200, { ...HEADERS, ...headers })
    const end = setTimeout(() => response.destroy(), limits.requestSeconds * 1000)
    try {
      await pipeline(content, response)
      return null
    } finally {
      clearTimeout(end)
    }
  }
}

const DISK_FULL = "disk_full"
const SQLITE_FULL = 13

/** The code of a system fault or the class of another one. The text of an error can hold a path or an id, so it is never used. */
function reasonOf(error: unknown): string {
  const { code, errcode, name } = error as { code?: string; errcode?: number; name: string }
  return code === "ENOSPC" || errcode === SQLITE_FULL ? DISK_FULL : (code ?? name)
}

function sendPage(request: IncomingMessage, response: ServerResponse, { type, body, gzip }: PageFile): null {
  const zipped = /\bgzip\b/.test(String(request.headers["accept-encoding"]))
  const content = zipped ? gzip : body
  const encoding = zipped ? { "content-encoding": "gzip" } : {}
  response.writeHead(200, { ...PAGE_HEADERS, ...encoding, vary: "accept-encoding", "content-type": type, "content-length": content.length })
  response.end(content)
  return null
}

function send(response: ServerResponse, status: number, body?: object): void {
  response.writeHead(status, { ...HEADERS, ...(body ? { "content-type": "application/json" } : {}) })
  response.end(body && JSON.stringify(body))
}

function placeOf(query: URLSearchParams): number {
  const after = query.get("after") ?? "0"
  if (!/^\d{1,15}$/.test(after)) throw new Refusal("invalid")
  return Number(after)
}

/** Node ends a body at this length and fails a shorter one, so a check of the length is a check of the body. */
function lengthOf(request: IncomingMessage, most: number): number {
  const length = request.headers["content-length"]
  if (length === undefined) throw new Refusal("length_required")
  if (Number(length) > most) throw new Refusal("too_large")
  return Number(length)
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new Refusal("invalid")
  }
}
