/// <reference lib="dom" />
// The numbers of the page in the README: the bytes and the time until the form can be read on a slow phone network, and the memory of the
// browser while files of 25 MB go out. Run it with `npm run measure:page`.
import { execFileSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import type { TestContext } from "node:test"
import { chromium } from "playwright"
import { linkAddress, openAnswer, toBase64url } from "../src/crypto/index.ts"
import { pageFiles } from "../src/pageFiles.ts"
import { FOUR, note, pngHead, POWER, question } from "../tests/support/content.ts"
import { dataFolder, testRelay } from "../tests/support/relay.ts"
import { LOGO } from "../tests/support/worst.ts"

const MB = 1024 * 1024
const ends: (() => unknown)[] = []
const context = { after: (end: () => unknown) => ends.unshift(end) } as unknown as TestContext
const relay = await testRelay(context)
const firm = relay.firm()
const browser = await chromium.launch()
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true }

const sizes = [...pageFiles().values()].map(({ body, gzip }) => [body.length, gzip.length] as const)
const sum = (at: 0 | 1) => (sizes.reduce((all, size) => all + size[at], 0) / 1000).toFixed(0)
console.log(`the page: ${sizes.length} files, ${sum(0)} kB, ${sum(1)} kB with gzip`)

const paper = note("Dear Ms Sample, we need three things from you.")
const plain = { ...paper, blocks: [...paper.blocks, ...FOUR], letterhead: { ...paper.letterhead, logo: LOGO } }
// Random bytes after the head, as large as a real logo for print. No browser draws it, but it takes the same time to arrive.
const printed = toBase64url(
  Buffer.concat([pngHead(1200, 400), crypto.getRandomValues(new Uint8Array(65_536)), crypto.getRandomValues(new Uint8Array(34_464))]),
)
const heavy = { ...plain, letterhead: { ...plain.letterhead, logo: { type: "image/png" as const, data: printed } } }

for (const [network, latency, kbit] of [
  ["3G (400 ms, 400 kbit/s)", 400, 400],
  ["slow 4G (150 ms, 1.6 Mbit/s)", 150, 1600],
] as const)
  for (const [form, content] of [
    ["a small logo", plain],
    ["a logo of 100 kB", heavy],
  ] as const) {
    const times: number[] = []
    for (let run = 0; run < 3; run++) {
      const sent = await firm.send({ content })
      const page = await (await browser.newContext(PHONE)).newPage()
      const devtools = await page.context().newCDPSession(page)
      const throughput = (kbit * 1000) / 8
      await devtools.send("Network.enable")
      await devtools.send("Network.emulateNetworkConditions", {
        offline: false,
        latency,
        downloadThroughput: throughput,
        uploadThroughput: throughput,
      })
      await devtools.send("Emulation.setCPUThrottlingRate", { rate: 4 })
      await page.goto(linkAddress(relay.url, sent.formId, sent.links[0]!.secret), { waitUntil: "commit" })
      await page.locator("h1").waitFor()
      // The time of the paint of the largest text, from the start of the navigation.
      times.push(
        await page.evaluate(
          () =>
            new Promise<number>((done) =>
              new PerformanceObserver((list) => done(list.getEntries().at(-1)!.startTime)).observe({
                type: "largest-contentful-paint",
                buffered: true,
              }),
            ),
        ),
      )
      await page.context().close()
    }
    console.log(`readable on ${network}, ${form}: ${times.map((time) => `${(time / 1000).toFixed(1)} s`).join(", ")}`)
  }

const folder = dataFolder(context)
for (const count of [1, 9]) {
  const sent = await firm.send({ content: note("", { blocks: [question(POWER)] }) })
  const page = await (await browser.newContext(PHONE)).newPage()
  await page.goto(linkAddress(relay.url, sent.formId, sent.links[0]!.secret))
  await page.locator("h1").waitFor()
  const paths = Array.from({ length: count }, (_, at) => {
    const path = join(folder, `${count}-${at}.pdf`)
    writeFileSync(path, Buffer.alloc(25 * MB, at))
    return path
  })
  await page.locator("input[type=file]").setInputFiles(paths)
  await page
    .locator(".file")
    .nth(count - 1)
    .waitFor()
  const devtools = await page.context().newCDPSession(page)
  const whole = await browser.newBrowserCDPSession()
  const { processInfo } = (await whole.send("SystemInfo.getProcessInfo")) as { processInfo: { type: string; id: number }[] }
  const heap = async () => (await devtools.send("Runtime.getHeapUsage")) as { usedSize: number; backingStorageSize?: number }
  const measure = async () => {
    const resident = (type: string) =>
      Math.max(
        ...processInfo
          .filter((process) => process.type === type)
          .map(({ id }) => Number(execFileSync("ps", ["-o", "rss=", "-p", String(id)]))),
        0,
      ) / 1024
    const { usedSize, backingStorageSize = 0 } = await heap()
    return [(usedSize + backingStorageSize) / MB, resident("renderer"), resident("browser")]
  }
  const before = await measure()
  let highest = before
  const started = performance.now()
  await page.getByRole("button", { name: "Send answers" }).click()
  const title = page.getByText("Thank you").waitFor({ timeout: 60_000 })
  let done = false
  void title.then(() => (done = true))
  while (!done) highest = (await measure()).map((now, at) => Math.max(now, highest[at]!))
  await title
  const { bytes } = await firm.answerBytes(sent.formId)
  const answer = await openAnswer({ formId: sent.formId, secret: sent.links[0]!.secret, keys: sent.keys, sealed: bytes })
  const show = (values: number[]) => ["script", "tab", "browser"].map((name, at) => `${name} ${values[at]!.toFixed(0)} MB`).join(", ")
  console.log(
    `${answer.files.length} file(s) of 25 MB in ${((performance.now() - started) / 1000).toFixed(1)} s. Before: ${show(before)}. Highest: ${show(highest)}`,
  )
  await page.context().close()
}

await browser.close()
for (const end of ends) await end()
