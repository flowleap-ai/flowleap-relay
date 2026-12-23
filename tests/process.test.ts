// The real process: the start, the stop, a crash at a bad moment, and the command of the operator beside a relay that runs.
import assert from "node:assert/strict"
import { type ChildProcess, execFile, spawn } from "node:child_process"
import { readdirSync, statSync, writeFileSync } from "node:fs"
import { connect } from "node:net"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { type TestContext, test } from "node:test"
import { setTimeout as wait } from "node:timers/promises"
import { promisify } from "node:util"
import { digest, linkToken, newId, toBase64url } from "../src/crypto/index.ts"
import { confirm, dataFolder, Firm, halfRequest, Person } from "./support/relay.ts"

const source = (name: string) => new URL(`../src/${name}`, import.meta.url).pathname

async function start(t: TestContext, data: string, env: Record<string, string | undefined> = {}) {
  const child = spawn(process.execPath, [source("main.ts")], {
    env: { ...process.env, RELAY_DATA: data, RELAY_PORT: "0", ...env } as NodeJS.ProcessEnv,
    stdio: ["ignore", "pipe", "inherit"],
  })
  t.after(() => child.kill("SIGKILL"))
  const lines: string[] = []
  const port = await new Promise<number>((done, fail) => {
    child.once("exit", (code) => fail(new Error(`exit ${code}`)))
    createInterface(child.stdout!).on("line", (line) => {
      lines.push(line)
      const entry = JSON.parse(line)
      if (entry.event === "started") done(entry.port)
    })
  })
  return { child, port, lines, url: `http://127.0.0.1:${port}` }
}

async function stop(child: ChildProcess, signal: NodeJS.Signals): Promise<number | null> {
  const gone = new Promise<number | null>((done) => child.once("exit", done))
  child.kill(signal)
  return gone
}

async function operator(data: string | undefined, ...words: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const done = await promisify(execFile)(process.execPath, [source("cli.ts"), ...words], {
      env: { ...process.env, RELAY_DATA: data } as NodeJS.ProcessEnv,
    })
    return { code: 0, ...done }
  } catch (error) {
    const { code, stdout, stderr } = error as { code: number; stdout: string; stderr: string }
    return { code, stdout, stderr }
  }
}

const newFirm = async (data: string, url: string) => new Firm(url, (await operator(data, "create")).stdout.trim(), Date.now)

test("a crash in the middle of an upload, and between the fetch and the confirmation, loses no answer", async (t) => {
  const data = dataFolder(t)
  let relay = await start(t, data)
  const firm = await newFirm(data, relay.url)
  const [sent, second] = [await firm.send(), await firm.send()]
  const person = (form: typeof sent) => new Person(relay.url, form, 0)
  const restart = async () => {
    await stop(relay.child, "SIGKILL")
    relay = await start(t, data)
    firm.url = relay.url
  }

  const kept = await person(sent).upload("whole")
  const token = await linkToken(second.formId, second.links[0]!.secret)
  const socket = connect(relay.port, "127.0.0.1").on("error", () => {})
  socket.write(`PUT /v1/link/files/${newId()} HTTP/1.1\r\nHost: r\r\nAuthorization: Bearer ${token}\r\nContent-Length: 90000\r\n\r\n`)
  socket.write(new Uint8Array(50_000))
  while (readdirSync(join(data, "files")).length < 4) await wait(5)
  await restart()
  assert.equal(readdirSync(join(data, "files")).length, 3, "the half upload is gone, the whole one and the two forms are there")

  assert.equal((await person(sent).answer({ q1: "a" }, [kept.entry])).status, 200)
  await restart()
  const fetched = await firm.call("GET", `/forms/${sent.formId}/answer`)
  assert.equal(fetched.status, 200)
  await restart()
  assert.deepEqual(await firm.call("GET", `/forms/${sent.formId}/answer`), fetched)
  assert.equal((await firm.file(sent.formId, kept.entry.id)).bytes.length, kept.sealed.size)
  const confirmation = `/forms/${sent.formId}/confirm/${await digest((await firm.answerBytes(sent.formId)).bytes)}`
  await firm.call("POST", confirmation)
  await restart()
  assert.deepEqual(await firm.call("POST", confirmation), { status: 200, body: { state: "confirmed" } })
  assert.equal(readdirSync(join(data, "files")).length, 1, "the second form")
  assert.equal(await stop(relay.child, "SIGTERM"), 0)
  assert.equal(JSON.parse(relay.lines.at(-1)!).event, "stopped")
})

test("a link that reads nothing and ends nothing makes no other call wait, in 256 MB", async (t) => {
  const data = dataFolder(t)
  const relay = await start(t, data, { NODE_OPTIONS: "--max-old-space-size=256" })
  const firm = await newFirm(data, relay.url)
  const seal = async () => {
    const sent = await firm.seal()
    const large = { ...sent, post: { ...sent.post, form: toBase64url(new Uint8Array(4_000_000)) } }
    assert.equal((await firm.call("PUT", `/forms/${large.formId}`, large.post)).status, 201)
    return large
  }
  const [sent, answered] = [await seal(), await seal()]
  await new Person(relay.url, answered, 0).answer({ q1: "a" })
  const token = await linkToken(sent.formId, sent.links[0]!.secret)
  const open = [await halfRequest(relay.url, token, "POST /v1/link/answer", { length: 1_398_000, send: 1_397_999 })]
  for (let at = 0; at < 100; at++) {
    const { socket, reply } = await halfRequest(relay.url, token, "GET /v1/link/form", { length: 0 })
    socket.pause()
    open.push({ socket, reply })
  }
  // The same calls again on one connection, which then ends.
  const pipelined = connect(relay.port, "127.0.0.1").on("error", () => {})
  pipelined.write(`GET /v1/link/form HTTP/1.1\r\nHost: r\r\nAuthorization: Bearer ${token}\r\n\r\n`.repeat(30))
  await wait(100)
  pipelined.destroy()

  const tom = new Person(relay.url, sent, 1)
  for (let round = 0; round < 60; round++) {
    assert.equal((await firm.call("GET", "/events")).status, 200)
    if (round % 6 === 0) assert.equal((await tom.call("GET", "")).status, 200)
  }
  assert.equal((await tom.form()).bytes.length, 4_000_000)
  assert.equal((await confirm(firm, answered)).status, 200)
  assert.equal((await tom.answer({ q1: "a" })).status, 200)
  assert.equal((await confirm(firm, sent)).status, 200)
  assert.deepEqual(await firm.call("DELETE", `/forms/${sent.formId}`), { status: 200, body: { state: "withdrawn" } })
  for (const { socket } of open) socket.destroy()
  for (let round = 0; round < 200 && readdirSync(join(data, "files")).length; round++) await wait(5)
  assert.deepEqual(readdirSync(join(data, "files")), [], "the body that did not end is gone")
})

test("no path of a caller stops the relay", async (t) => {
  const relay = await start(t, dataFolder(t))
  for (const path of ["//", "http://[", "/%", "*", "/v1/events?after=%"]) {
    const socket = connect(relay.port, "127.0.0.1")
    socket.end(`GET ${path} HTTP/1.1\r\nHost: r\r\nConnection: close\r\n\r\n`)
    await new Promise((done) => socket.on("error", done).on("close", done).resume())
    assert.equal((await fetch(`${relay.url}/healthz`)).status, 200, path)
  }
})

test("a stop does not wait for the time limit of a download that ended", async (t) => {
  const data = dataFolder(t)
  const relay = await start(t, data)
  assert.equal((await new Person(relay.url, await (await newFirm(data, relay.url)).send(), 0).form()).status, 200)
  const stopped = stop(relay.child, "SIGTERM")
  assert.equal(await Promise.race([stopped, wait(5000, "still running")]), 0)
})

test("a stop lets an open upload end", async (t) => {
  const data = dataFolder(t)
  const relay = await start(t, data)
  const sent = await (await newFirm(data, relay.url)).send()
  const token = await linkToken(sent.formId, sent.links[0]!.secret)
  const socket = connect(relay.port, "127.0.0.1")
  let reply = ""
  socket.on("data", (part) => (reply += part))
  socket.write(`PUT /v1/link/files/${newId()} HTTP/1.1\r\nHost: r\r\nAuthorization: Bearer ${token}\r\nContent-Length: 1000\r\n\r\n`)
  socket.write(new Uint8Array(500))
  while (readdirSync(join(data, "files")).length < 2) await wait(5)
  const stopped = stop(relay.child, "SIGTERM")
  await wait(100)
  socket.write(new Uint8Array(500))
  assert.equal(await stopped, 0)
  assert.match(reply, /^HTTP\/1.1 201/)
})

test("the operator makes, lists, renews and ends a credential while the relay runs", async (t) => {
  const data = dataFolder(t)
  const relay = await start(t, data)
  const firm = await newFirm(data, relay.url)
  assert.match(firm.credential, /^relay1\.[\w-]{22}\.[\w-]{43}$/)
  const id = firm.credential.split(".")[1]!
  const sent = await firm.send()
  await new Person(relay.url, sent, 0).answer({ q1: "a" })
  const list = (await operator(data, "list")).stdout
  assert.match(list, new RegExp(`^${id}  made \\d{4}-\\d\\d-\\d\\d  active  1 form\\(s\\)  1 answer\\(s\\) not confirmed$`, "m"))
  assert.ok(!list.includes(firm.credential.split(".")[2]!))

  const renewed = new Firm(relay.url, (await operator(data, "renew", id)).stdout.trim(), Date.now)
  assert.equal((await firm.call("GET", "/events")).status, 401)
  assert.equal((await renewed.call("GET", "/events")).status, 200)

  const refused = await operator(data, "end", id)
  assert.equal(refused.code, 1)
  assert.match(refused.stderr, /1 answer\(s\).*--delete-answers/)
  assert.equal((await operator(data, "end", id, "--delete-answers")).code, 0)
  assert.equal((await renewed.call("GET", "/events")).status, 401)
  assert.match((await operator(data, "list")).stdout, /ended \d{4}-\d\d-\d\d  0 form\(s\)/)
  for (const words of [[], ["end"], ["renew"], ["create", "a name"], ["end", id, "--force"], ["end", id, "--delete-answers", "x"]]) {
    const wrong = await operator(data, ...words)
    assert.equal(wrong.code, 2, words.join(" "))
    assert.match(wrong.stderr, /^Usage:/)
  }
})

test("no other user of the host can read the database or an upload", async (t) => {
  const data = dataFolder(t)
  const relay = await start(t, data)
  const firm = await newFirm(data, relay.url)
  await new Person(relay.url, await firm.send(), 0).upload("x")
  const files = readdirSync(join(data, "files"))
  assert.equal(files.length, 2)
  for (const name of ["relay.db", "files", ...files.map((file) => join("files", file))])
    assert.equal(statSync(join(data, name)).mode & 0o077, 0, name)
})

test("the command of the operator says when it does not know the folder", async () => {
  const { code, stderr } = await operator(undefined, "list")
  assert.equal(code, 1)
  assert.match(stderr, /RELAY_DATA/)
})

test("the relay does not start with a wrong setting or a database of a later version", async (t) => {
  const data = dataFolder(t)
  await assert.rejects(start(t, data, { RELAY_FILE_BYTES: "25 MB" }), /exit 1/)
  await assert.rejects(start(t, data, { RELAY_DATA: undefined }), /exit 1/)
  writeFileSync(join(data, "relay.db"), "")
  const { DatabaseSync } = await import("node:sqlite")
  const db = new DatabaseSync(join(data, "relay.db"))
  db.exec("PRAGMA user_version = 99")
  db.close()
  await assert.rejects(start(t, data), /exit 1/)
})
