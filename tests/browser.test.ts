// The crypto module in a real browser, against a real relay. The page here is only for this test.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { stripTypeScriptTypes } from "node:module"
import { test } from "node:test"
import { chromium } from "playwright"
import { digest, fromBase64url, linkAddress, openAnswer, openFile } from "../src/crypto/index.ts"
import { collect, inParts } from "./support/bytes.ts"
import { Person, testRelay } from "./support/relay.ts"

const script = (name: string) => stripTypeScriptTypes(readFileSync(new URL(`../src/crypto/${name}`, import.meta.url), "utf8"))

test("a browser opens the form, seals a file and the answer, and no request carries the secret", async (t) => {
  const relay = await testRelay(t)
  const firm = relay.firm()
  const sent = await firm.send({ content: { note: "Which claims? Größe, 請求項" } })
  const { formId, keys } = sent
  const { secret, id: linkId } = sent.links[0]!

  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  const requests: string[] = []
  page.on("request", (request) => {
    requests.push(JSON.stringify([request.url(), request.headers(), request.postDataBuffer()?.toString("latin1")]))
  })
  await page.route("**/f/*", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>test</title>" }))
  await page.route("**/crypto/*.ts", (route) =>
    route.fulfill({ contentType: "text/javascript", body: script(route.request().url().split("/").at(-1)!) }),
  )
  await page.goto(linkAddress(relay.url, formId, secret))

  const seen = await page.evaluate(async (size) => {
    const module = "/crypto/index.ts"
    const crypt: typeof import("../src/crypto/index.ts") = await import(module)
    const { formId, secret } = crypt.readLinkAddress((globalThis as any).location.href)!
    const token = await crypt.linkToken(formId, secret)
    const call = (method: string, path: string, body?: Blob | string) =>
      fetch(`/v1/link${path}`, { method, headers: { authorization: `Bearer ${token}` }, ...(body ? { body } : {}) })
    const open: any = await (await call("GET", "")).json()
    const form = await crypt.openForm({ formId, secret, key: crypt.fromBase64url(open.key), form: crypt.fromBase64url(open.form) })

    const linkId = await crypt.digest(crypt.fromBase64url(token))
    const content = new Uint8Array(size).map((_, at) => at % 251)
    const file = new File([content], "Vollmacht größe.pdf", { type: "application/pdf" })
    const { entry, bytes } = await crypt.sealFile({ formId, linkId, file })
    const parts: Uint8Array<ArrayBuffer>[] = []
    for await (const part of bytes) parts.push(part)
    const uploaded = await call("PUT", `/files/${entry.id}`, new Blob(parts))
    const answer = { values: { q1: "das engere Set" }, files: [entry] }
    const sealed = await crypt.sealAnswer({ formId, secret, firmPublicKey: form.firmPublicKey, answer })
    const sentAnswer = await call("POST", "/answer", JSON.stringify({ answer: crypt.toBase64url(sealed), files: [entry.id] }))
    // What the browser still has after "Send": the secret of the link and the sealed answer. It has no key that opens the answer.
    const own = await crypt.newFirmKeys()
    const again = await crypt.openAnswer({ formId, secret, keys: own, sealed }).then(
      () => "opened",
      () => "closed",
    )
    return { content: form.content, uploaded: uploaded.status, answered: sentAnswer.status, again }
  }, 200_000)
  assert.deepEqual(seen, { content: { note: "Which claims? Größe, 請求項" }, uploaded: 201, answered: 200, again: "closed" })

  const { body } = await firm.call("GET", `/forms/${formId}/answer`)
  const answer = await openAnswer({ formId, secret, keys, sealed: fromBase64url(body.answer) })
  assert.deepEqual(answer.values, { q1: "das engere Set" })
  const entry = answer.files[0]!
  assert.deepEqual([entry.name, entry.type], ["Vollmacht größe.pdf", "application/pdf"])
  const file = await firm.file(formId, entry.id)
  const opened = await collect(openFile({ formId, linkId, entry, bytes: inParts(file.bytes, 65_000) }))
  assert.equal(await digest(opened), await digest(new Uint8Array(200_000).map((_, at) => at % 251)))

  assert.ok(requests.length >= 8, `${requests.length} requests`)
  const leaks = (value: string) => requests.filter((request) => request.includes(value)).length
  assert.equal(leaks(secret), 0)
  assert.equal(leaks("engere"), 0)
  assert.equal(leaks("Vollmacht"), 0)
  assert.ok(leaks(formId) > 0, "the search finds the form id, which is in the path of the page")
  assert.equal((await new Person(relay.url, sent, 1).call("GET", "")).body.by, "other")
})
