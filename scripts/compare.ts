// Compares the page that a relay serves now with the page of this checkout: the status, the headers and each byte of each file.
// `node scripts/compare.ts https://relay.example.com` needs no package. It ends with 1 when something differs.
import { newId } from "../src/crypto/index.ts"
import { PAGE, PAGE_HEADERS, pageFiles } from "../src/pageFiles.ts"

const relay = process.argv[2]
if (!relay) throw new Error("usage: node scripts/compare.ts <address of the relay>")

/** What HTTP and a usual proxy add. They change nothing in the page. Each other header is a difference, such as `refresh` or `link`. */
const HARMLESS = [
  ...["connection", "keep-alive", "transfer-encoding", "content-length", "content-encoding", "vary", "date"],
  ...["server", "via", "alt-svc", "strict-transport-security"],
]

let differs = false
for (const [name, { type, body }] of pageFiles()) {
  // The page is under the address of a form. The id is new, so the relay cannot know this program by it. A browser follows a redirect and
  // takes the secret with it, so this program must not follow one.
  const reply = await fetch(new URL(name === PAGE ? `/f/${newId()}` : `/${name}`, relay), { redirect: "manual" })
  const location = reply.headers.get("location")
  const wrong = reply.status === 200 ? [] : [`the status ${reply.status}${location ? `, a redirect to ${location}` : ""}`]
  if (!body.equals(new Uint8Array(await reply.arrayBuffer()))) wrong.push("the bytes")
  const expected: Record<string, string> = { ...PAGE_HEADERS, "content-type": type }
  for (const [header, value] of Object.entries(expected))
    if (reply.headers.get(header) !== value) wrong.push(`${header} is ${reply.headers.get(header) ?? "not there"}`)
  for (const [header, value] of reply.headers)
    if (!(header in expected) && !HARMLESS.includes(header)) wrong.push(`${header}: ${value} is not of the relay`)
  differs ||= wrong.length > 0
  console.log(wrong.length ? `DIFFERS ${name}: ${wrong.join("; ")}` : `same    ${name}`)
}
process.exitCode = differs ? 1 : 0
