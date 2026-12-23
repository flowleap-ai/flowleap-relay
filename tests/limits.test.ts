import assert from "node:assert/strict"
import { readdirSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as wait } from "node:timers/promises"
import { linkToken, newId, sealedFileSize, toBase64url } from "../src/crypto/index.ts"
import { DEFAULT_LIMITS, limitsFrom } from "../src/limits.ts"
import { type Firm, halfRequest, Person, type SentForm, type TestRelay, testRelay } from "./support/relay.ts"

const stored = (relay: TestRelay) => readdirSync(join(relay.data, "files")).length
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
  assert.deepEqual(await put(anna, 501), full, "bytes of the link")
  assert.equal((await put(anna, 500)).status, 201)
  assert.deepEqual(await put(anna, 1), full, "files of the link")
  assert.deepEqual(await put(tom, 1001), full, "bytes of the form")
  assert.equal((await put(tom, 1000)).status, 201)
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
  const relay = await testRelay(t, { formsPerCredential: 2, bytesPerCredential: 10_000 })
  const firm = relay.firm()
  const sent = await firm.send()
  await firm.send()
  const third = await firm.seal()
  assert.deepEqual(await firm.call("PUT", `/forms/${third.formId}`, third.post), { status: 413, body: { error: "quota" } })
  const anna = new Person(relay.url, sent, 0)
  assert.equal((await anna.call("PUT", `/files/${newId()}`, blob(5000))).status, 413)
  assert.equal((await anna.answer({ q1: "x".repeat(9000) })).status, 200)
  assert.equal((await relay.firm().call("PUT", `/forms/${third.formId}`, third.post)).status, 201, "another firm has its own room")
  const large = await testRelay(t, { bytesPerCredential: 5000 })
  const other = large.firm()
  await other.send()
  const second = await other.seal()
  assert.equal((await other.call("PUT", `/forms/${second.formId}`, second.post)).status, 413, "bytes of the credential")
})

test("a full disk refuses new forms and files, and still takes the answer", async (t) => {
  const limits = { ...DEFAULT_LIMITS, freeBytes: 0 }
  const relay = await testRelay(t, limits)
  const firm = relay.firm()
  const sent = await firm.send()
  relay.store.limits.freeBytes = Number.MAX_SAFE_INTEGER
  const anna = new Person(relay.url, sent, 0)
  const next = await firm.seal()
  const full = { status: 503, body: { error: "relay_full" } }
  assert.deepEqual(await firm.call("PUT", `/forms/${next.formId}`, next.post), full)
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

test("the requests of an address, and the requests and posts of a credential", async (t) => {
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
const busy = { status: 503, body: { error: "busy" } }

/** Repeat a call until it is no longer busy: the relay sees the end of a connection a moment later. */
async function untilFree(call: () => Promise<{ status: number }>): Promise<number> {
  for (let round = 0; round < 200; round++) {
    const { status } = await call()
    if (status !== 503) return status
    await wait(5)
  }
  return 503
}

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

test("a link sends one answer at a time", async (t) => {
  const relay = await testRelay(t)
  const sent = await relay.firm().send()
  const [anna, tom] = [new Person(relay.url, sent, 0), new Person(relay.url, sent, 1)]
  const open = await halfRequest(relay.url, await tokenOf(sent), ANSWER, { length: 10_000, send: 100 })
  await wait(50)
  assert.deepEqual(await anna.answer({ q1: "a" }), busy)
  open.socket.destroy()
  assert.equal(await untilFree(() => anna.answer({ q1: "a" })), 200)
  assert.equal((await tom.answer({ q1: "b" })).status, 409)
})

test("the open bodies of one firm have a share of the memory, and all firms together have a limit", async (t) => {
  const relay = await testRelay(t, { memoryPerCredential: 20_000, memoryBytes: 42_000 })
  const firms = [relay.firm(), relay.firm(), relay.firm()] as [Firm, Firm, Firm]
  const hold = async (firm: Firm) =>
    halfRequest(relay.url, await tokenOf(await firm.send({ names: ["one"] })), ANSWER, { length: 19_000, send: 100 })
  const [mine, next] = [await firms[0].seal(), await firms[1].seal()]
  const held = [await hold(firms[0])]
  await wait(50)
  const post = (firm: Firm, form: SentForm) => firm.call("PUT", `/forms/${form.formId}`, form.post)
  assert.deepEqual(await post(firms[0], mine), busy, "the share of the firm")
  assert.equal((await post(firms[1], next)).status, 201, "another firm goes on")
  held.push(await hold(firms[1]))
  await wait(50)
  const third = await firms[2].seal()
  assert.deepEqual(await post(firms[2], third), busy, "the limit of the process")
  for (const { socket } of held) socket.destroy()
  assert.equal(await untilFree(() => post(firms[2], third)), 201)
  assert.equal(await untilFree(() => post(firms[0], mine)), 201)
})

test("answers of the relay that nobody reads also count", async (t) => {
  const relay = await testRelay(t, { memoryPerCredential: 12_000_000 })
  const firm = relay.firm()
  const { formId, post, links, ...rest } = await firm.seal({ names: ["one"] })
  await firm.call("PUT", `/forms/${formId}`, { ...post, form: toBase64url(new Uint8Array(4_000_000)) })
  const token = await tokenOf({ formId, post, links, ...rest })
  const open = await Promise.all(Array.from({ length: 6 }, () => halfRequest(relay.url, token, "GET /v1/link", { length: 0 })))
  const heads = await Promise.all(
    open.map(({ socket }) => new Promise<string>((done) => socket.once("data", (part) => (socket.pause(), done(String(part)))))),
  )
  const statuses = heads.map((head) => head.slice(9, 12)).sort()
  assert.deepEqual(statuses, ["200", "200", "503", "503", "503", "503"])
  assert.match(heads.find((head) => head.startsWith("HTTP/1.1 503"))!, /retry-after: 5/)
  for (const { socket } of open) socket.destroy()
  const read = () => fetch(`${relay.url}/v1/link`, { headers: { authorization: `Bearer ${token}` } })
  assert.equal(await untilFree(read), 200)
})

test("one body that is larger than the share still goes through alone", async (t) => {
  const relay = await testRelay(t, { memoryPerCredential: 100, memoryBytes: 100 })
  const firm = relay.firm()
  await firm.send()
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
