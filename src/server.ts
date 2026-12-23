// The HTTP side of the relay. PROTOCOL.md describes each route for the two sides that call it.
import { open } from "node:fs/promises"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { pipeline } from "node:stream/promises"
import { answerPostLimit, formPostLimit, readAnswerPost, readConfirmation, readFormPost } from "./bodies.ts"
import { callerOf, Rate } from "./rate.ts"
import { REFUSALS, Refusal } from "./refusal.ts"
import type { Link, Store } from "./store.ts"

const SWEEP_EVERY = 60_000
const CONFIRMATION_LIMIT = 1000

type Call = { request: IncomingMessage; response: ServerResponse; ids: string[]; query: URLSearchParams }
/** The status and the JSON of an answer. A route that writes its own answer returns null. */
type Reply = [status: number, body?: object] | null
type FirmRun = (call: Call, credentialId: string) => Reply | Promise<Reply>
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
  const rate = new Rate(now)
  // A line of the log has the name of a route and the code of a fault. It never has a path, an id, an address or the text of an error.
  const write = (event: string, fields: object = {}) => log(JSON.stringify({ at: new Date(now()).toISOString(), event, ...fields }))
  const routes = routesOf(store)

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // Not `new URL`: it throws on a path such as "//".
    const [pathname, search] = request.url!.split("?") as [string, string?]
    const route = routes.find(({ name, path }) => name.startsWith(`${request.method} `) && path.test(pathname))
    try {
      if (!route) throw new Refusal("not_found")
      const call = { request, response, ids: route.path.exec(pathname)!.slice(1), query: new URLSearchParams(search) }
      const reply = await run(route, call)
      if (reply) send(response, ...reply)
    } catch (error) {
      refuse(response, error, route?.name)
    }
  }

  function run(route: Route, call: Call): Reply | Promise<Reply> {
    if (route.by === "anyone") return route.run(call)
    const { request } = call
    const caller = callerOf(String(request.socket.remoteAddress), request.headers["x-forwarded-for"] as string | undefined, proxyHops)
    const bearer = /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1] ?? ""
    // After too many guesses each call of the address is refused before the look-up, so the answer does not tell a right guess.
    rate.check("failure", caller, limits.failuresPerAddress)
    if (route.by === "firm") {
      const credentialId = store.credentialOf(bearer)
      if (!credentialId) return failure("unauthorized")
      rate.count("credential", credentialId, limits.requestsPerCredential)
      if (request.method === "PUT") rate.count("post", credentialId, limits.postsPerCredential)
      return route.run(call, credentialId)
    }
    rate.count("address", caller, limits.requestsPerAddress)
    const link = store.linkOf(bearer)
    return link ? route.run(call, link) : failure("not_found")

    function failure(code: "unauthorized" | "not_found"): never {
      rate.count("failure", caller, limits.failuresPerAddress)
      throw new Refusal(code)
    }
  }

  function refuse(response: ServerResponse, error: unknown, route = "none"): void {
    const code = error instanceof Refusal ? error.code : "fault"
    // A caller that goes away in the middle of a transfer is no fault of the relay.
    const reason = reasonOf(error)
    const wentAway = reason === "ERR_STREAM_PREMATURE_CLOSE" || reason === "ECONNRESET"
    if (code === "fault" && !wentAway) write("fault", { route, reason })
    if (response.headersSent) response.destroy()
    else {
      if (code === "too_many_requests") response.setHeader("retry-after", "60")
      send(response, REFUSALS[code], { error: code })
    }
  }

  function sweep(): void {
    try {
      const deleted = store.sweep()
      if (deleted.forms || deleted.files) write("swept", deleted)
    } catch (error) {
      write("fault", { route: "sweep", reason: reasonOf(error) })
    }
  }

  const server = createServer({ requestTimeout: limits.requestSeconds * 1000 }, handle)
  server.setTimeout(limits.idleSeconds * 1000)
  await new Promise<void>((done, fail) => server.once("error", fail).listen(port, host, done))
  sweep()
  const timer = setInterval(sweep, SWEEP_EVERY)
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
const anyone = (name: string, run: (call: Call) => Reply): Route => ({ ...at(name), by: "anyone", run })
const firm = (name: string, run: FirmRun): Route => ({ ...at(name), by: "firm", run })
const person = (name: string, run: PersonRun): Route => ({ ...at(name), by: "person", run })

function routesOf(store: Store): Route[] {
  const { limits } = store
  return [
    anyone("GET /healthz", () => {
      store.check()
      return [200, { ok: true }]
    }),

    firm("PUT /v1/forms/:form", async ({ request, ids: [form] }, credentialId) => {
      const post = readFormPost(await readJson(request, formPostLimit(limits)), limits)
      const { created, state } = store.post(credentialId, form!, post)
      return [created ? 201 : 200, { state }]
    }),
    firm("GET /v1/events", ({ query }, credentialId) => {
      const after = query.get("after") ?? "0"
      if (!/^\d{1,15}$/.test(after)) throw new Refusal("invalid")
      return [200, store.events(credentialId, Number(after))]
    }),
    firm("GET /v1/forms/:form/answer", ({ ids: [form] }, credentialId) => [200, store.answer(credentialId, form!)]),
    firm("GET /v1/forms/:form/files/:file", async ({ response, ids: [form, file] }, credentialId) => {
      const { path, size } = store.file(credentialId, form!, file!)
      const content = await open(path)
      response.writeHead(200, { ...HEADERS, "content-type": "application/octet-stream", "content-length": size })
      await pipeline(content.createReadStream(), response)
      return null
    }),
    firm("POST /v1/forms/:form/confirm", async ({ request, ids: [form] }, credentialId) => {
      const digest = readConfirmation(await readJson(request, CONFIRMATION_LIMIT))
      return [200, store.confirm(credentialId, form!, digest)]
    }),
    firm("DELETE /v1/forms/:form", ({ ids: [form] }, credentialId) => [200, store.withdraw(credentialId, form!)]),
    firm("DELETE /v1/forms/:form/links/:link", ({ ids: [form, link] }, credentialId) => [
      200,
      store.withdrawLink(credentialId, form!, link!),
    ]),

    person("GET /v1/link", (_, link) => [200, store.view(link)]),
    person("PUT /v1/link/files/:file", async ({ request, ids: [file] }, link) => {
      const { created } = await store.upload(link, file!, lengthOf(request), request)
      return [created ? 201 : 200, {}]
    }),
    person("DELETE /v1/link/files/:file", ({ ids: [file] }, link) => {
      store.removeUpload(link, file!)
      return [204]
    }),
    person("POST /v1/link/answer", async ({ request }, link) => {
      const post = readAnswerPost(await readJson(request, answerPostLimit(limits)), limits)
      return [200, store.sendAnswer(link, post)]
    }),
  ]
}

/** The code of a system fault or the class of another one. The text of an error can hold a path or an id, so it is never used. */
const reasonOf = (error: unknown): string => (error as { code?: string }).code ?? (error as Error).name

const HEADERS = {
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
}

function send(response: ServerResponse, status: number, body?: object): void {
  response.writeHead(status, { ...HEADERS, ...(body ? { "content-type": "application/json" } : {}) })
  response.end(body && JSON.stringify(body))
}

/** Node ends a body at this length and fails a shorter one, so a check of the length is a check of the body. */
function lengthOf(request: IncomingMessage): number {
  const length = request.headers["content-length"]
  if (length === undefined) throw new Refusal("length_required")
  return Number(length)
}

async function readJson(request: IncomingMessage, most: number): Promise<unknown> {
  if (lengthOf(request) > most) throw new Refusal("too_large")
  const parts: Buffer[] = []
  for await (const part of request) parts.push(part)
  try {
    return JSON.parse(Buffer.concat(parts).toString())
  } catch {
    throw new Refusal("invalid")
  }
}
