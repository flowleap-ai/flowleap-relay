import assert from "node:assert/strict"
import { cpSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { setTimeout as wait } from "node:timers/promises"
import { digest, fromBase64url, newId, openAnswer, openFile, openForm, openNotice, toBase64url } from "../src/crypto/index.ts"
import { note } from "./support/content.ts"
import { changed, collect, inParts } from "./support/bytes.ts"
import { confirm, DAY, dataFolder, Firm, halfRequest, Person, type SentForm, testRelay } from "./support/relay.ts"

test("a form goes out, an answer with files comes back, and the firm confirms it", async (t) => {
  const relay = await testRelay(t)
  const firm = relay.firm()
  const sent = await firm.send({ content: note("Which claims?") })
  const { formId, keys } = sent
  const anna = new Person(relay.url, sent, 0)
  const tom = new Person(relay.url, sent, 1)

  const { body: open } = await anna.call("GET", "")
  assert.equal(open.state, "open")
  assert.equal(open.endsAt, sent.post.endsAt)
  const form = await openForm({ formId, secret: anna.link.secret, key: fromBase64url(open.key), form: (await anna.form()).bytes })
  assert.deepEqual(form, { firmPublicKey: keys.publicKey, endsAt: sent.post.endsAt, content: note("Which claims?") })

  const upload = await anna.upload("the signed power")
  assert.equal(upload.reply.status, 201)
  assert.deepEqual(await anna.answer({ q1: "narrower" }, [upload.entry]), {
    status: 200,
    body: { state: "answered", answeredAt: "2026-12-01T10:00:00.000Z", by: "you" },
  })

  assert.deepEqual(await firm.events(), [
    { type: "opened", formId, linkId: anna.link.id },
    { type: "answered", formId, linkId: anna.link.id },
  ])
  const { body: fetched } = await firm.call("GET", `/forms/${formId}/answer`)
  assert.equal(fetched.linkId, anna.link.id)
  assert.equal(fetched.answeredAt, "2026-12-01T10:00:00.000Z")
  const answer = await openAnswer({ formId, secret: anna.link.secret, keys, sealed: (await firm.answerBytes(formId)).bytes })
  assert.deepEqual(answer.values, { q1: "narrower" })
  assert.deepEqual(fetched.files, [{ id: upload.entry.id, size: upload.sealed.size }])
  const file = await firm.file(formId, upload.entry.id)
  const opened = await collect(openFile({ formId, linkId: anna.link.id, entry: answer.files[0]!, bytes: inParts(file.bytes, 1000) }))
  assert.equal(new TextDecoder().decode(opened), "the signed power")

  assert.deepEqual(await confirm(firm, sent), { status: 200, body: { state: "confirmed" } })

  // The other link still says who answered, after the answer itself is gone.
  const { body: other } = await tom.call("GET", "")
  assert.deepEqual({ state: other.state, by: other.by, linkId: other.linkId }, { state: "answered", by: "other", linkId: anna.link.id })
  const notice = await openNotice({
    formId,
    secret: tom.link.secret,
    key: fromBase64url(other.key),
    answeredLinkId: other.linkId,
    notice: fromBase64url(other.notice),
  })
  assert.deepEqual(notice, { answeredBy: "Person One", writeTo: "Person Zero" })
  assert.equal((await anna.call("GET", "")).body.by, "you")
})

test("a lost response loses nothing: each call can be repeated", async (t) => {
  const relay = await testRelay(t)
  const firm = relay.firm()
  const sent = await firm.send()
  const path = `/forms/${sent.formId}`
  const anna = new Person(relay.url, sent, 0)
  assert.deepEqual(await firm.call("PUT", path, sent.post), { status: 200, body: { state: "open" } })

  await anna.call("GET", "")
  await anna.call("GET", "")
  const upload = await anna.upload("the signed power")
  assert.equal((await anna.call("PUT", `/files/${upload.entry.id}`, upload.sealed)).status, 200)
  const body = await anna.seal({ q1: "a" }, [upload.entry])
  const first = await anna.call("POST", "/answer", body)
  assert.deepEqual(await anna.call("POST", "/answer", body), first)
  assert.equal((await firm.events()).length, 2, "one event for the open and one for the answer")

  const fetched = await firm.call("GET", `${path}/answer`)
  const { bytes } = await firm.answerBytes(sent.formId)
  for (let round = 0; round < 3; round++) {
    assert.deepEqual(await firm.call("GET", `${path}/answer`), fetched)
    assert.deepEqual(await firm.answerBytes(sent.formId), { status: 200, bytes })
    assert.equal((await firm.file(sent.formId, upload.entry.id)).status, 200)
  }
  const confirmation = `${path}/confirm/${await digest(bytes)}`
  await firm.call("POST", confirmation)
  assert.deepEqual(await firm.call("POST", confirmation), { status: 200, body: { state: "confirmed" } })
  assert.deepEqual(
    await firm.call("PUT", path, sent.post),
    { status: 200, body: { state: "confirmed" } },
    "a late post does not open it again",
  )
  assert.deepEqual(await firm.call("GET", `${path}/answer`), { status: 410, body: { error: "gone" } })
  assert.deepEqual(await anna.call("POST", "/answer", body), first, "a late repeat of the answer still hears that it arrived")
})

test("only the answer that the firm names is confirmed", async (t) => {
  const relay = await testRelay(t)
  const firm = relay.firm()
  const sent = await firm.send()
  const confirm = (digest: string) => firm.call("POST", `/forms/${sent.formId}/confirm/${digest}`)
  const wrong = await digest(new Uint8Array(1))
  assert.deepEqual(await firm.call("GET", `/forms/${sent.formId}/answer`), { status: 409, body: { error: "not_answered" } })
  assert.deepEqual(await confirm(wrong), { status: 409, body: { error: "not_answered" } })
  await new Person(relay.url, sent, 0).answer({ q1: "a" })
  assert.deepEqual(await confirm(wrong), { status: 409, body: { error: "conflict" } })
  assert.deepEqual(await confirm("x"), { status: 404, body: { error: "not_found" } })
  assert.equal((await firm.call("GET", `/forms/${sent.formId}/answer`)).status, 200)
})

test("the first answer wins, in each of 25 races", async (t) => {
  const relay = await testRelay(t, { requestsPerAddress: 10_000 })
  const firm = relay.firm()
  const winners = new Set<number>()
  for (let round = 0; round < 25; round++) {
    const sent = await firm.send()
    const people = [new Person(relay.url, sent, 0), new Person(relay.url, sent, 1)]
    if (round % 2) people.reverse()
    const uploads = await Promise.all(people.map((person) => person.upload(`file ${person.link.id}`)))
    const bodies = await Promise.all(people.map((person, at) => person.seal({ from: person.link.id }, [uploads[at]!.entry])))
    const replies = await Promise.all(people.map((person, at) => person.call("POST", "/answer", bodies[at])))
    assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 409])
    const winner = replies.findIndex((reply) => reply.status === 200)
    winners.add(sent.links.indexOf(people[winner]!.link))
    assert.deepEqual(replies[1 - winner]!.body, { error: "answered" })
    const { body } = await firm.call("GET", `/forms/${sent.formId}/answer`)
    assert.equal(body.linkId, people[winner]!.link.id)
    assert.deepEqual(
      body.files.map((file: { id: string }) => file.id),
      [uploads[winner]!.entry.id],
    )
    assert.equal((await firm.file(sent.formId, uploads[1 - winner]!.entry.id)).status, 404)
  }
  assert.equal(winners.size, 2, "both links won at least once")
  assert.equal((await firm.events()).length, 25)
})

test("one link sends one answer: a second, different answer is refused", async (t) => {
  const relay = await testRelay(t)
  const sent = await relay.firm().send()
  const anna = new Person(relay.url, sent, 0)
  const late = await anna.upload("late")
  await anna.answer({ q1: "a" })
  assert.deepEqual(await anna.answer({ q1: "b" }), { status: 409, body: { error: "answered" } })
  assert.equal((await anna.upload("later")).reply.status, 409)
  assert.equal((await anna.call("DELETE", `/files/${late.entry.id}`)).status, 409)
})

test("an answer names only whole files of its own link", async (t) => {
  const relay = await testRelay(t)
  const sent = await relay.firm().send()
  const [anna, tom] = [new Person(relay.url, sent, 0), new Person(relay.url, sent, 1)]
  const ofTom = await tom.upload("of Tom")
  const missing = { status: 409, body: { error: "file_missing" } }
  assert.deepEqual(await anna.answer({}, [ofTom.entry]), missing)
  assert.deepEqual(await anna.answer({}, [{ ...ofTom.entry, id: newId() }]), missing)
  const removed = await anna.upload("removed")
  assert.equal((await anna.call("DELETE", `/files/${removed.entry.id}`)).status, 204)
  assert.equal((await anna.call("DELETE", `/files/${removed.entry.id}`)).status, 204)
  assert.deepEqual(await anna.answer({}, [removed.entry]), missing)
  assert.equal((await anna.answer({ q1: "a" })).status, 200)
})

test("a file id is used for one content", async (t) => {
  const relay = await testRelay(t)
  const sent = await relay.firm().send()
  const anna = new Person(relay.url, sent, 0)
  const { entry, sealed } = await anna.upload("one")
  const other = new Blob([changed(new Uint8Array(await sealed.arrayBuffer()), 3)])
  assert.deepEqual(await anna.call("PUT", `/files/${entry.id}`, other), { status: 409, body: { error: "conflict" } })
})

test("a withdrawn link stops at once, and the other link goes on", async (t) => {
  const relay = await testRelay(t)
  const firm = relay.firm()
  const sent = await firm.send()
  const [anna, tom] = [new Person(relay.url, sent, 0), new Person(relay.url, sent, 1)]
  await anna.call("GET", "")
  const path = `/forms/${sent.formId}/links/${anna.link.id}`
  assert.deepEqual(await firm.call("DELETE", path), { status: 200, body: { state: "open" } })
  assert.deepEqual(await firm.call("DELETE", path), { status: 200, body: { state: "open" } })
  assert.deepEqual(await anna.call("GET", ""), { status: 200, body: { state: "closed", endsAt: sent.post.endsAt } })
  assert.deepEqual(await anna.answer({ q1: "a" }), { status: 410, body: { error: "closed" } })
  assert.equal((await anna.upload("x")).reply.status, 410)
  assert.equal((await anna.form()).status, 410)
  assert.equal((await tom.call("GET", "")).body.state, "open")
  assert.equal((await tom.form()).status, 200)
  await tom.answer({ q1: "b" })
  assert.equal((await tom.form()).status, 409, "the form is not needed after the answer")
  assert.equal((await anna.call("GET", "")).body.state, "closed", "a withdrawn link does not hear who answered")
  assert.equal((await firm.call("DELETE", `/forms/${sent.formId}/links/${toBase64url(new Uint8Array(32))}`)).status, 404)
})

test("the end of the last link withdraws the form", async (t) => {
  const relay = await testRelay(t)
  const firm = relay.firm()
  const sent = await firm.send()
  await firm.call("DELETE", `/forms/${sent.formId}/links/${sent.links[0]!.id}`)
  const last = await firm.call("DELETE", `/forms/${sent.formId}/links/${sent.links[1]!.id}`)
  assert.deepEqual(last, { status: 200, body: { state: "withdrawn" } })
})

test("a withdrawn form stops for each link, but an answer that arrived first is not thrown away", async (t) => {
  const relay = await testRelay(t)
  const firm = relay.firm()
  const sent = await firm.send()
  const path = `/forms/${sent.formId}`
  for (let round = 0; round < 2; round++) assert.deepEqual(await firm.call("DELETE", path), { status: 200, body: { state: "withdrawn" } })
  assert.deepEqual(await firm.call("PUT", path, sent.post), { status: 200, body: { state: "withdrawn" } })
  assert.equal((await new Person(relay.url, sent, 0).call("GET", "")).body.state, "closed")
  assert.equal((await firm.call("GET", `${path}/answer`)).status, 410)

  const answered = await firm.send()
  const anna = new Person(relay.url, answered, 0)
  await anna.answer({ q1: "a" })
  assert.deepEqual(await firm.call("DELETE", `/forms/${answered.formId}`), { status: 409, body: { error: "answered" } })
  await firm.call("DELETE", `/forms/${answered.formId}/links/${anna.link.id}`)
  const { body: seen } = await new Person(relay.url, answered, 1).call("GET", "")
  assert.equal(seen.notice, toBase64url(anna.link.notice), "the other link still shows who answered")
  const { body } = await firm.call("GET", `/forms/${answered.formId}/answer`)
  assert.equal(body.linkId, anna.link.id, "the withdrawal of the link that answered keeps the answer")
  await confirm(firm, answered)
  assert.deepEqual(await firm.call("DELETE", `/forms/${answered.formId}`), { status: 200, body: { state: "withdrawn" } })
  assert.equal((await new Person(relay.url, answered, 1).call("GET", "")).body.state, "closed")
})

test("an ended form takes no answer, and the firm still fetches one that came in time", async (t) => {
  const relay = await testRelay(t)
  const firm = relay.firm()
  const [quiet, answered] = [await firm.send({ days: 2 }), await firm.send({ days: 2 })]
  const anna = new Person(relay.url, quiet, 0)
  await new Person(relay.url, answered, 0).answer({ q1: "a" })
  relay.clock.now += 2 * DAY
  assert.equal((await anna.call("GET", "")).body.state, "closed")
  assert.deepEqual(await anna.answer({ q1: "a" }), { status: 410, body: { error: "closed" } })
  assert.equal((await anna.upload("x")).reply.status, 410)
  relay.clock.now += 6 * DAY
  relay.store.sweep()
  assert.equal((await firm.call("GET", `/forms/${answered.formId}/answer`)).status, 200)
  assert.equal((await new Person(relay.url, answered, 1).call("GET", "")).body.state, "answered")
})

test("a firm reaches only its own forms, and a foreign form looks like no form", async (t) => {
  const relay = await testRelay(t)
  const [firm, stranger] = [relay.firm(), relay.firm()]
  const sent = await firm.send()
  const anna = new Person(relay.url, sent, 0)
  const { entry } = await anna.upload("x")
  assert.equal((await firm.file(sent.formId, entry.id)).status, 409, "an upload is not there for the firm before the answer")
  await anna.answer({ q1: "a" }, [entry])
  const calls = (formId: string): [string, string, unknown?][] => [
    ["GET", `/forms/${formId}/answer`],
    ["GET", `/forms/${formId}/answer/bytes`],
    ["GET", `/forms/${formId}/files/${entry.id}`],
    ["POST", `/forms/${formId}/confirm/${sent.links[0]!.id}`],
    ["DELETE", `/forms/${formId}`],
    ["DELETE", `/forms/${formId}/links/${sent.links[0]!.id}`],
  ]
  for (const [at, of] of calls(sent.formId).entries()) {
    const none = await stranger.call(...calls(newId())[at]!)
    assert.deepEqual(none, { status: 404, body: { error: "not_found" } })
    assert.deepEqual(await stranger.call(...of), none, of.join(" "))
  }
  assert.deepEqual(await stranger.events(), [])
  assert.equal((await stranger.call("PUT", `/forms/${sent.formId}`, sent.post)).status, 409)
  assert.equal((await stranger.call("PUT", `/forms/${newId()}`, sent.post)).status, 409, "the link ids of another firm")
  assert.equal((await firm.call("GET", `/forms/${sent.formId}/answer`)).status, 200)
})

test("no credential, a wrong one, an ended one and a renewed one", async (t) => {
  const relay = await testRelay(t)
  const firm = relay.firm()
  const sent = await firm.send()
  const refused = { status: 401, body: { error: "unauthorized" } }
  const [, id, secret] = firm.credential.split(".")
  const wrong = toBase64url(changed(fromBase64url(secret!), 1))
  for (const credential of ["", "x", `relay1.${id}`, `relay1.${id}.${wrong}`, `relay1.${newId()}.${secret}`, `relay2.${id}.${secret}`])
    assert.deepEqual(await new Firm(relay.url, credential, firm.now).call("GET", "/events"), refused, credential)
  assert.equal((await fetch(`${relay.url}/v1/events`)).status, 401)
  assert.equal((await fetch(`${relay.url}/v1/events`, { headers: { authorization: `Basic ${firm.credential}` } })).status, 401)

  const renewed = new Firm(relay.url, relay.store.renewCredential(id!), firm.now)
  assert.deepEqual(await firm.call("GET", "/events"), refused, "the old secret")
  assert.deepEqual(await renewed.call("PUT", `/forms/${sent.formId}`, sent.post), { status: 200, body: { state: "open" } })

  await new Person(relay.url, sent, 0).answer({ q1: "a" })
  assert.throws(() => relay.store.endCredential(id!), /1 answer/)
  assert.equal((await renewed.call("GET", "/events")).status, 200)
  relay.store.endCredential(id!, { deleteAnswers: true })
  assert.deepEqual(await renewed.call("GET", "/events"), refused)
  assert.equal((await new Person(relay.url, sent, 0).call("GET", "")).status, 404)
  assert.throws(() => relay.store.renewCredential(id!), /no active credential/)
  assert.throws(() => relay.store.endCredential(newId()), /no active credential/)
  assert.equal(relay.store.credentials()[0]!.forms, 0)
})

test("a wrong link looks like no link", async (t) => {
  const relay = await testRelay(t)
  const none = { error: "not_found" }
  for (const token of ["x", "", toBase64url(new Uint8Array(32)), `a+${"b".repeat(41)}`]) {
    const reply = await fetch(`${relay.url}/v1/link`, { headers: { authorization: `Bearer ${token}` } })
    assert.deepEqual([reply.status, await reply.json()], [404, none], token)
  }
})

test("the firm reads events in pages, each event once, also after other firms had events", async (t) => {
  const relay = await testRelay(t, { eventsPerPage: 2 })
  const [firm, other] = [relay.firm(), relay.firm()]
  for (const sender of [firm, other, firm, firm]) await new Person(relay.url, await sender.send(), 0).call("GET", "")
  const first = (await firm.call("GET", "/events")).body
  assert.equal(first.events.length, 2)
  assert.deepEqual(Object.keys(first.events[0]), ["seq", "type", "formId", "linkId", "at"])
  assert.equal(first.next, 2, "the numbers of a firm do not show the events of another firm")
  assert.equal(first.more, true)
  const second = (await firm.call("GET", `/events?after=${first.next}`)).body
  assert.deepEqual([second.events.length, second.next, second.more], [1, 3, false])
  assert.deepEqual((await firm.call("GET", "/events?after=3")).body, { events: [], next: 3, more: false })
  assert.equal((await firm.call("GET", "/events?after=-1")).status, 400)
})

test("a place in the events that the relay never gave is refused, and the firm starts again", async (t) => {
  const relay = await testRelay(t)
  const firm = relay.firm()
  await new Person(relay.url, await firm.send(), 0).call("GET", "")
  assert.equal((await firm.call("GET", "/events?after=1")).status, 200)
  assert.deepEqual(await firm.call("GET", "/events?after=2"), { status: 409, body: { error: "unknown_place" } })
  assert.equal((await firm.events(0)).length, 1)
})

test("an old copy of the volume hides no answer and no loss from the firm", async (t) => {
  const relay = await testRelay(t)
  const firm = relay.firm()
  const [answered, lost, other] = [await firm.send(), await firm.send(), await firm.send()]
  const data = dataFolder(t)
  cpSync(relay.data, data, { recursive: true })
  for (const place of [0, 1]) await new Person(relay.url, other, place).call("GET", "")
  const { next } = (await firm.call("GET", "/events")).body
  assert.equal(next, 2)

  const old = await testRelay(t, {}, { data })
  const again = new Firm(old.url, firm.credential, () => old.clock.now)
  for (const sent of [answered, lost]) await new Person(old.url, sent, 0).answer({ q1: "a" })
  const { body } = await again.call("GET", `/events?after=${next}`)
  assert.deepEqual(body.events, [], "the copy gives the new events numbers that the firm already saw")
  const waiting = (sent: SentForm, type: string) => ({ type, formId: sent.formId, linkId: sent.links[0]!.id })
  assert.deepEqual(await again.waiting(), [waiting(answered, "answered"), waiting(lost, "answered")])
  await confirm(again, answered)
  assert.deepEqual(await again.waiting(), [waiting(lost, "answered")])
  old.clock.now += 37 * DAY
  old.store.sweep()
  assert.deepEqual(await again.waiting(), [waiting(lost, "expired")])
})

test("a firm that repeats its last calls heals an old copy of the volume", async (t) => {
  const relay = await testRelay(t)
  const firm = relay.firm()
  const [withdrawn, part, confirmed] = [await firm.send(), await firm.send(), await firm.send()]
  const data = dataFolder(t)
  cpSync(relay.data, data, { recursive: true })
  const later = await firm.send()
  await new Person(relay.url, confirmed, 0).answer({ q1: "a" })
  const { bytes } = await firm.answerBytes(confirmed.formId)
  const calls: [string, string, unknown?][] = [
    ["DELETE", `/forms/${withdrawn.formId}`],
    ["DELETE", `/forms/${part.formId}/links/${part.links[0]!.id}`],
    ["POST", `/forms/${confirmed.formId}/confirm/${await digest(bytes)}`],
    ["PUT", `/forms/${later.formId}`, later.post],
  ]
  for (const call of [...calls, ...calls]) assert.equal((await firm.call(...call)).status, 200)

  const old = await testRelay(t, {}, { data })
  const again = new Firm(old.url, firm.credential, () => old.clock.now)
  const state = async (sent: SentForm) => (await new Person(old.url, sent, 0).call("GET", "")).body.state
  for (const sent of [withdrawn, part, confirmed]) assert.equal(await state(sent), "open", "the copy opens it again")
  const replies = []
  for (const call of calls) replies.push((await again.call(...call)).status)
  assert.deepEqual(replies, [200, 200, 409, 201])
  await again.call("DELETE", `/forms/${confirmed.formId}`)
  for (const sent of [withdrawn, part, confirmed]) assert.equal(await state(sent), "closed")
  assert.equal(await state(later), "open")
})

test("no firm sees what waits for another firm: not an answer, and not a lost one", async (t) => {
  const relay = await testRelay(t)
  const [firm, other] = [relay.firm(), relay.firm()]
  const lost = await firm.send()
  const kept = await firm.send({ days: 60 })
  await new Person(relay.url, lost, 0).answer({ q1: "a" })
  relay.clock.now += 37 * DAY
  relay.store.sweep()
  await new Person(relay.url, kept, 0).answer({ q1: "a" })
  assert.deepEqual(
    (await firm.waiting()).map((event) => event.type),
    ["expired", "answered"],
  )
  assert.deepEqual(await other.waiting(), [])
  assert.deepEqual(await other.events(), [])
})

test("a firm that reads all pages sees each waiting answer, also when some are confirmed or arrive between two pages", async (t) => {
  const relay = await testRelay(t, { eventsPerPage: 3 })
  const firm = relay.firm()
  const forms = await Promise.all(Array.from({ length: 12 }, () => firm.send({ names: ["one"] })))
  const answer = (sent: SentForm) => new Person(relay.url, sent, 0).answer({ q1: "a" })
  for (const sent of forms.slice(0, 9)) await answer(sent)
  const seen: string[] = []
  let after = 0
  for (let page = 0, more = true; more; page++) {
    const { body } = await firm.call("GET", `/waiting?after=${after}`)
    assert.ok(body.events.length <= 3)
    seen.push(...body.events.map((event: { formId: string }) => event.formId))
    ;({ next: after, more } = body)
    // Confirm one that was read and one that was not, and answer one more.
    if (page > 2) continue
    await confirm(firm, forms[page * 3]!)
    if (page === 0) await confirm(firm, forms[8]!)
    await answer(forms[9 + page]!)
  }
  const all = forms.map((sent) => sent.formId)
  assert.deepEqual(seen, [...all.slice(0, 8), ...all.slice(9)])
  relay.store.limits.eventsPerPage = 100
  assert.equal((await firm.waiting()).length, 8, "from 0 again: what is not confirmed")
})

test("a credential opens nothing when one byte of its digest is different", async (t) => {
  const relay = await testRelay(t)
  const firm = relay.firm()
  const db = new DatabaseSync(join(relay.data, "relay.db"))
  const { secret_hash: right } = db.prepare("SELECT secret_hash FROM credentials").get() as { secret_hash: Uint8Array<ArrayBuffer> }
  for (let at = 0; at < 32; at++) {
    db.prepare("UPDATE credentials SET secret_hash = ?").run(changed(right, at))
    // Over the limit of guesses, so the test asks the store.
    assert.equal(relay.store.credentialOf(firm.credential), null, `byte ${at}`)
  }
  db.prepare("UPDATE credentials SET secret_hash = ?").run(right)
  db.close()
  assert.equal((await firm.call("GET", "/events")).status, 200)
})

test("a credential that ends or is renewed while a post arrives writes nothing", async (t) => {
  const relay = await testRelay(t)
  for (const change of ["end", "renew"]) {
    const firm = relay.firm()
    const id = firm.credential.split(".")[1]!
    const { formId, post } = await firm.seal()
    const text = JSON.stringify(post)
    const { socket, reply } = await halfRequest(relay.url, firm.credential, `PUT /v1/forms/${formId}`, { length: text.length })
    await wait(50)
    if (change === "end") relay.store.endCredential(id)
    else relay.store.renewCredential(id)
    socket.write(text)
    assert.match(await reply, /^HTTP\/1.1 401/, change)
    assert.equal(relay.store.credentials().find((row) => row.id === id)!.forms, 0)
  }
})

test("a credential that ended in the moment before a change writes nothing", async (t) => {
  const relay = await testRelay(t)
  const firm = relay.firm()
  const sent = await firm.send()
  await new Person(relay.url, sent, 0).answer({ q1: "a" })
  const credential = relay.store.credentialOf(firm.credential)!
  relay.store.renewCredential(credential.id)
  const [link] = sent.links
  for (const work of [
    () => relay.store.confirm(credential, sent.formId, link!.id),
    () => relay.store.withdraw(credential, sent.formId),
    () => relay.store.withdrawLink(credential, sent.formId, link!.id),
  ])
    assert.throws(work, /unauthorized/)
})

test("a person cannot delete the upload of another link", async (t) => {
  const relay = await testRelay(t)
  const sent = await relay.firm().send()
  const [anna, tom] = [new Person(relay.url, sent, 0), new Person(relay.url, sent, 1)]
  const { entry } = await anna.upload("of Anna")
  assert.equal((await tom.call("DELETE", `/files/${entry.id}`)).status, 204)
  assert.equal((await anna.answer({}, [entry])).status, 200)
})

test("a repeated answer hears that it is stored, also after the firm withdrew its link", async (t) => {
  const relay = await testRelay(t)
  const firm = relay.firm()
  const sent = await firm.send()
  const anna = new Person(relay.url, sent, 0)
  const body = await anna.seal({ q1: "a" })
  const first = await anna.call("POST", "/answer", body)
  await firm.call("DELETE", `/forms/${sent.formId}/links/${anna.link.id}`)
  assert.deepEqual(await anna.call("POST", "/answer", body), first)
  assert.equal((await anna.answer({ q1: "b" })).status, 410)
  assert.equal((await anna.call("GET", "")).body.state, "closed")
})

test("a post that is not a form is refused", async (t) => {
  const relay = await testRelay(t)
  const firm = relay.firm()
  const { formId, post } = await firm.seal()
  const link = post.links[0] as object
  const bad: [string, unknown][] = [
    ["no JSON object", []],
    ["null", null],
    ["no form", { ...post, form: undefined }],
    ["a form that is not base64url", { ...post, form: "a b" }],
    ["base64url of an impossible length", { ...post, form: "aaaaa" }],
    ["an empty form", { ...post, form: "" }],
    ["no links", { ...post, links: [] }],
    ["links that are no list", { ...post, links: "x" }],
    ["a link that is no object", { ...post, links: ["x"] }],
    ["a short link id", { ...post, links: [{ ...link, id: "abc" }] }],
    ["the same link twice", { ...post, links: [link, link] }],
    ["a long key", { ...post, links: [{ ...link, key: "a".repeat(2000) }] }],
    ["no end", { ...post, endsAt: undefined }],
    ["an end that is no date", { ...post, endsAt: "soon" }],
    ["an end that is no text", { ...post, endsAt: 1 }],
    ["an end in the past", { ...post, endsAt: new Date(relay.clock.now).toISOString() }],
    ["an end too far ahead", { ...post, endsAt: new Date(relay.clock.now + 187 * DAY).toISOString() }],
    ["another field", { ...post, firm: "a name" }],
    ["another field of a link", { ...post, links: [{ ...link, name: "a name" }] }],
  ]
  for (const [what, body] of bad)
    assert.deepEqual(await firm.call("PUT", `/forms/${formId}`, body), { status: 400, body: { error: "invalid" } }, what)
  const headers = { authorization: `Bearer ${firm.credential}` }
  const noJson = await fetch(`${relay.url}/v1/forms/${formId}`, { method: "PUT", headers, body: "{" })
  assert.equal(noJson.status, 400)
  assert.equal((await firm.call("PUT", "/forms/short", post)).status, 404)
  assert.equal((await firm.call("PUT", `/forms/${formId}`, post)).status, 201)
  const changedPost = { ...post, endsAt: new Date(relay.clock.now + DAY).toISOString() }
  assert.deepEqual(await firm.call("PUT", `/forms/${formId}`, changedPost), { status: 409, body: { error: "conflict" } })
})

test("an answer that is not an answer is refused", async (t) => {
  const relay = await testRelay(t)
  const sent = await relay.firm().send()
  const anna = new Person(relay.url, sent, 0)
  const good = await anna.seal({})
  for (const body of [null, {}, { ...good, files: "x" }, { ...good, files: ["x"] }, { ...good, answer: "" }, { ...good, name: "a name" }])
    assert.deepEqual(await anna.call("POST", "/answer", body), { status: 400, body: { error: "invalid" } })
})

test("the health route, an unknown route and the headers", async (t) => {
  const relay = await testRelay(t)
  const health = await fetch(`${relay.url}/healthz`)
  assert.deepEqual([health.status, await health.json()], [200, { ok: true }])
  assert.equal(health.headers.get("cache-control"), "no-store")
  assert.equal(health.headers.get("x-content-type-options"), "nosniff")
  assert.equal(health.headers.get("referrer-policy"), "no-referrer")
  assert.equal(health.headers.get("content-security-policy"), "default-src 'none'; frame-ancestors 'none'")
  assert.equal((await fetch(`${relay.url}/v1/none`)).status, 404)
  assert.equal((await fetch(`${relay.url}/healthz`, { method: "POST" })).status, 404)
})
