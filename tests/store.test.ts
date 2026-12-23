// What stays in the store: the relay cannot read what it holds, and a deleted value is gone from the disk.
import assert from "node:assert/strict"
import { readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { fromBase64url, linkToken } from "../src/crypto/index.ts"
import { DEFAULT_LIMITS } from "../src/limits.ts"
import { startRelay } from "../src/server.ts"
import { Store } from "../src/store.ts"
import { note } from "./support/content.ts"
import { confirm, DAY, holds, Person, type TestRelay, testRelay, wholeStore } from "./support/relay.ts"

const WORDS = {
  question: "MARKED-QUESTION-keep-claims-one-to-five",
  firm: "MARKED-FIRM-letterhead-of-the-firm",
  person: "MARKED-PERSON-of-the-link",
  answer: "MARKED-ANSWER-the-narrower-set",
  file: "MARKED-FILE-content-of-the-signed-power",
  fileName: "MARKED-FILENAME-power-of-attorney.pdf",
}

/** The words as text, UTF-16, base64, base64url and hex: a store can hold a value in more than one form. */
function found(store: Buffer, words: string | Uint8Array): boolean {
  const bytes = Buffer.from(words as string)
  // Base64 of a value inside a longer value has three possible forms, so the search drops the letters at the edges.
  const base64 = [0, 1, 2].map((shift) =>
    Buffer.concat([Buffer.alloc(shift), bytes])
      .toString("base64")
      .slice(4, -4),
  )
  const forms = [bytes, bytes.toString("hex"), ...base64, ...base64.map((text) => text.replaceAll("+", "-").replaceAll("/", "_"))]
  return forms.some((form) => store.includes(form)) || store.includes(Buffer.from(bytes.toString(), "utf16le"))
}

async function markedJourney(relay: TestRelay) {
  const firm = relay.firm()
  const sent = await firm.send({ content: note(WORDS.question, { from: WORDS.firm }), names: [WORDS.person, "Second"] })
  const anna = new Person(relay.url, sent, 0)
  await anna.call("GET", "")
  const upload = await anna.upload(WORDS.file, WORDS.fileName)
  const answer = await anna.seal({ q1: WORDS.answer }, [upload.entry])
  assert.equal((await anna.call("POST", "/answer", answer)).status, 200)
  return { firm, sent, anna, upload, answer }
}

test("the relay cannot read: no marked word is in the database, its side files, the uploads or the log", async (t) => {
  const relay = await testRelay(t)
  const { firm, sent, anna, upload, answer } = await markedJourney(relay)
  await firm.call("GET", "/events")
  await firm.call("PUT", `/forms/${sent.formId}`, { nonsense: WORDS.question })
  const store = Buffer.concat([wholeStore(relay.data), Buffer.from(relay.logs.join("\n"))])
  assert.ok(holds(store, sent.form), "the search reads the place where the sealed form is")
  assert.ok(holds(store, fromBase64url(answer.answer)), "and the sealed answer")
  assert.ok(holds(store, new Uint8Array(await upload.sealed.arrayBuffer())), "and the sealed file")
  for (const [what, words] of Object.entries(WORDS)) assert.ok(!found(store, words), what)

  // What would open a sealed value, or speak for a firm or a person.
  const secret = firm.credential.split(".")[2]!
  const keys = {
    secret: anna.link.secret,
    token: await linkToken(sent.formId, anna.link.secret),
    credential: secret,
    private: sent.keys.privateKey,
  }
  for (const [what, key] of Object.entries(keys)) {
    assert.ok(!found(store, key), `${what} as text`)
    assert.ok(!found(store, fromBase64url(key)), `${what} as bytes`)
  }
  assert.ok(!found(store, fromBase64url(sent.keys.publicKey)), "the public key of the firm would name the firm across its forms")

  // Calibration: the same search finds one field in plain text, in the database and in the folder of the uploads.
  const db = new DatabaseSync(join(relay.data, "relay.db"))
  db.prepare("UPDATE links SET notice = ? WHERE id = ?").run(Buffer.from(WORDS.person), anna.link.id)
  db.close()
  assert.ok(found(wholeStore(relay.data), WORDS.person))
  writeFileSync(join(relay.data, "files", "planted"), Buffer.from(WORDS.file).toString("base64url"))
  assert.ok(found(wholeStore(relay.data), WORDS.file))
})

const files = (relay: TestRelay) => readdirSync(join(relay.data, "files"))
/** The files of one form that are no form and no answer. */
const uploads = (relay: TestRelay) => {
  const db = new DatabaseSync(join(relay.data, "relay.db"))
  const rows = db.prepare("SELECT stored_as FROM files WHERE id NOT IN ('form', 'answer')").all()
  db.close()
  for (const row of rows) assert.ok(files(relay).includes(String(row.stored_as)))
  return rows.length
}

test("after the confirmation the form, the answer, the files and the notices that nobody needs are gone from the disk", async (t) => {
  const relay = await testRelay(t)
  const { firm, sent, upload, answer } = await markedJourney(relay)
  const values = {
    form: sent.form,
    answer: fromBase64url(answer.answer),
    file: new Uint8Array(await upload.sealed.arrayBuffer()),
    "key of the link that answered": sent.links[0]!.key,
    "notice of the other link": sent.links[1]!.notice,
  }
  const before = wholeStore(relay.data)
  for (const [what, value] of Object.entries(values)) assert.ok(holds(before, value), `${what} is there before`)
  await confirm(firm, sent)
  const after = wholeStore(relay.data)
  for (const [what, value] of Object.entries(values)) assert.ok(!holds(after, value), what)
  assert.deepEqual(files(relay), [])
})

test("after a withdrawal the bytes of the link or of the form are gone from the disk", async (t) => {
  const relay = await testRelay(t)
  const firm = relay.firm()
  const sent = await firm.send()
  const [first, second] = sent.links as [(typeof sent.links)[0], (typeof sent.links)[0]]
  await new Person(relay.url, sent, 0).upload("of the first link")
  assert.equal(files(relay).length, 2)
  await firm.call("DELETE", `/forms/${sent.formId}/links/${first.id}`)
  const afterLink = wholeStore(relay.data)
  assert.ok(!holds(afterLink, first.key), "the key of the withdrawn link")
  assert.ok(!holds(afterLink, first.notice), "it can never answer, so nobody needs its notice")
  assert.ok(holds(afterLink, second.key) && holds(afterLink, sent.form), "the other link still works")
  assert.equal(files(relay).length, 1, "the form")
  await new Person(relay.url, sent, 1).upload("of the second link")
  await firm.call("DELETE", `/forms/${sent.formId}`)
  const afterForm = wholeStore(relay.data)
  for (const value of [sent.form, second.key, first.notice, second.notice]) assert.ok(!holds(afterForm, value))
  assert.deepEqual(files(relay), [])
})

test("7 days after the end each trace of a form is gone, also an answer that nobody fetched", async (t) => {
  const relay = await testRelay(t)
  const { firm, sent, answer } = await markedJourney(relay)
  const kept = await firm.send({ days: 60 })
  relay.clock.now += 37 * DAY - 1
  relay.store.sweep()
  assert.ok(holds(wholeStore(relay.data), fromBase64url(answer.answer)), "one millisecond before")
  relay.clock.now += 1
  relay.store.sweep()
  const after = wholeStore(relay.data)
  for (const value of [sent.form, fromBase64url(answer.answer), sent.links[1]!.key, sent.links[0]!.notice]) assert.ok(!holds(after, value))
  assert.ok(!after.includes(sent.links[1]!.id), "an id")
  assert.equal(files(relay).length, 1, "the form that did not end")
  assert.deepEqual(await firm.events(), [{ type: "expired", formId: sent.formId, linkId: sent.links[0]!.id }], "the firm hears of the loss")
  assert.equal((await new Person(relay.url, sent, 0).call("GET", "")).status, 404)
  assert.equal((await firm.call("GET", `/forms/${sent.formId}/answer`)).status, 404)
  await new Person(relay.url, kept, 0).call("GET", "")
  assert.equal((await firm.call("GET", "/events?after=3")).body.next, 4, "the numbers of the events never start again")
})

test("only a lost answer gives the event expired, for 90 days, and the log counts it apart", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] })
  const relay = await testRelay(t)
  const firm = relay.firm()
  const [quiet, confirmed, lost] = [await firm.send(), await firm.send(), await firm.send()]
  for (const sent of [confirmed, lost]) await new Person(relay.url, sent, 0).answer({ q1: "a" })
  await confirm(firm, confirmed)
  relay.clock.now += 37 * DAY
  t.mock.timers.tick(60_000)
  assert.ok(!holds(wholeStore(relay.data), quiet.form), "the relay deletes by itself while it runs")
  const events = (await firm.call("GET", "/events?after=2")).body.events
  const at = new Date(relay.clock.now).toISOString()
  assert.deepEqual(events, [{ seq: 3, type: "expired", formId: lost.formId, linkId: lost.links[0]!.id, at }])
  const lines = relay.logs.map((line) => JSON.parse(line))
  assert.deepEqual(
    lines.filter((line) => line.event === "answers_lost").map((line) => line.count),
    [1],
  )
  assert.equal(lines.filter((line) => line.event === "swept").length, 1)
  relay.clock.now += 90 * DAY - 1
  relay.store.sweep()
  assert.equal((await firm.events()).length, 1)
  relay.clock.now += 1
  relay.store.sweep()
  assert.deepEqual(await firm.events(), [])
  assert.ok(!wholeStore(relay.data).includes(lost.formId))
})

test("a form id that is used again, by any firm, does not take the event expired with it", async (t) => {
  const relay = await testRelay(t)
  const [firm, other] = [relay.firm(), relay.firm()]
  const sent = await firm.send()
  await new Person(relay.url, sent, 0).answer({ q1: "a" })
  relay.clock.now += 37 * DAY
  relay.store.sweep()
  const lost = [{ type: "expired", formId: sent.formId, linkId: sent.links[0]!.id }]
  for (const next of [other, firm]) {
    const again = { ...sent, post: { ...sent.post, endsAt: new Date(relay.clock.now + DAY).toISOString() } }
    assert.equal((await next.call("PUT", `/forms/${sent.formId}`, again.post)).status, 201)
    await new Person(relay.url, again, 0).call("GET", "")
    relay.clock.now += 8 * DAY
    relay.store.sweep()
    assert.deepEqual(await firm.events(), lost)
    assert.deepEqual(await other.events(), [], "the events of the deleted form")
  }
  relay.clock.now += 74 * DAY - 1
  relay.store.sweep()
  assert.deepEqual(await firm.events(), lost, "90 days")
  relay.clock.now += 1
  relay.store.sweep()
  assert.deepEqual(await firm.events(), [])
})

test("the guard of the clock starts at one hour, and a clock that goes back is no jump ahead", async (t) => {
  const HOUR = 3_600_000
  const relay = await testRelay(t)
  const jump = (by: number) => {
    relay.clock.now += by
    relay.clock.jumped += by
    return relay.store.sweep().clockJumped
  }
  assert.equal(jump(HOUR), false)
  assert.equal(jump(HOUR + 1), true)
  assert.equal(jump(0), false)
  assert.equal(jump(-400 * DAY), false)
  assert.equal(jump(400 * DAY), true, "the way back is a jump ahead")
  relay.clock.now += 400 * DAY
  assert.equal(relay.store.sweep().clockJumped, false, "time that really passed")
})

test("a clock that jumps ahead deletes nothing in that sweep", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] })
  const relay = await testRelay(t)
  const sent = await relay.firm().send()
  await new Person(relay.url, sent, 0).upload("x")
  relay.clock.now += 400 * DAY
  relay.clock.jumped += 400 * DAY
  t.mock.timers.tick(60_000)
  assert.ok(holds(wholeStore(relay.data), sent.form))
  assert.match(relay.logs.at(-1)!, /"event":"clock_jumped"/)
  relay.clock.now -= 400 * DAY
  relay.clock.jumped -= 400 * DAY
  t.mock.timers.tick(60_000)
  assert.ok(holds(wholeStore(relay.data), sent.form), "the clock is right again before the next sweep")
  assert.equal((await new Person(relay.url, sent, 0).call("GET", "")).body.state, "open")
})

test("a start long after the last sweep waits for one more sweep before it deletes", async (t) => {
  const relay = await testRelay(t)
  const sent = await relay.firm().send()
  relay.store.sweep()
  relay.store.close()
  const now = relay.clock.now + 400 * DAY
  let passed = 0
  const again = new Store({ data: relay.data, limits: DEFAULT_LIMITS, now: () => now + passed, monotonic: () => passed })
  t.after(() => again.close())
  assert.equal(again.sweep().clockJumped, true)
  assert.ok(holds(wholeStore(relay.data), sent.form))
  passed = 60_000
  assert.equal(again.sweep().clockJumped, false)
  assert.ok(!holds(wholeStore(relay.data), sent.form))
})

test("a confirmation that the database could not store deletes no file", async (t) => {
  const relay = await testRelay(t)
  const firm = relay.firm()
  const sent = await firm.send()
  const anna = new Person(relay.url, sent, 0)
  const { entry } = await anna.upload("x")
  await anna.answer({}, [entry])
  // Another program that reads the database holds back the commit.
  const reader = new DatabaseSync(join(relay.data, "relay.db"))
  reader.exec("BEGIN")
  reader.prepare("SELECT * FROM forms").all()
  assert.equal((await confirm(firm, sent)).status, 500)
  reader.close()
  assert.equal((await firm.file(sent.formId, entry.id)).status, 200)
  assert.equal((await confirm(firm, sent)).status, 200)
})

test("a full disk has its own word in the log and its own answer", async (t) => {
  const relay = await testRelay(t)
  const full = [Object.assign(new Error("x"), { code: "ENOSPC" }), Object.assign(new Error("x"), { code: "ERR_SQLITE_ERROR", errcode: 13 })]
  for (const error of full) {
    relay.store.check = () => {
      throw error
    }
    const reply = await fetch(`${relay.url}/healthz`)
    assert.deepEqual([reply.status, await reply.json()], [503, { error: "relay_full" }])
    assert.match(relay.logs.at(-1)!, /"event":"fault","route":"GET \/healthz","reason":"disk_full"/)
  }
})

test("an upload that no answer took is deleted: with the answer, and after a day", async (t) => {
  const relay = await testRelay(t)
  const firm = relay.firm()
  const sent = await firm.send()
  const [anna, tom] = [new Person(relay.url, sent, 0), new Person(relay.url, sent, 1)]
  await tom.upload("forgotten")
  relay.clock.now += DAY - 1
  const used = await anna.upload("used")
  relay.store.sweep()
  assert.equal(uploads(relay), 2)
  relay.clock.now += 1
  relay.store.sweep()
  assert.equal(uploads(relay), 1, "the one of the day before")
  await anna.upload("not named")
  await tom.upload("of the other link")
  assert.equal(uploads(relay), 3)
  await anna.answer({}, [used.entry])
  assert.equal(uploads(relay), 1)
  relay.clock.now += 5 * DAY
  relay.store.sweep()
  assert.equal(uploads(relay), 1, "a file of an answer stays until the firm confirms")
  assert.equal((await firm.file(sent.formId, used.entry.id)).status, 200)
})

test("the end of a credential deletes its forms and keeps those of the other firms", async (t) => {
  const relay = await testRelay(t)
  const [firm, other] = [relay.firm(), relay.firm()]
  const [sent, kept] = [await firm.send(), await other.send()]
  await new Person(relay.url, sent, 0).upload("x")
  relay.store.endCredential(firm.credential.split(".")[1]!)
  const store = wholeStore(relay.data)
  assert.ok(!holds(store, sent.form) && holds(store, kept.form))
  assert.equal(files(relay).length, 1, "the form of the other firm")
})

test("the start deletes what a crash left, and says how many", async (t) => {
  const relay = await testRelay(t)
  writeFileSync(join(relay.data, "files", "left"), "half")
  const again = await startRelay({ store: relay.store, port: 0, host: "127.0.0.1", proxyHops: 0, log: (line) => relay.logs.push(line) })
  await again.close()
  assert.deepEqual(files(relay), [])
  assert.match(relay.logs.join("\n"), /"event":"swept","forms":0,"files":1/)
  relay.store.close()
  const broken = await startRelay({ store: relay.store, port: 0, host: "127.0.0.1", proxyHops: 0, log: (line) => relay.logs.push(line) })
  await broken.close()
  assert.match(relay.logs.join("\n"), /"event":"fault","route":"sweep","reason":"ERR_INVALID_STATE"/)
})

test("a firm that goes away in the middle of a file is no fault, and it can fetch the file again", async (t) => {
  const relay = await testRelay(t)
  const firm = relay.firm()
  const sent = await firm.send()
  const anna = new Person(relay.url, sent, 0)
  const { entry, sealed } = await anna.upload(new Uint8Array(20_000_000))
  await anna.answer({}, [entry])
  const gone = new AbortController()
  const url = `${relay.url}/v1/forms/${sent.formId}/files/${entry.id}`
  const reply = await fetch(url, { headers: { authorization: `Bearer ${firm.credential}` }, signal: gone.signal })
  await reply.body!.getReader().read()
  gone.abort()
  assert.equal((await firm.file(sent.formId, entry.id)).bytes.length, sealed.size)
  assert.ok(!relay.logs.join("\n").includes("fault"))
})

test("the log names no id, no address and no content, also of a fault in the relay", async (t) => {
  const relay = await testRelay(t)
  const { firm, sent, anna } = await markedJourney(relay)
  relay.store.close()
  assert.deepEqual(await firm.call("GET", `/forms/${sent.formId}/answer`), { status: 500, body: { error: "fault" } })
  assert.equal((await fetch(`${relay.url}/healthz`)).status, 500)
  relay.store.check = () => {
    throw new TypeError(sent.formId)
  }
  await fetch(`${relay.url}/healthz`)
  assert.match(relay.logs.at(-1)!, /"reason":"TypeError"/)
  const log = relay.logs.join("\n")
  assert.match(log, /"event":"fault","route":"GET \/v1\/forms\/:form\/answer"/)
  for (const word of [sent.formId, anna.link.id, firm.credential.split(".")[1]!, "127.0.0.1", relay.data])
    assert.ok(!log.includes(word), word)
})
