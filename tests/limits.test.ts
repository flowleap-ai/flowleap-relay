import assert from "node:assert/strict"
import { readdirSync, statfsSync, statSync } from "node:fs"
import { Agent, request } from "node:http"
import { once } from "node:events"
import { connect } from "node:net"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { type TestContext, test } from "node:test"
import { setTimeout as wait } from "node:timers/promises"
import { linkToken, newId, sealedFileSize, toBase64url } from "../src/crypto/index.ts"
import { DEFAULT_LIMITS, type Limits, limitsFrom } from "../src/limits.ts"
import { confirm, halfRequest, Person, type SentForm, type TestRelay, testRelay } from "./support/relay.ts"

/** The uploads and the bodies that are arriving: all files but the forms and the answers. */
function stored(relay: TestRelay): number {
  const db = new DatabaseSync(join(relay.data, "relay.db"))
  const { n } = db.prepare("SELECT count(*) AS n FROM files WHERE id IN ('form', 'answer')").get() as { n: number }
  db.close()
  return readdirSync(join(relay.data, "files")).length - n
}
const blob = (size: number) => new Blob([new Uint8Array(size)])

test("the default of a file is 25 MB of the person", () => {
  assert.equal(DEFAULT_LIMITS.fileBytes, sealedFileSize(25 * 1024 * 1024))
})

test("the size of a form and the number of links", async (t) => {
  const relay = await testRelay(t, { formBytes: 5000, linksPerForm: 2 })
  const firm = relay.firm()
  const { formId, post } = await firm.seal()
  assert.deepEqual(await firm.call("PUT", `/forms/${formId}`, { ...post, form: toBase64url(new Uint8Array(5001)) }), {
    status: 413,
    body: { error: "too_large" },
  })
  const huge = await firm.call("PUT", `/forms/${formId}`, { ...post, form: "a".repeat(100_000) })
  assert.equal(huge.status, 413, "refused by its length, before the relay reads it")
  const three = await firm.seal({ names: ["a", "b", "c"] })
  assert.equal((await firm.call("PUT", `/forms/${three.formId}`, three.post)).status, 413)
  assert.equal((await firm.call("PUT", `/forms/${formId}`, { ...post, form: toBase64url(new Uint8Array(5000)) })).status, 201)
})

test("the size of a file and of an answer", async (t) => {
  const relay = await testRelay(t, { fileBytes: 1000, answerBytes: 5000 })
  const sent = await relay.firm().send()
  const anna = new Person(relay.url, sent, 0)
  assert.deepEqual(await anna.call("PUT", `/files/${newId()}`, blob(1001)), { status: 413, body: { error: "too_large" } })
  assert.equal((await anna.call("PUT", `/files/${newId()}`, blob(1000))).status, 201)
  assert.equal((await anna.call("POST", "/answer", { answer: toBase64url(new Uint8Array(5001)), files: [] })).status, 413)
  assert.equal((await anna.answer({ q1: "x".repeat(5000) })).status, 413)
  assert.equal((await anna.answer({ q1: "x" })).status, 200)
})

test("the files and the bytes of one link, and one link cannot use the room of another", async (t) => {
  const relay = await testRelay(t, { filesPerLink: 2, bytesPerLink: 1500, bytesPerForm: 2500 })
  const sent = await relay.firm().send()
  const [anna, tom] = [new Person(relay.url, sent, 0), new Person(relay.url, sent, 1)]
  const full = { status: 413, body: { error: "quota" } }
  const put = (person: Person, size: number) => person.call("PUT", `/files/${newId()}`, blob(size))
  assert.equal((await put(anna, 1000)).status, 201)
  assert.deepEqual(await put(anna, 1501), full, "one file with more than the bytes of the link")
  assert.equal((await put(anna, 500)).status, 201)
  assert.equal(stored(relay), 2)
  assert.deepEqual(await put(tom, 1001), full, "bytes of the form")
  assert.equal((await put(tom, 1000)).status, 201)
  assert.deepEqual(await put(tom, 1001), full, "the room of the form counts what the drop gives back, and it is not enough")
  assert.equal(stored(relay), 3, "a refused upload drops nothing")
})

test("a new upload takes the room of the oldest ones of its link, and an answer that wants one of them hears it", async (t) => {
  const relay = await testRelay(t, { filesPerLink: 3, bytesPerLink: 3000 })
  const firm = relay.firm()
  const sent = await firm.send()
  const [anna, tom] = [new Person(relay.url, sent, 0), new Person(relay.url, sent, 1)]
  const other = await tom.upload("of Tom")
  const files = []
  for (const name of ["a", "b", "c"]) files.push(await anna.upload("x", name))
  const [a, b, c] = files.map(({ entry }) => entry)
  const d = await anna.upload("x", "d")
  assert.equal(d.reply.status, 201)
  assert.equal(stored(relay), 4)
  assert.deepEqual(await anna.answer({}, [a!, d.entry]), { status: 409, body: { error: "file_missing" } })
  const large = await anna.upload(new Uint8Array(2982), "large")
  assert.equal(large.reply.status, 201)
  assert.equal(stored(relay), 2, "three went for the bytes of one")
  assert.deepEqual(await anna.answer({}, [c!]), { status: 409, body: { error: "file_missing" } })
  assert.equal((await anna.call("PUT", `/files/${b!.id}`, files[1]!.sealed)).status, 201, "an upload that was dropped can come again")
  assert.equal((await tom.answer({}, [other.entry])).status, 200)
})

test("uploads at the same time cannot pass a limit together", async (t) => {
  const relay = await testRelay(t, { filesPerLink: 3 })
  const sent = await relay.firm().send()
  const anna = new Person(relay.url, sent, 0)
  const replies = await Promise.all(Array.from({ length: 8 }, () => anna.call("PUT", `/files/${newId()}`, blob(400_000))))
  assert.deepEqual(replies.map((reply) => reply.status).sort(), [201, 201, 201, 413, 413, 413, 413, 413])
  assert.equal(stored(relay), 3)
})

test("a repeated upload needs no room, and writes nothing to the disk", async (t) => {
  const relay = await testRelay(t, { filesPerLink: 1 })
  const sent = await relay.firm().send()
  const anna = new Person(relay.url, sent, 0)
  const id = newId()
  const file = blob(8_000_000)
  assert.equal((await anna.call("PUT", `/files/${id}`, file)).status, 201)
  let most = 0
  const watch = setInterval(() => (most = Math.max(most, stored(relay))), 1)
  const replies = await Promise.all(Array.from({ length: 10 }, () => anna.call("PUT", `/files/${id}`, file)))
  clearInterval(watch)
  assert.deepEqual(new Set(replies.map((reply) => reply.status)), new Set([200]))
  assert.equal(most, 1)
})

test("the forms and the bytes of one credential, and the answer always has room", async (t) => {
  const relay = await testRelay(t, { formsPerCredential: 2, bytesPerCredential: 55_000, answerBytes: 13_000 })
  const firm = relay.firm()
  const sent = await firm.send()
  await firm.send()
  const third = await firm.seal()
  assert.deepEqual(await firm.call("PUT", `/forms/${third.formId}`, third.post), { status: 413, body: { error: "quota" } })
  const anna = new Person(relay.url, sent, 0)
  assert.equal((await anna.call("PUT", `/files/${newId()}`, blob(30_000))).status, 413)
  assert.equal((await anna.answer({ q1: "x".repeat(9000) })).status, 200)
  assert.equal((await relay.firm().call("PUT", `/forms/${third.formId}`, third.post)).status, 201, "another firm has its own room")
  const large = await testRelay(t, { bytesPerCredential: 8000, answerBytes: 100 })
  const other = large.firm()
  await other.send()
  const second = await other.seal()
  assert.equal((await other.call("PUT", `/forms/${second.formId}`, second.post)).status, 413, "bytes of the credential")
})

test("an accepted form always has room for its answer, and the answers do not pass the room of the firm", async (t) => {
  const answerBytes = 40_000
  const relay = await testRelay(t, { answerBytes, bytesPerCredential: 200_000 })
  const firm = relay.firm()
  const accepted: SentForm[] = []
  for (;;) {
    const sent = await firm.seal()
    const { status } = await firm.call("PUT", `/forms/${sent.formId}`, sent.post)
    if (status === 413) break
    accepted.push(sent)
  }
  assert.equal(accepted.length, 4)
  for (const sent of accepted) {
    const answer = { answer: toBase64url(new Uint8Array(answerBytes)), files: [] }
    assert.equal((await new Person(relay.url, sent, 0).call("POST", "/answer", answer)).status, 200)
  }
  const sizes = readdirSync(join(relay.data, "files")).map((name) => statSync(join(relay.data, "files", name)).size)
  const all = sizes.reduce((sum, size) => sum + size, 0)
  assert.ok(all > 4 * answerBytes && all <= 200_000, String(all))
  await confirm(firm, accepted[0]!)
  await firm.send()
})

/** Limits that leave only the free space of the volume, and that space. */
async function volume(t: TestContext, limits: Partial<Limits> = {}) {
  const relay = await testRelay(t, { freeBytes: 0, bytesPerCredential: 1e15, bytesPerForm: 1e15, bytesPerLink: 1e15, ...limits })
  const { bavail, bsize } = statfsSync(relay.data)
  return { relay, firm: relay.firm(), free: bavail * bsize }
}
const full = { status: 503, body: { error: "relay_full" } }

test("the volume keeps the room of one answer for each open form of all firms", async (t) => {
  const { relay, firm, free } = await volume(t)
  relay.store.limits.answerBytes = Math.floor(free * 0.4)
  const [first] = [await firm.send(), await relay.firm().send()]
  const third = await firm.seal()
  assert.deepEqual(await firm.call("PUT", `/forms/${third.formId}`, third.post), full)
  await firm.call("DELETE", `/forms/${first.formId}`)
  assert.equal((await firm.call("PUT", `/forms/${third.formId}`, third.post)).status, 201)
})

test("a body that is still open takes its room: on the volume and in the room of the firm", async (t) => {
  const { relay, firm, free } = await volume(t, { fileBytes: 1e15 })
  const most = Math.floor(free * 0.6)
  const sent = await firm.send()
  const route = () => `PUT /v1/link/files/${newId()}`
  const upload = await halfRequest(relay.url, await tokenOf(sent), route(), { length: most, send: 10 })
  await wait(50)
  const second = await halfRequest(relay.url, await tokenOf(sent, 1), route(), { length: most, send: 10 })
  assert.match(String(await Promise.race([second.reply, wait(1000, "accepted")])), /^HTTP\/1.1 503/)
  upload.socket.destroy()

  relay.store.limits.answerBytes = 1000
  relay.store.limits.bytesPerCredential = 20_000
  const other = relay.firm()
  const [open, next] = [await other.seal(), await other.seal()]
  const post = await halfRequest(relay.url, other.credential, `PUT /v1/forms/${open.formId}`, { length: 14_000, send: 10 })
  await wait(50)
  assert.equal((await other.call("PUT", `/forms/${next.formId}`, next.post)).status, 413)
  post.socket.destroy()
  await wait(50)
  assert.equal((await other.call("PUT", `/forms/${next.formId}`, next.post)).status, 201)
})

test("the last free space is for a confirmation and a withdrawal, which make room", async (t) => {
  const relay = await testRelay(t)
  const firm = relay.firm()
  const [answered, open, last] = [await firm.send(), await firm.send(), await firm.send()]
  await new Person(relay.url, answered, 0).answer({ q1: "a" })
  Object.assign(relay.store.limits, { lastBytes: Number.MAX_SAFE_INTEGER })
  assert.deepEqual(await new Person(relay.url, open, 0).answer({ q1: "a" }), full)
  assert.equal((await confirm(firm, answered)).status, 200)
  assert.equal((await firm.call("DELETE", `/forms/${open.formId}/links/${open.links[0]!.id}`)).status, 200)
  assert.equal((await firm.call("DELETE", `/forms/${last.formId}`)).status, 200)
})

test("the sweep does not touch an answer that is still arriving", async (t) => {
  const relay = await testRelay(t)
  const sent = await relay.firm().send()
  const text = JSON.stringify(await new Person(relay.url, sent, 0).seal({ q1: "a" }))
  const { socket, reply } = await halfRequest(relay.url, await tokenOf(sent), ANSWER, { length: text.length })
  socket.write(text.slice(0, 100))
  while (stored(relay) === 0) await wait(5)
  relay.store.sweep()
  assert.equal(stored(relay), 1)
  socket.write(text.slice(100))
  assert.match(await reply, /^HTTP\/1.1 200/)
})

test("a caller that uses its connection again at once gets each reply", async (t) => {
  const relay = await testRelay(t, { requestsPerAddress: 10_000 })
  const firm = relay.firm()
  const sent = await firm.send()
  const agent = new Agent({ keepAlive: true, maxSockets: 1 })
  t.after(() => agent.destroy())
  const get = (path: string, bearer: string) =>
    new Promise<number>((done, fail) => {
      const call = request(`${relay.url}${path}`, { agent, headers: { authorization: `Bearer ${bearer}` } }, (reply) => {
        reply.resume().on("error", fail)
        reply.on("end", () => done(reply.statusCode!))
      })
      call.on("error", fail).end()
    })
  const token = await tokenOf(sent)
  // Both wait for the one connection, so the second goes on it in the moment when the first has its last byte.
  for (let round = 0; round < 200; round++)
    assert.deepEqual(await Promise.all([get("/v1/link/form", token), get("/v1/events", firm.credential)]), [200, 200], `round ${round}`)
})

test("a full disk refuses new forms and files, and still takes the answer", async (t) => {
  const limits = { ...DEFAULT_LIMITS, freeBytes: 0 }
  const relay = await testRelay(t, limits)
  const firm = relay.firm()
  const sent = await firm.send()
  relay.store.limits.freeBytes = Number.MAX_SAFE_INTEGER
  const anna = new Person(relay.url, sent, 0)
  const next = await firm.seal()
  assert.deepEqual(await firm.call("PUT", `/forms/${next.formId}`, next.post), full)
  assert.deepEqual(await relay.firm().call("PUT", `/forms/${sent.formId}`, sent.post), full, "the id of another firm is no repeat")
  assert.deepEqual(await firm.call("PUT", `/forms/${sent.formId}`, sent.post), { status: 200, body: { state: "open" } }, "a repeat")
  assert.deepEqual(await anna.call("PUT", `/files/${newId()}`, blob(1)), full)
  assert.equal((await anna.answer({ q1: "a" })).status, 200)
})

test("guesses of a link or of a credential are stopped, per address and for one minute", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] })
  const relay = await testRelay(t, { failuresPerAddress: 3 }, { proxyHops: 1 })
  const firm = relay.firm()
  const sent = await firm.send()
  const guess = (path: string, address: string) =>
    fetch(`${relay.url}/v1${path}`, {
      headers: { authorization: `Bearer ${toBase64url(crypto.getRandomValues(new Uint8Array(32)))}`, "x-forwarded-for": address },
    })
  const statuses = []
  for (const path of ["/link", "/events", "/link", "/link"]) statuses.push((await guess(path, "203.0.113.5")).status)
  assert.deepEqual(statuses, [404, 401, 404, 429])
  const good = new Person(relay.url, sent, 0, { "x-forwarded-for": "203.0.113.5" })
  assert.equal((await good.call("GET", "")).status, 429, "after too many guesses the relay does not say which guess is right")
  assert.equal((await guess("/link", "203.0.113.6")).status, 404, "another address")
  assert.equal((await guess("/link", "203.0.113.5, 203.0.113.7")).status, 404, "the part that a caller can write itself does not count")
  // The clock on the wall goes back: the limit must still end after one real minute.
  relay.clock.now -= 3_600_000
  t.mock.timers.tick(60_000)
  assert.equal((await good.call("GET", "")).status, 200)
})

test("the addresses of one IPv6 network count together", async (t) => {
  const relay = await testRelay(t, { failuresPerAddress: 1 }, { proxyHops: 1 })
  const guess = async (address: string) =>
    (await fetch(`${relay.url}/v1/link`, { headers: { authorization: "Bearer x", "x-forwarded-for": address } })).status
  assert.equal(await guess("2001:db8::1"), 404)
  assert.equal(await guess("2001:db8:0:0:9:9:9:9"), 429)
  assert.equal(await guess("2001:db8:0:1::1"), 404)
  assert.equal(await guess("::ffff:203.0.113.5"), 404)
  assert.equal(await guess("::ffff:203.0.113.6"), 404)
  assert.equal(await guess("203.0.113.6"), 429)
})

test("the requests of an address, and the requests and posts of a credential, for one minute", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] })
  const relay = await testRelay(t, { requestsPerAddress: 3, requestsPerCredential: 4, postsPerCredential: 2 })
  const [firm, other] = [relay.firm(), relay.firm()]
  const [first] = [await firm.send(), await firm.send()]
  const third = await firm.seal()
  const refused = await firm.call("PUT", `/forms/${third.formId}`, third.post)
  assert.deepEqual(refused, { status: 429, body: { error: "too_many_requests" } })
  assert.equal((await firm.call("GET", "/events")).status, 200)
  assert.equal((await firm.call("GET", "/events")).status, 429)
  assert.equal((await other.call("GET", "/events")).status, 200)
  const token = await linkToken(first.formId, first.links[0]!.secret)
  const open = () => fetch(`${relay.url}/v1/link`, { headers: { authorization: `Bearer ${token}` } })
  for (const status of [200, 200, 200, 429]) assert.equal((await open()).status, status)
  assert.equal((await open()).headers.get("retry-after"), "60")
  t.mock.timers.tick(60_000)
  assert.equal((await open()).status, 200, "the address")
  assert.equal((await firm.call("PUT", `/forms/${third.formId}`, third.post)).status, 201, "the credential and its posts")
})

/** An upload that sends a half of its body, and then nothing. */
async function startUpload(relay: TestRelay, person: Person, send = 50_000) {
  const token = await linkToken(person.sent.formId, person.link.secret)
  const { socket, reply } = await halfRequest(relay.url, token, `PUT /v1/link/files/${newId()}`, { length: 100_000, send })
  while (stored(relay) === 0) await wait(5)
  return { socket, closed: reply }
}

async function nothingStored(relay: TestRelay) {
  for (let round = 0; round < 200 && stored(relay); round++) await wait(5)
  assert.equal(stored(relay), 0)
}

test("a broken upload leaves nothing, and gives its room back", async (t) => {
  const relay = await testRelay(t, { filesPerLink: 1 })
  const sent = await relay.firm().send()
  const anna = new Person(relay.url, sent, 0)
  const upload = await startUpload(relay, anna)
  assert.equal((await anna.upload("x")).reply.status, 413, "the open upload holds its place")
  relay.store.sweep()
  assert.equal(stored(relay), 1, "the sweep does not touch an open upload")
  upload.socket.destroy()
  await nothingStored(relay)
  assert.equal((await anna.upload("x")).reply.status, 201)
})

test("an upload that stops sending is closed", async (t) => {
  const relay = await testRelay(t, { idleSeconds: 1 })
  const sent = await relay.firm().send()
  const upload = await startUpload(relay, new Person(relay.url, sent, 0))
  assert.equal(await upload.closed, "")
  await nothingStored(relay)
})

test("an upload that is still open when the form is answered or withdrawn is thrown away", async (t) => {
  const relay = await testRelay(t)
  const firm = relay.firm()
  for (const end of ["answer", "withdraw", "end of the credential"]) {
    const sent = await firm.send()
    const upload = await startUpload(relay, new Person(relay.url, sent, 1))
    if (end === "answer") await new Person(relay.url, sent, 0).answer({ q1: "a" })
    else if (end === "withdraw") await firm.call("DELETE", `/forms/${sent.formId}`)
    else relay.store.endCredential(firm.credential.split(".")[1]!, { deleteAnswers: true })
    upload.socket.write(new Uint8Array(50_000))
    const status = { answer: "409", withdraw: "410", "end of the credential": "404" }[end]
    assert.match(await upload.closed, new RegExp(`^HTTP/1.1 ${status}`), end)
    await nothingStored(relay)
  }
})

test("two uploads with one file id at the same time keep one file", async (t) => {
  const relay = await testRelay(t)
  const sent = await relay.firm().send()
  const anna = new Person(relay.url, sent, 0)
  const id = newId()
  const replies = await Promise.all([1, 2].map(() => anna.call("PUT", `/files/${id}`, blob(300_000))))
  assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 201])
  assert.equal(stored(relay), 1)
  const next = newId()
  const contents = [blob(300_000), new Blob([new Uint8Array(300_000).fill(1)])]
  const different = await Promise.all(contents.map((content) => anna.call("PUT", `/files/${next}`, content)))
  assert.deepEqual(different.map((reply) => reply.status).sort(), [201, 409])
  assert.equal(stored(relay), 2)
})

const ANSWER = "POST /v1/link/answer"
const tokenOf = (sent: SentForm, place = 0) => linkToken(sent.formId, sent.links[place]!.secret)

test("a link that can send no answer hears it before the relay reads a byte of the answer", async (t) => {
  const relay = await testRelay(t)
  const firm = relay.firm()
  const [withdrawn, answered] = [await firm.send(), await firm.send()]
  await firm.call("DELETE", `/forms/${withdrawn.formId}/links/${withdrawn.links[0]!.id}`)
  await new Person(relay.url, answered, 1).answer({ q1: "a" })
  for (const [sent, status] of [
    [withdrawn, 410],
    [answered, 409],
  ] as const) {
    const { reply, socket } = await halfRequest(relay.url, await tokenOf(sent), ANSWER, { length: 1_390_000 })
    const first = await Promise.race([
      reply,
      new Promise((done) => socket.once("data", (part) => done(String(part)))),
      wait(2000, "nothing"),
    ])
    assert.match(String(first), new RegExp(`^HTTP/1.1 ${status}`))
    socket.destroy()
  }
})

test("a link has one open answer and one open form: a new one ends the one before, and no other link", async (t) => {
  const relay = await testRelay(t, { formBytes: LARGE })
  const sent = await sendLarge(relay)
  const [anna, tom] = [await tokenOf(sent), await tokenOf(sent, 1)]
  const start = (token: string) =>
    Promise.all([
      halfRequest(relay.url, token, ANSWER, { length: 10_000, send: 100 }),
      halfRequest(relay.url, token, "GET /v1/link/form", { length: 0 }),
    ])
  const [lost, again] = [await start(anna), await start(anna)]
  const other = await start(tom)
  for (const [, form] of [lost, again, other]) form.socket.pause()
  await wait(100)
  const person = new Person(relay.url, sent, 0)
  assert.equal((await person.form()).bytes.length, LARGE)
  for (const [, form] of [lost, again]) {
    form.socket.resume()
    assert.ok((await form.reply).length < LARGE, "the form of the lost connection")
  }
  // The file of an answer that ended goes a moment later.
  for (let round = 0; round < 200 && stored(relay) > 2; round++) await wait(5)
  assert.equal(stored(relay), 2, "the two answers that are still open")
  assert.equal((await person.answer({ q1: "a" })).status, 200, "the person can send again at once")
  for (const [answer] of [lost, again]) assert.equal(await answer.reply, "")
  assert.equal(stored(relay), 1, "the answer of the other link is still open")
  other[1].socket.resume()
  assert.ok((await other[1].reply).length > LARGE)
  assert.ok(!relay.logs.join().includes("fault"))
})

const LARGE = 12_000_000

/** A form that is too large for the buffers of a connection, so a caller that does not read it keeps the call open. */
async function sendLarge(relay: TestRelay): Promise<SentForm> {
  const firm = relay.firm()
  const sent = await firm.seal()
  const { status } = await firm.call("PUT", `/forms/${sent.formId}`, { ...sent.post, form: toBase64url(new Uint8Array(LARGE)) })
  assert.equal(status, 201)
  return sent
}

test("a call that arrives before the last one of its connection ended closes the connection", async (t) => {
  const relay = await testRelay(t, { formBytes: LARGE })
  const token = await tokenOf(await sendLarge(relay))
  const { credential } = relay.firm()
  const files = () => readdirSync("/dev/fd").length
  const { hostname, port } = new URL(relay.url)
  const socket = connect(Number(port), hostname).on("error", () => {})
  const closed = new Promise<string>((done) => socket.once("close", () => done("closed")))
  await once(socket, "connect")
  const before = files()
  const head = (path: string, bearer: string) => `GET ${path} HTTP/1.1\r\nHost: relay\r\nAuthorization: Bearer ${bearer}\r\n\r\n`
  socket.write(head("/v1/link/form", token) + head("/v1/events", credential).repeat(30))
  let text = ""
  socket.on("data", (part) => (text += part))
  assert.equal(await Promise.race([closed, wait(2000, "still open")]), "closed")
  assert.ok(text.length < LARGE, "no call of this connection came to its end")
  for (let round = 0; round < 200 && files() > before; round++) await wait(5)
  assert.ok(files() <= before, "no file stays open")
})

test("a request that takes too long is closed, also when it sends a byte now and then", async (t) => {
  const relay = await testRelay(t, { requestSeconds: 1 })
  const sent = await relay.firm().send()
  const upload = await startUpload(relay, new Person(relay.url, sent, 0))
  const drip = setInterval(() => upload.socket.write("x"), 200)
  t.after(() => clearInterval(drip))
  assert.match(String(await Promise.race([upload.closed, wait(15_000, "still open")])), /^HTTP\/1.1 408/)
  await nothingStored(relay)
})

test("a file that a caller reads too slowly is closed, also when it reads a little now and then", async (t) => {
  const relay = await testRelay(t, { requestSeconds: 1, formBytes: LARGE })
  const token = await tokenOf(await sendLarge(relay))
  const { socket, reply } = await halfRequest(relay.url, token, "GET /v1/link/form", { length: 0 })
  socket.pause()
  const drip = setInterval(() => socket.read(1000), 100)
  t.after(() => clearInterval(drip))
  await wait(1500)
  socket.resume()
  assert.ok((await reply).length < LARGE)
  await wait(50)
  assert.ok(!relay.logs.join().includes("fault"))
})

test("a body with no length is refused", async (t) => {
  const relay = await testRelay(t)
  const sent = await relay.firm().send()
  const token = await linkToken(sent.formId, sent.links[0]!.secret)
  const body = new Blob(["x"]).stream()
  const init = { method: "PUT", headers: { authorization: `Bearer ${token}` }, body, duplex: "half" } as RequestInit
  const reply = await fetch(`${relay.url}/v1/link/files/${newId()}`, init)
  assert.deepEqual([reply.status, await reply.json()], [411, { error: "length_required" }])
})

test("each limit has its environment variable, and a wrong value stops the start", () => {
  assert.equal(limitsFrom({}).fileBytes, DEFAULT_LIMITS.fileBytes)
  assert.equal(limitsFrom({ RELAY_FILE_BYTES: "1000" }).fileBytes, 1000)
  assert.equal(limitsFrom({ RELAY_FILES_PER_LINK: "3" }).filesPerLink, 3)
  for (const bad of ["", "-1", "25 MB", "1e9"]) assert.throws(() => limitsFrom({ RELAY_FILE_BYTES: bad }), /RELAY_FILE_BYTES/)
})
