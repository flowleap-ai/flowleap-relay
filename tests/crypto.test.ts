import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { fromBase64url, toBase64url } from "../src/crypto/bytes.ts"
import { derive, label, openBox, pack, sealBox, unpack } from "../src/crypto/box.ts"
import { open, seal } from "../src/crypto/hpke.ts"
import {
  digest,
  linkAddress,
  linkToken,
  newFirmKeys,
  newId,
  openAnswer,
  openFile,
  openForm,
  openNotice,
  readLinkAddress,
  sealAnswer,
  sealedFileSize,
  sealFile,
  sealForm,
} from "../src/crypto/index.ts"
import { changed, collect, inParts } from "./support/bytes.ts"

const hex = (text: string) => new Uint8Array(Buffer.from(text, "hex"))
const text = (words: string) => new TextEncoder().encode(words)

async function sealedForm(recipients = ["Person One", "Person Two"]) {
  const keys = await newFirmKeys()
  const formId = newId()
  const sealed = await sealForm({
    formId,
    firmPublicKey: keys.publicKey,
    content: { note: "Which claims?", questions: [{ id: "q1", kind: "choice" }] },
    recipients: recipients.map((answeredBy) => ({ notice: { answeredBy, writeTo: "Person Zero" } })),
  })
  return { keys, formId, sealed, first: sealed.links[0]!, second: sealed.links[1]! }
}

test("the official HPKE vector opens, and a changed input does not", async () => {
  const v = JSON.parse(readFileSync(new URL("hpke-vector.json", import.meta.url), "utf8"))
  const pub = hex(v.pkRm)
  const jwk = {
    kty: "EC",
    crv: "P-256",
    x: toBase64url(pub.slice(1, 33)),
    y: toBase64url(pub.slice(33)),
    d: toBase64url(hex(v.skRm)),
  }
  const privateKey = await crypto.subtle.importKey("jwk", jwk, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"])
  const input = {
    recipient: { privateKey, publicKey: pub },
    enc: hex(v.enc),
    info: hex(v.info),
    psk: hex(v.psk),
    pskId: hex(v.psk_id),
    aad: hex(v.encryption.aad),
    ciphertext: hex(v.encryption.ct),
  }
  assert.equal(Buffer.from(await open(input)).toString("hex"), v.encryption.pt)
  for (const field of ["enc", "info", "psk", "pskId", "aad", "ciphertext"] as const)
    await assert.rejects(open({ ...input, [field]: changed(input[field], 5) }), `a changed ${field} opened`)
})

test("HPKE seals what the holder of the private key and the shared key opens", async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))
  const shared = { info: text("info"), psk: new Uint8Array(32).fill(7), pskId: text("id"), aad: text("aad") }
  const sealed = await seal({ ...shared, publicKey, plaintext: text("words") })
  const opened = await open({ ...shared, ...sealed, recipient: { privateKey: pair.privateKey, publicKey } })
  assert.deepEqual(opened, text("words"))
  await assert.rejects(seal({ ...shared, publicKey: changed(publicKey, 40), plaintext: text("words") }), "a point off the curve")
})

test("each link opens the form, and each link has its own secret, id and key", async () => {
  const { formId, sealed, keys, first, second } = await sealedForm()
  for (const link of [first, second]) {
    const opened = await openForm({ formId, secret: link.secret, key: link.key, form: sealed.form })
    assert.deepEqual(opened.content, { note: "Which claims?", questions: [{ id: "q1", kind: "choice" }] })
    assert.equal(opened.firmPublicKey, keys.publicKey)
    assert.equal(await digest(fromBase64url(await linkToken(formId, link.secret))), link.id)
  }
  assert.notEqual(first.secret, second.secret)
  assert.notEqual(first.id, second.id)
  await assert.rejects(openForm({ formId, secret: first.secret, key: second.key, form: sealed.form }), "the key of another link")
})

test("a changed or moved byte of a form does not open", async () => {
  const { formId, sealed, first } = await sealedForm()
  const other = await sealedForm()
  const input = { formId, secret: first.secret, key: first.key, form: sealed.form }
  for (const at of [0, 3, 20, sealed.form.length - 1])
    await assert.rejects(openForm({ ...input, form: changed(sealed.form, at) }), `form byte ${at}`)
  for (const at of [0, 3, 20, first.key.length - 1])
    await assert.rejects(openForm({ ...input, key: changed(first.key, at) }), `key byte ${at}`)
  await assert.rejects(openForm({ ...input, form: other.sealed.form }), "the form of another post")
  await assert.rejects(openForm({ ...input, formId: other.formId }), "another form id")
  await assert.rejects(openForm({ ...input, form: new Uint8Array(4) }), "too short")
})

test("a holder of one link cannot make another form for the holder of a second link", async () => {
  // A holder can read the content key, so a holder who controls the relay can seal another form with it.
  const { formId, sealed, first, second } = await sealedForm()
  const linkKey = await derive(fromBase64url(first.secret), "link key", formId)
  const contentKey = (await openBox(linkKey, label("link key", formId, first.id), first.key)).slice(0, 32)
  const forgery = pack({ firmPublicKey: "of the forger", content: "forged" }, 4096)
  const forged = await sealBox(await derive(contentKey, "form", formId), label("form", formId), forgery)
  await assert.rejects(openForm({ formId, secret: second.secret, key: second.key, form: forged }), /not the form/)
  await openForm({ formId, secret: second.secret, key: second.key, form: sealed.form })
})

test("the notice of the answered link opens for another link, and only as the notice of that link", async () => {
  const { formId, first, second } = await sealedForm()
  const input = { formId, secret: second.secret, key: second.key, answeredLinkId: first.id, notice: first.notice }
  assert.deepEqual(await openNotice(input), { answeredBy: "Person One", writeTo: "Person Zero" })
  await assert.rejects(openNotice({ ...input, notice: second.notice }), "the relay names another person")
  await assert.rejects(openNotice({ ...input, notice: changed(first.notice, 30) }))
})

test("the length of a name does not show, and close answers have one length", async () => {
  const { sealed, formId, keys, first } = await sealedForm(["A", "A name that is a good deal longer than the first one"])
  assert.equal(sealed.links[0]!.notice.length, sealed.links[1]!.notice.length)
  const length = async (row: string) =>
    (
      await sealAnswer({
        formId,
        secret: first.secret,
        firmPublicKey: keys.publicKey,
        answer: { values: { q: Array(38).fill(row) }, files: [] },
      })
    ).length
  assert.equal(await length("pay"), await length("let lapse"))
})

test("only the firm opens an answer, and only with the secret of its link and form", async () => {
  const { formId, keys, first, second } = await sealedForm()
  const answer = { values: { q1: "narrower" }, files: [] }
  const sealed = await sealAnswer({ formId, secret: first.secret, firmPublicKey: keys.publicKey, answer })
  const input = { formId, secret: first.secret, keys, sealed }
  assert.deepEqual(await openAnswer(input), answer)
  await assert.rejects(openAnswer({ ...input, secret: second.secret }), "the private key with no secret of the link")
  await assert.rejects(openAnswer({ ...input, keys: await newFirmKeys() }), "the secret of the link with no private key")
  await assert.rejects(openAnswer({ ...input, formId: newId() }), "another form")
  for (const at of [0, 10, 70, sealed.length - 1])
    await assert.rejects(openAnswer({ ...input, sealed: changed(sealed, at) }), `answer byte ${at}`)
  await assert.rejects(openAnswer({ ...input, sealed: new Uint8Array(20) }), "too short")
})

test("the relay with a broken P-256 key still cannot open an answer: it does not have the secret of the link", async () => {
  // A quantum computer could compute the private key of the firm. This attacker has it, and all that the relay ever sees of the link.
  const { formId, keys, first } = await sealedForm()
  const answer = { values: { q1: "narrower" }, files: [] }
  const sealed = await sealAnswer({ formId, secret: first.secret, firmPublicKey: keys.publicKey, answer })
  const curve = { name: "ECDH", namedCurve: "P-256" }
  const place = label("answer", formId, first.id)
  const attack = async (psk: Uint8Array<ArrayBuffer>) =>
    open({
      recipient: {
        publicKey: fromBase64url(keys.publicKey),
        privateKey: await crypto.subtle.importKey("pkcs8", fromBase64url(keys.privateKey), curve, false, ["deriveBits"]),
      },
      ...{ info: place, aad: place, pskId: label("link", first.id), psk },
      ...{ enc: sealed.slice(1, 66), ciphertext: sealed.slice(66) },
    })
  const token = fromBase64url(await linkToken(formId, first.secret))
  const known = [new Uint8Array(32), token, fromBase64url(first.id), await derive(token, "answer", formId)]
  for (const [at, psk] of known.entries()) await assert.rejects(attack(psk), `value ${at} that the relay knows`)
  // Calibration: the same attack with the one value that the relay does not have.
  assert.deepEqual(unpack(await attack(await derive(fromBase64url(first.secret), "answer", formId))), answer)
})

for (const size of [0, 1, 65_535, 65_536, 65_537, 200_000])
  test(`a file of ${size} bytes comes back the same`, async () => {
    const bytes = crypto.getRandomValues(new Uint8Array(65_536)).slice(0, Math.min(size, 65_536))
    const file = new File(
      Array.from({ length: Math.ceil(size / 65_536) }, () => bytes),
      "power.pdf",
      { type: "application/pdf" },
    )
    const original = new Uint8Array(await file.slice(0, size).arrayBuffer())
    const place = { formId: newId(), linkId: newId() }
    const source = new File([original], "power.pdf", { type: "application/pdf" })
    const { entry, bytes: sealedBytes } = await sealFile({ ...place, file: source })
    assert.deepEqual({ name: entry.name, type: entry.type, size: entry.size }, { name: "power.pdf", type: "application/pdf", size })
    const sealed = await collect(sealedBytes)
    assert.equal(sealed.length, sealedFileSize(size))
    assert.deepEqual(await collect(openFile({ ...place, entry, bytes: inParts(sealed, 7_001) })), original)
  })

test("a file that was cut, changed, reordered or moved does not open", async () => {
  const place = { formId: newId(), linkId: newId() }
  const file = new File([new Uint8Array(200_000).fill(9)], "a.bin")
  const { entry, bytes } = await sealFile({ ...place, file })
  const sealed = await collect(bytes)
  const opens = (value: Uint8Array<ArrayBuffer>, at = place, by = entry) =>
    collect(openFile({ ...at, entry: by, bytes: inParts(value, 9_999) }))
  const chunk = 65_536 + 16
  await opens(sealed)
  await assert.rejects(opens(sealed.slice(0, 1 + 2 * chunk)), "cut at the end of a chunk")
  await assert.rejects(opens(sealed.slice(0, -1)), "cut by one byte")
  await assert.rejects(opens(sealed.slice(0, 1)), "only the version")
  await assert.rejects(opens(new Uint8Array(0)), "nothing")
  await assert.rejects(opens(changed(sealed, 0)), "another version")
  await assert.rejects(opens(changed(sealed, 100_000)), "a changed byte")
  const swapped = new Uint8Array(sealed)
  swapped.set(sealed.slice(1 + chunk, 1 + 2 * chunk), 1)
  swapped.set(sealed.slice(1, 1 + chunk), 1 + chunk)
  await assert.rejects(opens(swapped), "two chunks in another order")
  await assert.rejects(opens(sealed, { ...place, formId: newId() }), "another form")
  await assert.rejects(opens(sealed, { ...place, linkId: newId() }), "another link")
  await assert.rejects(opens(sealed, place, { ...entry, id: newId() }), "another file")
  await assert.rejects(opens(sealed, place, { ...entry, size: 199_999 }), "another size")
})

test("the address of a link holds the secret only after the #", async () => {
  const { formId, first } = await sealedForm()
  const address = linkAddress("https://relay.example/", formId, first.secret)
  const url = new URL(address)
  assert.equal(url.pathname, `/f/${formId}`)
  assert.ok(!address.slice(0, address.indexOf("#")).includes(first.secret))
  assert.deepEqual(readLinkAddress(address), { formId, secret: first.secret })
  for (const bad of [
    "https://relay.example/f/abc#v1.x",
    `https://relay.example/f/${formId}`,
    `${address}x`,
    address.replace("#v1.", "#v2."),
  ])
    assert.equal(readLinkAddress(bad), null, bad)
})

test("base64url refuses text that is not base64url", () => {
  assert.deepEqual(fromBase64url("AP-_"), new Uint8Array([0, 255, 191]))
  assert.throws(() => fromBase64url("a+b/"))
  assert.throws(() => fromBase64url("a"))
})
