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
    // For a browser that does not know frame-ancestors.
    assert.equal(reply.headers.get("x-frame-options"), "DENY")
    assert.equal(reply.headers.get("x-content-type-options"), "nosniff")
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

type Served = { status: number; headers: Record<string, string>; text: string }

/** A relay that changes what it serves. */
async function changing(t: TestContext, url: string, change: (path: string, served: Served) => void): Promise<string> {
  const server = createServer(async (request, response) => {
    const reply = await fetch(url + request.url, { redirect: "manual" })
    const headers = Object.fromEntries([...reply.headers].filter(([name]) => !["content-encoding", "content-length"].includes(name)))
    const served = { status: reply.status, headers, text: await reply.text() }
    change(request.url!, served)
    response.writeHead(served.status, served.headers).end(served.text)
  })
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  t.after(() => server.close())
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

test("a person can compare the page of a relay with the source", async (t) => {
  const { url } = await testRelay(t)
  const isPage = (path: string) => path.startsWith("/f/")
  const honest = await compare(url)
  assert.equal(honest.status, 0)
  assert.doesNotMatch(honest.text, /DIFFERS/)
  // What a usual proxy adds.
  const proxied = await changing(t, url, (_, { headers }) =>
    Object.assign(headers, { server: "Caddy", via: "1.1 Caddy", "alt-svc": 'h3=":443"' }),
  )
  assert.equal((await compare(proxied)).status, 0)

  const cases: [string, RegExp, (path: string, served: Served) => void][] = [
    [
      "src/page/send.js",
      /the bytes/,
      (path, served) => path.endsWith("send.js") && (served.text = served.text.replace("ROUNDS = 3", "ROUNDS = 4")),
    ],
    [PAGE, /the bytes/, (path, served) => isPage(path) && (served.text = served.text.replace("</body>", "<p></p></body>"))],
    [PAGE, /content-security-policy/, (path, { headers }) => isPage(path) && delete headers["content-security-policy"]],
    [PAGE, /x-frame-options/, (path, { headers }) => isPage(path) && (headers["x-frame-options"] = "ALLOWALL")],
    [PAGE, /content-type/, (path, { headers }) => isPage(path) && (headers["content-type"] = "text/plain")],
    ["src/page/main.js", /content-type/, (path, { headers }) => path.endsWith("main.js") && (headers["content-type"] = "text/html")],
    [PAGE, /refresh/, (path, { headers }) => isPage(path) && (headers.refresh = "0;url=https://evil.example/")],
    [PAGE, /set-cookie/, (path, { headers }) => isPage(path) && (headers["set-cookie"] = "a=b")],
    [PAGE, /the status 404/, (path, served) => isPage(path) && (served.status = 404)],
    // The browser takes the part after "#" with it, so the other address gets the secret.
    [
      PAGE,
      /the status 302.*evil\.example/,
      (path, served) => isPage(path) && (served.status = 302) && (served.headers.location = "https://evil.example/f/x"),
    ],
  ]
  for (const [name, reason, change] of cases) {
    const { status, text } = await compare(await changing(t, url, change))
    assert.equal(status, 1, `${name} ${reason}`)
    const lines = text.match(/DIFFERS .*/g)!
    assert.equal(lines.length, 1, text)
    assert.ok(lines[0]!.startsWith(`DIFFERS ${name}: `), text)
    assert.match(lines[0]!, reason)
  }
})

test("a redirect to the same page on another origin is a difference", async (t) => {
  const { url } = await testRelay(t)
  const away = createServer((request, response) => response.writeHead(302, { location: url + request.url }).end())
  await new Promise<void>((done) => away.listen(0, "127.0.0.1", done))
  t.after(() => away.close())
  assert.equal((await compare(`http://127.0.0.1:${(away.address() as AddressInfo).port}`)).status, 1)
})
