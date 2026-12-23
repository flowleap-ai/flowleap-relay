// The connection between a browser and a relay. It keeps each byte that the browser sends, and it can fail in the ways of a phone.
import { connect, createServer, type AddressInfo, type Socket } from "node:net"
import type { TestContext } from "node:test"

export type Sent = { method: string; path: string; head: string; body: Buffer }

export type Wire = {
  url: string
  /** All that the browser sent, as one text. One letter is one byte. */
  all: () => string
  requests: (start?: string) => Sent[]
  /** No connection at all, also for the ones that are open. */
  down: (yes: boolean) => void
  /** Cut the next uploads after this number of bytes. Chromium makes such a call again by itself, on each connection that it still has, so there the page may not hear of it. Safari and Firefox tell the page. */
  cutUploads: (times: number, bytes: number) => void
  /** The relay takes the answer, and its reply does not arrive, so many times. */
  loseReplies: (times: number) => void
  /** The most bytes of the browser that go on in a second. 0: no limit. */
  pace: (bytesPerSecond: number) => void
}

export async function wireTo(t: TestContext, relay: string): Promise<Wire> {
  const connections: Buffer[][] = []
  const open = new Set<Socket>()
  let isDown = false
  let cuts = 0
  let cutAfter = 0
  let losses = 0
  let pace = 0
  const server = createServer((browser) => {
    if (isDown) return void browser.destroy()
    const target = connect(Number(new URL(relay).port), "127.0.0.1")
    const parts: Buffer[] = []
    connections.push(parts)
    let uploaded = 0
    let uploading = false
    let answering = false
    const end = () => {
      browser.destroy()
      target.destroy()
    }
    for (const socket of [browser, target]) {
      open.add(socket)
      socket.on("error", end).on("close", () => {
        open.delete(socket)
        end()
      })
    }
    browser.on("data", (part: Buffer) => {
      parts.push(part)
      const head = part.subarray(0, 300).toString("latin1")
      if (/^[A-Z]+ \//.test(head)) {
        uploading = head.startsWith("PUT ")
        answering = head.startsWith("POST ")
      }
      if (uploading) uploaded += part.length
      if (cuts && uploading && uploaded > cutAfter) {
        cuts--
        return end()
      }
      target.write(part)
      if (!pace) return
      browser.pause()
      setTimeout(() => browser.resume(), (part.length / pace) * 1000)
    })
    target.on("data", (part) => {
      if (answering && losses) {
        losses--
        return end()
      }
      browser.write(part)
    })
  })
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  const cutAll = () => open.forEach((socket) => socket.destroy())
  t.after(() => {
    cutAll()
    server.close()
  })
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    all: () => Buffer.concat(connections.flat()).toString("latin1"),
    requests: (start = "") =>
      connections.flatMap((parts) => requestsOf(Buffer.concat(parts))).filter(({ method, path }) => `${method} ${path}`.startsWith(start)),
    down(yes) {
      isDown = yes
      if (yes) cutAll()
    },
    cutUploads(times, bytes) {
      cuts = times
      cutAfter = bytes
    },
    loseReplies: (times) => (losses = times),
    pace: (bytes) => (pace = bytes),
  }
}

function requestsOf(bytes: Buffer): Sent[] {
  const found: Sent[] = []
  for (let at = 0; at < bytes.length; ) {
    const end = bytes.indexOf("\r\n\r\n", at)
    if (end < 0) break
    const head = bytes.subarray(at, end).toString("latin1")
    const [method, path] = head.split(" ") as [string, string]
    const length = Number(/content-length: (\d+)/i.exec(head)?.[1] ?? 0)
    found.push({ method, path, head, body: bytes.subarray(end + 4, end + 4 + length) })
    at = end + 4 + length
  }
  return found
}
