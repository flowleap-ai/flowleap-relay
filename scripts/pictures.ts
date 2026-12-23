// Pictures of the page in its states, for a person to look at: `node scripts/pictures.ts <folder>`. It uses a relay in this process.
/// <reference lib="dom" />
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import type { TestContext } from "node:test"
import { type BrowserContextOptions, chromium, type Page } from "playwright"
import { linkAddress } from "../src/crypto/index.ts"
import type { FormContent, Language } from "../src/form/index.ts"
import { FOUR, note } from "../tests/support/content.ts"
import { DAY, Person, testRelay } from "../tests/support/relay.ts"
import { wireTo } from "../tests/support/wire.ts"
import { LOGO, TEN_FILES, worst } from "../tests/support/worst.ts"

const folder = process.argv[2]
if (!folder) throw new Error("usage: node scripts/pictures.ts <folder>")
mkdirSync(folder, { recursive: true })

const ends: (() => unknown)[] = []
const context = { after: (end: () => unknown) => ends.unshift(end) } as unknown as TestContext
const relay = await testRelay(context)
const wire = await wireTo(context, relay.url)
const firm = relay.firm()
const browser = await chromium.launch()

const PHONE: BrowserContextOptions = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
const wide = (width: number): BrowserContextOptions => ({ viewport: { width, height: 900 } })
const usual = (language: Language = "en") => {
  const text =
    language === "de"
      ? "Sehr geehrte Frau Muster, vor unserer Erwiderung auf den Prüfungsbescheid benötigen wir drei Angaben von Ihnen."
      : "Dear Ms Sample, before we reply to the exam report, we need three things from you."
  const paper = note(text)
  return { ...paper, language, letterhead: { ...paper.letterhead, logo: LOGO }, blocks: [...paper.blocks, ...FOUR] }
}

async function picture(
  name: string,
  options: BrowserContextOptions,
  content: FormContent,
  act: (page: Page, send: Sent) => Promise<unknown>,
) {
  const sent = await firm.send({ content, names: ["Anna Sample", "Tom Sample"], writeTo: "Mara Muster" })
  const tab = await (await browser.newContext({ locale: "en-GB", timezoneId: "Europe/Berlin", ...options })).newPage()
  await tab.goto(linkAddress(wire.url, sent.formId, sent.links[0]!.secret))
  await tab.locator("h1").waitFor()
  await act(tab, sent)
  await tab.screenshot({ path: join(folder!, `${name}.png`), fullPage: true })
  await tab.context().close()
}
type Sent = Awaited<ReturnType<typeof firm.send>>

const nothing = async () => {}
async function fill(page: Page) {
  await page.getByRole("radio").nth(1).check()
  await page.locator("textarea").first().fill("Our competitor launched a similar gripper in March; the narrower set avoids it.")
  await page.locator("input[type=date]").fill("2024-09-12")
  await page
    .locator("input[type=file]")
    .setInputFiles({ name: "Power of attorney, signed.pdf", mimeType: "", buffer: Buffer.alloc(412_000) })
  await page.locator(".file").waitFor()
  await page.locator("h1").click()
}
const send = (page: Page) => page.locator(".send").click()
async function fillWorst(page: Page) {
  await send(page)
  await page.getByRole("checkbox").nth(1).check()
  await page.locator("input[type=file]").setInputFiles(TEN_FILES)
  await page.getByText("scan 9.pdf").waitFor()
}

for (const scheme of ["light", "dark"] as const) {
  const look = { colorScheme: scheme }
  await picture(`open-1440-${scheme}`, { ...wide(1440), ...look }, usual(), nothing)
  await picture(`filled-phone-${scheme}`, { ...PHONE, ...look }, usual(), fill)
  for (const [size, options] of [
    ["phone", PHONE],
    ["474", wide(474)],
    ["610", wide(610)],
    ["1440", wide(1440)],
  ] as const)
    await picture(`worst-${size}-${scheme}`, { ...options, ...look }, worst(scheme === "light" ? "de" : "en"), fillWorst)
}
await picture("filled-1440", wide(1440), usual(), fill)
await picture("open-phone-de", PHONE, usual("de"), nothing)
await picture("sans-no-logo-phone", PHONE, { ...usual(), letterhead: { ...usual().letterhead, font: "sans", logo: null } }, nothing)
await picture("sent-phone", PHONE, usual(), async (page) => {
  await fill(page)
  await send(page)
  await page.getByText("Answered on").waitFor()
})
await picture("sending-phone", PHONE, usual(), async (page) => {
  await fill(page)
  wire.pace(400_000)
  await send(page)
  await page.waitForFunction(() => document.querySelector("progress")!.value > 0.3)
  wire.pace(0)
})
await picture("lost-phone", PHONE, usual("de"), async (page) => {
  await fill(page)
  wire.down(true)
  await send(page)
  await page.getByText("Keine Verbindung").waitFor()
  wire.down(false)
})
await picture("other-1440", wide(1440), usual(), async (page, sent) => {
  await fill(page)
  await new Person(relay.url, sent, 1).answer({})
  await send(page)
  await page.getByText("already answered").waitFor()
})
await picture("ended-phone-de", { ...PHONE, locale: "de" }, usual("de"), async (page) => {
  relay.clock.now += 40 * DAY
  await page.reload()
  await page.getByText("nicht mehr gültig").waitFor()
})

await browser.close()
for (const end of ends) await end()
