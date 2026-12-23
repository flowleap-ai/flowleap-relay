// Slow callers against a relay with little memory. Start the relay in a container with a limit and one trusted proxy hop, then:
//   node scripts/flood.ts <url> <credential of the attacked firm> <credential of another firm>
// It opens many bodies that never end and many files that nobody reads. The other firm, and the polls of the attacked firm, must go on.
import type { Socket } from "node:net"
import { setTimeout as wait } from "node:timers/promises"
import { linkToken, toBase64url } from "../src/crypto/index.ts"
import { Firm, halfRequest, Person, type SentForm } from "../tests/support/relay.ts"

const [url, attacked, other] = process.argv.slice(2) as [string, string, string]
const [firm, bystander] = [new Firm(url, attacked, Date.now), new Firm(url, other, Date.now)]
const LENGTH = 1_390_000
const token = (sent: SentForm, place: number) => linkToken(sent.formId, sent.links[place]!.secret)

let address = 0
/** Another address for each 100 connections, because one address has 300 requests in a minute. */
const from = () => ({ forwarded: `198.51.100.${Math.floor(address++ / 100)}` })

async function flood(name: string, count: number, tokenAt: (at: number) => Promise<string>, route: string, length: number): Promise<void> {
  const replies = new Map<string, number>()
  const start = async (at: number): Promise<Socket> => {
    const { socket } = await halfRequest(url, await tokenAt(at), route, { length, send: Math.max(0, length - 1), ...from() })
    socket.once("data", (part) => {
      const status = String(part).slice(9, 12)
      replies.set(status, (replies.get(status) ?? 0) + 1)
      // Read no more: the relay has to keep the rest.
      socket.pause()
    })
    return socket
  }
  const open: Socket[] = []
  // In groups, because a system refuses a burst of new connections.
  for (let at = 0; at < count; at += 50) {
    open.push(...(await Promise.all(Array.from({ length: Math.min(50, count - at) }, (_, next) => start(at + next)))))
    await wait(50)
  }
  let slowest = 0
  let polls = 0
  for (let round = 0; round < 10; round++) {
    const started = performance.now()
    const sent = await bystander.send()
    await new Person(url, sent, 0, { "x-forwarded-for": "203.0.113.9" }).answer({ q1: "a" })
    slowest = Math.max(slowest, performance.now() - started)
    if ((await firm.call("GET", "/events")).status === 200) polls++
    await wait(300)
  }
  for (const socket of open) socket.destroy()
  console.log(
    `${name}: ${count} connections, replies ${JSON.stringify(Object.fromEntries(replies))}; the other firm: slowest ${slowest.toFixed(0)} ms; polls of the attacked firm: ${polls} of 10`,
  )
  await wait(500)
}

const withdrawn = await firm.send()
await firm.call("DELETE", `/forms/${withdrawn.formId}/links/${withdrawn.links[0]!.id}`)
const forms = await Promise.all(Array.from({ length: 10 }, () => firm.send({ names: Array(50).fill("one") })))
const large: SentForm[] = []
for (let at = 0; at < 9; at++) {
  const sent = await firm.seal({ names: Array(50).fill("one") })
  await firm.call("PUT", `/forms/${sent.formId}`, { ...sent.post, form: toBase64url(new Uint8Array(4_000_000)) })
  large.push(sent)
}

await flood("one withdrawn link", 420, () => token(withdrawn, 0), "POST /v1/link/answer", LENGTH)
await flood("500 open links", 500, (at) => token(forms[at % 10]!, Math.floor(at / 10)), "POST /v1/link/answer", LENGTH)
await flood("420 open links that do not read", 420, (at) => token(large[at % 9]!, Math.floor(at / 9)), "GET /v1/link/form", 0)
await flood("forms of the firm that do not end", 100, async () => attacked, `PUT /v1/forms/${"a".repeat(22)}`, 5_000_000)
