// The files of the page as the relay serves them. What they do in a browser is in page.test.ts.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { type TestContext, test } from "node:test"
import { gunzipSync } from "node:zlib"
import { PAGE, pageFiles } from "../src/pageFiles.ts"
import { testRelay } from "./support/relay.ts"

const source = (name: string) => readFileSync(new URL(`../${name.replace(/js$/, "ts")}`, import.meta.url), "utf8")

test("each address under /f gives the page, with strict rules", async (t) => {
  const { url } = await testRelay(t)
  for (const path of ["/f/7bJ0Q0nVQ1mYlqv2bXk0Aw", "/f/cut", "/f/", "/f/x?utm=1"]) {
    const reply = await fetch(url + path)
    assert.deepEqual([reply.status, reply.headers.get("content-type")], [200, "text/html; charset=utf-8"])
    assert.equal(
      reply.headers.get("content-security-policy"),
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src blob:; base-uri 'none'; form-action 'none'; " +
        "frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'",
    )
    assert.equal(reply.headers.get("referrer-policy"), "no-referrer")
    assert.equal(reply.headers.get("cache-control"), "no-store")
    assert.equal(await reply.text(), source(PAGE))
  }
  const page = source(PAGE)
  assert.doesNotMatch(page, /<style|style=|\son\w+=|<script(?![^>]*\ssrc="\/src\/)|https?:/)
})

test("only the files of the page are served, with and without gzip", async (t) => {
  const { url } = await testRelay(t)
  for (const [name, { body, gzip }] of pageFiles()) {
    assert.ok(gunzipSync(gzip).equals(body))
    if (name === PAGE) continue
    for (const encoding of ["gzip", "identity"]) {
      const reply = await fetch(`${url}/${name}`, { headers: { "accept-encoding": encoding } })
      assert.equal(reply.headers.get("content-encoding"), encoding === "gzip" ? "gzip" : null)
      assert.ok(body.equals(new Uint8Array(await reply.arrayBuffer())), name)
      assert.match(reply.headers.get("content-type")!, name.endsWith(".css") ? /^text\/css/ : /^text\/javascript/)
    }
  }
  for (const path of ["/", "/f", "/src/server.js", "/src/page/main.ts", "/src/page/../server.js", "/src/%2e%2e/package.json", "/src/page/"])
    assert.equal((await fetch(url + path)).status, 404, path)
})

test("a served file is the source with spaces in place of the types, and the page names each module", () => {
  const files = pageFiles()
  for (const [name, { body }] of files) {
    const [served, written] = [body.toString().split("\n"), source(name).split("\n")]
    assert.deepEqual(
      served.map((line) => line.length),
      written.map((line) => line.length),
      name,
    )
    for (const [, path] of body.toString().matchAll(/from "(\..*?)"/g)) {
      const module = new URL(path!, `http://x/${name}`).pathname.slice(1)
      assert.ok(files.has(module), `${name} needs ${module}`)
    }
  }
})

function compare(url: string): Promise<{ status: number | null; text: string }> {
  const program = spawn(process.execPath, [new URL("../scripts/compare.ts", import.meta.url).pathname, url])
  let text = ""
  program.stdout.on("data", (part) => (text += part))
  return new Promise((done) => program.on("close", (status) => done({ status, text })))
}

/** A relay that changes what it serves. */
async function changing(t: TestContext, url: string, change: (path: string, text: string) => string, header?: string): Promise<string> {
  const server = createServer(async (request, response) => {
    const reply = await fetch(url + request.url)
    const headers = Object.fromEntries(
      [...reply.headers].filter(([name]) => !["content-encoding", "content-length", header].includes(name)),
    )
    response.writeHead(reply.status, headers).end(change(request.url!, await reply.text()))
  })
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  t.after(() => server.close())
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

test("a person can compare the page of a relay with the source", async (t) => {
  const { url } = await testRelay(t)
  const [honest, script, page, rules] = await Promise.all([
    compare(url),
    compare(await changing(t, url, (path, text) => (path.endsWith("send.js") ? text.replace("ROUNDS = 3", "ROUNDS = 4") : text))),
    compare(await changing(t, url, (path, text) => (path.startsWith("/f/") ? text.replace("</body>", "<p></p></body>") : text))),
    compare(await changing(t, url, (_, text) => text, "content-security-policy")),
  ])
  assert.equal(honest!.status, 0)
  assert.doesNotMatch(honest!.text, /DIFFERS/)
  for (const [result, place] of [
    [script, "src/page/send.js"],
    [page, PAGE],
    [rules, "  content-security-policy"],
  ] as const) {
    assert.equal(result!.status, 1)
    assert.deepEqual(result!.text.match(/(?<=DIFFERS ).*/g), [place])
  }
})
