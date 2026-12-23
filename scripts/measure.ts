// The numbers of the README: the memory while files go through, and the time of a post and of a poll with few and with many forms.
// It starts a real relay on a new folder. Run it with `npm run measure`.
import { execFileSync, spawn } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as wait } from "node:timers/promises"
import { newId, toBase64url } from "../src/crypto/index.ts"
import { DEFAULT_LIMITS } from "../src/limits.ts"
import { Firm, Person } from "../tests/support/relay.ts"

const FORMS = 10_000
const FORM_BYTES = 40_000
const MB = 1024 * 1024

const data = mkdtempSync(join(tmpdir(), "relay-measure-"))
const root = new URL("..", import.meta.url).pathname
const env = { ...process.env, RELAY_DATA: data, RELAY_PORT: "0" }
const raised = { RELAY_POSTS_PER_CREDENTIAL: "1000000", RELAY_REQUESTS_PER_CREDENTIAL: "1000000", RELAY_REQUESTS_PER_ADDRESS: "1000000" }
const relay = spawn(process.execPath, [join(root, "src/main.ts")], { env: { ...env, ...raised }, stdio: ["ignore", "pipe", "inherit"] })

try {
  const line = await new Promise<string>((done) => relay.stdout.once("data", (part) => done(String(part))))
  const url = `http://127.0.0.1:${JSON.parse(line.split("\n")[0]!).port}`
  const credential = execFileSync(process.execPath, [join(root, "src/cli.ts"), "create"], { env })
    .toString()
    .trim()
  const firm = new Firm(url, credential, Date.now)

  console.log(`Node ${process.version}, ${process.platform} ${process.arch}. A form of ${FORM_BYTES / 1000} kB with 2 links.`)
  await memory(url, firm)
  // 200 opened links give one full page of events.
  for (let at = 0; at < 200; at++) await new Person(url, await firm.send({ names: ["one"] }), 0).call("GET", "")
  await report(firm, "with 200 forms")
  await Promise.all([1, 2, 3, 4].map(() => post(firm, (FORMS - 600) / 4)))
  await report(firm, `with ${FORMS} forms`)
} finally {
  relay.kill("SIGKILL")
  rmSync(data, { recursive: true, force: true })
}

function rss(): number {
  return Number(execFileSync("ps", ["-o", "rss=", "-p", String(relay.pid)])) / 1024
}

/** The highest memory of the relay while the work runs, as the system sees it. */
async function peak(work: () => Promise<unknown>): Promise<number> {
  let highest = rss()
  let running = true
  const watch = (async () => {
    while (running) {
      highest = Math.max(highest, rss())
      await wait(5)
    }
  })()
  await work()
  running = false
  await watch
  return highest
}

async function memory(url: string, firm: Firm): Promise<void> {
  const people = async (count: number) =>
    Promise.all(Array.from({ length: count }, async () => new Person(url, await firm.send({ names: ["one"] }), 0)))
  const file = new Blob([new Uint8Array(DEFAULT_LIMITS.fileBytes)])
  const upload = async (person: Person) => {
    const { status } = await person.call("PUT", `/files/${newId()}`, file)
    if (status !== 201) throw new Error(`an upload had the status ${status}`)
  }
  await people(20)
  console.log(`memory: ${rss().toFixed(0)} MB before, files of ${(file.size / MB).toFixed(1)} MB`)
  for (const count of [1, 8, 32]) {
    const group = await people(count)
    const highest = await peak(() => Promise.all(group.map(upload)))
    console.log(`memory: ${highest.toFixed(0)} MB at the highest, with ${count} upload(s) at the same time`)
  }
}

async function post(firm: Firm, count: number): Promise<number[]> {
  const form = toBase64url(crypto.getRandomValues(new Uint8Array(FORM_BYTES)))
  const times: number[] = []
  for (let at = 0; at < count; at++) {
    const links = [1, 2].map(() => ({
      id: toBase64url(crypto.getRandomValues(new Uint8Array(32))),
      key: "a".repeat(100),
      notice: "a".repeat(380),
    }))
    const body = { endsAt: new Date(Date.now() + 1e9).toISOString(), form, links }
    const started = performance.now()
    const { status } = await firm.call("PUT", `/forms/${newId()}`, body)
    times.push(performance.now() - started)
    if (status !== 201) throw new Error(`a post had the status ${status}`)
  }
  return times
}

async function report(firm: Firm, when: string): Promise<void> {
  console.log(`post ${when}: ${summary(await post(firm, 200))}`)
  for (const [what, after] of [
    ["with nothing new", 200],
    ["with 200 events", 0],
  ] as const) {
    const times: number[] = []
    for (let at = 0; at < 500; at++) {
      const started = performance.now()
      const { body } = await firm.call("GET", `/events?after=${after}`)
      times.push(performance.now() - started)
      if (body.events.length !== 200 - after) throw new Error("the poll did not give the events")
    }
    console.log(`poll ${when}, ${what}: ${summary(times)}`)
  }
}

function summary(times: number[]): string {
  const sorted = times.toSorted((a, b) => a - b)
  const part = (share: number) => `${sorted[Math.floor(sorted.length * share)]!.toFixed(2)} ms`
  return `median ${part(0.5)}, 95% under ${part(0.95)}, longest ${sorted.at(-1)!.toFixed(2)} ms`
}
