// Compares the page that a relay serves now with the page of this checkout: each file byte by byte, and the rules of the browser.
// `node scripts/compare.ts https://relay.example.com` needs no package. It ends with 1 when something differs.
import { newId } from "../src/crypto/index.ts"
import { PAGE, PAGE_HEADERS, pageFiles } from "../src/pageFiles.ts"

const relay = process.argv[2]
if (!relay) throw new Error("usage: node scripts/compare.ts <address of the relay>")

let differs = false
const say = (same: boolean, what: string) => {
  differs ||= !same
  console.log(`${same ? "same   " : "DIFFERS"} ${what}`)
}

for (const [name, { body }] of pageFiles()) {
  // The page is under the address of a form. The id is new, so the relay cannot know this program by it.
  const reply = await fetch(new URL(name === PAGE ? `/f/${newId()}` : `/${name}`, relay))
  say(reply.ok && body.equals(new Uint8Array(await reply.arrayBuffer())), name)
  if (name !== PAGE) continue
  for (const [header, value] of Object.entries(PAGE_HEADERS)) say(reply.headers.get(header) === value, `  ${header}`)
}
process.exitCode = differs ? 1 : 0
