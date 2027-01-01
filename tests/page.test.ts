/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
// The page of the person, in three browsers and against a real relay. Everything that a person does goes through the names that a screen
// reader says. One browser runs at a time.
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { after, before, describe, type TestContext, test } from "node:test"
import { type Browser, type BrowserContextOptions, chromium, firefox, type Page, webkit } from "playwright"
import { type Answer, linkAddress, openAnswer, openFile, toBase64url } from "../src/crypto/index.ts"
import type { Block, FormContent, Question } from "../src/form/index.ts"
import { collect, inParts } from "./support/bytes.ts"
import { CLAIMS, FOUR, note, pngHead, pngOf, POWER, question, REMARK, SHOWN } from "./support/content.ts"
import { PageCoverage } from "./support/coverage.ts"
import { dataFolder, DAY, type Firm, Person, type SentForm, type TestRelay, testRelay } from "./support/relay.ts"
import { TEN_FILES, worst } from "./support/worst.ts"
import { type Wire, wireTo } from "./support/wire.ts"

const PDF = { name: "Vollmacht größe.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF the signed power of attorney") }
const full = (change: Partial<FormContent> = {}) =>
  note("Dear Ms One, we need three things from you.", { blocks: [...note("A note.").blocks, ...FOUR], ...change })
const coverage = new PageCoverage()
/** The answers of `fill`, as the person can still read and copy them when the relay did not take them. */
const KEPT =
  /Your answers\s+You can copy them[^]*Pursue the narrower set[^]*Ein Wettbewerber größer als wir\.\nZeile 2[^]*12 September 2024[^]*Vollmacht größe\.pdf/

type Set = { relay: TestRelay; wire: Wire; firm: Firm; sent: SentForm }

async function setUp(t: TestContext, content: FormContent = full(), now = "2026-12-01T10:00:00.000Z"): Promise<Set> {
  const relay = await testRelay(t)
  relay.clock.now = Date.parse(now)
  const firm = relay.firm()
  return { relay, firm, wire: await wireTo(t, relay.url), sent: await firm.send({ content }) }
}

async function answerOf({ firm, sent }: Set, place = 0): Promise<Answer> {
  const { bytes } = await firm.answerBytes(sent.formId)
  return openAnswer({ formId: sent.formId, secret: sent.links[place]!.secret, keys: sent.keys, sealed: bytes })
}

const send = (page: Page) => page.getByRole("button", { name: "Send answers" }).click()
const title = (page: Page, words: string | RegExp) => page.getByRole("heading", { level: 1, name: words }).waitFor()
const isWarned = async (page: Page) => {
  const asked = page.waitForEvent("dialog", { timeout: 2000 }).then(
    async (dialog) => (await dialog.dismiss(), dialog.type()),
    () => "none",
  )
  await page.close({ runBeforeUnload: true })
  return asked
}

async function fill(page: Page): Promise<void> {
  await page.getByRole("radio", { name: "Pursue the narrower set" }).check()
  await page.getByRole("textbox", { name: "Anything we should know" }).fill("Ein Wettbewerber größer als wir.\nZeile 2")
  await page.getByLabel("When was the gripper first shown").fill("2024-09-12")
  await page.getByLabel("Please upload the signed power").setInputFiles(PDF)
  await page.getByRole("listitem").getByText(PDF.name).waitFor()
}

for (const engine of [chromium, webkit, firefox])
  describe(engine.name(), () => {
    let browser: Browser
    before(async () => {
      browser = await engine.launch()
    })
    after(() => browser.close())

    /** A tab on this address. An error in the page fails the test. */
    async function visit(
      t: TestContext,
      address: string,
      options: BrowserContextOptions & { prepare?: (page: Page) => Promise<unknown>; broken?: boolean } = {},
    ) {
      const { prepare, broken, ...rest } = options
      const context = await browser.newContext({ locale: "en-GB", timezoneId: "Europe/Berlin", ...rest })
      context.setDefaultTimeout(8000)
      const page = await context.newPage()
      const errors: string[] = []
      page.on("pageerror", (error) => errors.push(String(error)))
      if (engine === chromium) await page.coverage.startJSCoverage({ resetOnNavigation: false })
      t.after(async () => {
        if (engine === chromium && !page.isClosed()) coverage.add(await page.coverage.stopJSCoverage())
        await context.close()
        assert.equal(errors.length > 0, Boolean(broken), errors.join())
      })
      await prepare?.(page)
      await page.goto(address)
      return page
    }
    const open = (t: TestContext, { wire, sent }: Set, place = 0, options = {}) =>
      visit(t, linkAddress(wire.url, sent.formId, sent.links[place]!.secret), options)

    test("a person answers each kind of question, and only the firm can read it", async (t) => {
      const set = await setUp(t)
      const { wire, sent, firm } = set
      const page = await open(t, set)
      const said: string[] = []
      page.on("console", (message) => said.push(message.text()))
      await title(page, "Claims and power of attorney")
      assert.match(await page.locator("header").innerText(), /Example Patent Attorneys\s+Example Street 1 · 80331 München/)
      assert.match(await page.locator("main").innerText(), /from Person Zero · please answer by 31 December 2026 at 11:00/)
      await fill(page)
      assert.match(await page.locator("main").innerText(), /2 of 2 required answers given/)
      const texts = [await page.title(), await page.evaluate(() => document.documentElement.outerHTML)]
      await send(page)
      await title(page, "Thank you. Your answers were sent.")
      const thanks = await page.locator("main").innerText()
      assert.match(thanks, /Answered on 1 December 2026 at 11:00/)
      assert.doesNotMatch(thanks, /Wettbewerber/)

      const answer = await answerOf(set)
      const [entry] = answer.files
      assert.deepEqual(answer.values, {
        claims: ["b"],
        remark: "Ein Wettbewerber größer als wir.\nZeile 2",
        shown: "2024-09-12",
        power: [entry!.id],
      })
      assert.deepEqual([entry!.name, entry!.type, entry!.size], [PDF.name, PDF.mimeType, PDF.buffer.length])
      const { bytes } = await firm.file(sent.formId, entry!.id)
      const file = openFile({ formId: sent.formId, linkId: sent.links[0]!.id, entry: entry!, bytes: inParts(bytes, 1000) })
      assert.deepEqual(Buffer.from(await collect(file)), PDF.buffer)

      // The secret stays in the address of this one tab.
      const { secret } = sent.links[0]!
      const stored = await page.evaluate(async () => {
        const databases = (await indexedDB.databases?.()) ?? []
        return JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie, databases, history.state])
      })
      assert.equal(stored, '[{},{},"",[],null]')
      const places = { requests: wire.all(), page: texts.join(), after: thanks, console: said.join() }
      for (const [place, text] of Object.entries(places))
        for (const word of [secret, secret.slice(0, 20)]) assert.ok(!text.includes(word), place)
      for (const word of ["Wettbewerber", "Vollmacht", "2024-09-12", "narrower", "signed power"])
        assert.ok(!wire.all().includes(word), word)
      assert.ok(wire.all().includes(sent.formId), "the search finds the form id, which is in the path of the page")
      assert.ok(!/referer:/i.test(wire.all()))

      // The next person with this link did not send this answer, and the page cannot know who loads it.
      await page.reload()
      await title(page, "This form was already answered")
      const again = await page.locator("main").innerText()
      assert.match(again, /The answers were sent with this link on 1 December 2026 at 11:00\./)
      assert.match(again, /If that was not you, please tell the person who sent you the link\./)
      assert.doesNotMatch(again, /Thank you|Your answers were sent|were not sent/)
      const other = await open(t, set, 1)
      await title(other, "This form was already answered")
      assert.match(await other.locator("main").innerText(), /Answered by Person One on 1 December 2026 at 11:00\.\s+.*write to Person Zero/)
    })

    test("the search for the secret finds a page that sends its address", async (t) => {
      const set = await setUp(t)
      const page = await open(t, set)
      await title(page, "Claims")
      await page.evaluate(() => fetch(`/healthz?from=${encodeURIComponent(location.href)}`).then((reply) => reply.text()))
      assert.ok(set.wire.all().includes(set.sent.links[0]!.secret))
    })

    test("a missing answer, half a date and a long text stop the sending, and the focus goes there", async (t) => {
      const set = await setUp(t)
      const page = await open(t, set)
      await title(page, "Claims")
      await page.getByRole("textbox", { name: "Anything we should know" }).fill("x".repeat(5001))
      const date = page.getByLabel("When was the gripper first shown")
      await date.focus()
      await page.keyboard.type("12")
      await send(page)
      const problems = () => page.getByRole("alert").innerText()
      assert.equal(await problems(), "4 answers need a look.")
      assert.equal(await page.evaluate(() => (document.activeElement as HTMLInputElement).type), "radio")
      const main = await page.locator("main").innerText()
      for (const words of ["Please answer this question.", "Please use at most 5,000 characters.", "Please check this date."])
        assert.ok(main.includes(words), words)
      assert.equal(await date.getAttribute("aria-invalid"), "true")

      await page.getByRole("radio", { name: "Call me first" }).check()
      await page.getByRole("textbox", { name: "Anything we should know" }).fill("short")
      await date.fill("2024-09-12")
      await send(page)
      assert.equal(await problems(), "One answer needs a look.")
      assert.equal(await page.evaluate(() => (document.activeElement as HTMLInputElement).type), "file")
      assert.equal(set.wire.requests("POST").length, 0)
    })

    test("words that nobody can see do not answer a required question", async (t) => {
      const set = await setUp(t, note("Claims", { blocks: [question({ ...REMARK, required: true })] }))
      const page = await open(t, set)
      const box = page.getByRole("textbox", { name: "Anything we should know" })
      await box.fill("\u200b \u00ad")
      await send(page)
      assert.equal(await page.getByRole("alert").innerText(), "One answer needs a look.")
      assert.ok((await page.locator("main").innerText()).includes("Please answer this question."))
      assert.equal(set.wire.requests("POST").length, 0)
    })

    test("each text of the form stays a text", async (t) => {
      const evil = `<img src=x onerror="window.hacked=1"><script>window.hacked=1</script>"'><svg onload=window.hacked=1>`
      const hostile = (record: Question): Question => ({
        ...record,
        label: evil,
        ...(record.kind === "choice" ? { options: record.options.map(({ id }) => ({ id, label: evil })) } : {}),
      })
      const words = [
        { text: evil, bold: true, italic: true },
        { text: evil, link: `https://example.com/?${evil}` },
      ]
      const blocks: Block[] = [
        { type: "heading", level: 1, words },
        { type: "paragraph", words },
        { type: "list", ordered: true, items: [words] },
        { type: "list", ordered: false, items: [words] },
        ...[CLAIMS, REMARK, SHOWN, POWER].map((record) => question(hostile(record))),
      ]
      const set = await setUp(
        t,
        full({ title: evil, from: evil, blocks, letterhead: { name: evil, address: evil, font: "sans", logo: null } }),
      )
      const page = await open(t, set)
      await title(page, evil)
      await page.waitForTimeout(200)
      const seen = await page.evaluate(() => ({
        hacked: (window as any).hacked,
        made: document.querySelectorAll("main img, main script, main svg").length,
        links: [...document.querySelectorAll("a")].map((a) => [a.protocol, a.target, a.rel]),
      }))
      assert.deepEqual(seen, { hacked: undefined, made: 0, links: Array(4).fill(["https:", "_blank", "noopener noreferrer"]) })
      assert.equal((await page.locator("main").innerText()).split(evil).length - 1, 20)
    })

    test("the rules of the page stop a script, another origin and a frame", async (t) => {
      const set = await setUp(t)
      const page = await open(t, set)
      await title(page, "Claims")
      const seen = await page.evaluate(async (other) => {
        const script = document.createElement("script")
        try {
          script.textContent = "window.hacked = 1"
        } catch {}
        document.head.append(script)
        const hidden = document.createElement("div")
        let asText = "a string became elements"
        try {
          hidden.innerHTML = "<b>x</b>"
        } catch {
          asText = "refused"
        }
        const refused = await fetch(`${other}/healthz`, { mode: "no-cors" }).then(
          () => "sent",
          () => "refused",
        )
        // The rules do not hold for the code of the test itself, only for what it leaves for later.
        const evaluated = await new Promise((done) =>
          setTimeout(() => {
            try {
              done(new Function("return 'ran'")())
            } catch {
              done("refused")
            }
          }),
        )
        return { hacked: (window as any).hacked, refused, evaluated, asText, hasTypes: "trustedTypes" in window }
        // The relay without the wire is another origin.
      }, set.relay.url)
      assert.deepEqual([seen.hacked, seen.refused, seen.evaluated], [undefined, "refused", "refused"])
      if (seen.hasTypes) assert.equal(seen.asText, "refused")
      if (engine === chromium) assert.ok(seen.hasTypes)
      // A script in the text of the page itself, with the headers of the relay.
      const injected = await visit(t, `${set.wire.url}/f/injected`, {
        prepare: (tab) =>
          tab.route("**/f/injected", async (route) => {
            const reply = await route.fetch()
            const body = (await reply.text()).replace("</head>", "<script>window.hacked = 1</script></head>")
            await route.fulfill({ response: reply, body })
          }),
      })
      await title(injected, "This link is not complete")
      assert.match(await injected.content(), /window\.hacked = 1/)
      assert.equal(await injected.evaluate(() => (window as any).hacked), undefined)

      // A page that starts in a frame loads its scripts. The two pages before show that this count works.
      const starts = () => set.wire.requests("GET /src/page/main.js").length
      assert.equal(starts(), 2)
      await page.route("**/outer", (route) => route.fulfill({ contentType: "text/html", body: `<iframe src="/f/x"></iframe>` }))
      await page.goto(`${set.wire.url}/outer`, { waitUntil: "commit" })
      while (!set.wire.requests("GET /f/x").length) await page.waitForTimeout(50)
      await page.waitForTimeout(300)
      assert.equal(starts(), 2)
    })

    test("a changed form does not open", async (t) => {
      const set = await setUp(t)
      const page = await open(t, set, 0, {
        prepare: (tab: Page) =>
          tab.route("**/v1/link/form", async (route) => {
            const reply = await route.fetch()
            const body = await reply.body()
            body[500]! ^= 1
            await route.fulfill({ response: reply, body })
          }),
      })
      await title(page, "This form cannot be opened")
      assert.doesNotMatch(await page.locator("main").innerText(), /gripper/)
    })

    test("two persons send at the same time: one answer is kept, and the other person hears it", async (t) => {
      const set = await setUp(t)
      const pages = [await open(t, set, 0), await open(t, set, 1)]
      for (const page of pages) await fill(page)
      await Promise.all(pages.map(send))
      const titles = await Promise.all(
        pages.map(async (page) => (await title(page, /already answered|Thank you/), page.locator("h1").innerText())),
      )
      const winner = titles.findIndex((words) => words.startsWith("Thank you"))
      assert.ok(titles[1 - winner]!.includes("already answered"), titles.join())
      const lost = await pages[1 - winner]!.locator("main").innerText()
      assert.match(lost, new RegExp(`Answered by Person ${["One", "Two"][winner]} on`))
      assert.match(lost, /Your own answers were not sent/)
      assert.match(lost, /Example Patent Attorneys/)
      assert.match(lost, KEPT)
      assert.equal(await isWarned(pages[1 - winner]!), "beforeunload")
      assert.equal((await answerOf(set, winner)).files.length, 1)
    })

    test("a connection that is lost in an upload and at the answer: the same bytes go again", async (t) => {
      const set = await setUp(t)
      const { wire } = set
      const page = await open(t, set)
      await title(page, "Claims")
      await fill(page)
      const big = { name: "scan.tif", mimeType: "", buffer: Buffer.alloc(3_000_000, 7) }
      await page.getByLabel("Please upload the signed power").setInputFiles(big)
      await page.getByText("scan.tif").waitFor()
      wire.cutUploads(2, 1_000_000)
      wire.loseReplies(2)
      await send(page)
      await page.getByText("No connection. This page tries again by itself.").waitFor()
      await page.getByText("Thank you").waitFor({ timeout: 20_000 })
      const uploads = wire.requests("PUT").filter(({ body }) => body.length > 100_000)
      assert.ok(uploads.length >= 3, `${uploads.length}`)
      const whole = uploads.reduce((longest, upload) => (upload.body.length > longest.body.length ? upload : longest))
      for (const { path, body } of uploads) {
        assert.equal(path, whole.path)
        assert.ok(body.equals(whole.body.subarray(0, body.length)))
      }
      const answers = wire.requests("POST")
      assert.ok(answers.length >= 3, `${answers.length}`)
      for (const { body } of answers) assert.ok(body.equals(answers[0]!.body))
      assert.equal((await answerOf(set)).files.length, 2)
    })

    test("a cancelled upload gives the form back, and the next try goes on", async (t) => {
      const set = await setUp(t)
      const { wire, firm, sent } = set
      const page = await open(t, set)
      await title(page, "Claims")
      await fill(page)
      await page
        .getByLabel("Please upload the signed power")
        .setInputFiles({ name: "scan.tif", mimeType: "", buffer: Buffer.alloc(2_000_000, 7) })
      await page.getByText("scan.tif").waitFor()
      wire.pace(1_000_000)
      await send(page)
      await page.getByText("Sending file 2 of 2: scan.tif").waitFor()
      await page.waitForFunction(() => document.querySelector("progress")!.value > 0.05)
      await page.getByRole("button", { name: "Cancel" }).click()
      wire.pace(0)
      assert.equal(await page.getByRole("textbox", { name: "Anything" }).inputValue(), "Ein Wettbewerber größer als wir.\nZeile 2")
      assert.equal(await page.getByRole("alert").innerText(), "")
      assert.equal((await firm.waiting()).length, 0)
      const first = () => wire.requests("PUT").filter(({ body }) => body.length < 1000)
      assert.equal(first().length, 1)
      await page.getByRole("button", { name: "Remove scan.tif" }).click()
      await send(page)
      await title(page, "Thank you")
      assert.equal(first().length, 1, "the relay had this file already")
      assert.equal((await answerOf(set)).files.length, 1)
      assert.equal(sent.links.length, 2)
    })

    test("a file that the person takes away after a cancelled try leaves the relay", async (t) => {
      const set = await setUp(t)
      const page = await open(t, set)
      await title(page, "Claims")
      await fill(page)
      const more = [
        { ...PDF, name: "second.pdf" },
        { name: "scan.tif", mimeType: "", buffer: Buffer.alloc(2_000_000, 7) },
      ]
      await page.getByLabel("Please upload the signed power").setInputFiles(more)
      await page.getByText("scan.tif").waitFor()
      set.wire.pace(500_000)
      await send(page)
      await page.getByText("Sending file 3 of 3").waitFor()
      await page.getByRole("button", { name: "Cancel" }).click()
      const removed = page.waitForResponse((reply) => reply.request().method() === "DELETE")
      await page.getByRole("button", { name: `Remove ${PDF.name}` }).click()
      assert.equal((await removed).status(), 204)
      // When this call is lost, the relay deletes the upload after a day. The person hears nothing.
      await page.route("**/link/files/*", (route) => route.abort())
      const failed = page.waitForEvent("requestfailed")
      await page.getByRole("button", { name: "Remove second.pdf" }).click()
      await failed
      assert.equal(await page.getByRole("alert").innerText(), "")
    })

    test("an upload that the relay lost is sent again", async (t) => {
      const set = await setUp(t)
      let lost = 0
      const page = await open(t, set, 0, {
        prepare: (tab: Page) =>
          tab.route("**/v1/link/answer", async (route) => {
            const [id] = route.request().postDataJSON().files
            if (!lost++) await new Person(set.relay.url, set.sent, 0).call("DELETE", `/files/${id}`)
            await route.continue()
          }),
      })
      await title(page, "Claims")
      await fill(page)
      await send(page)
      await title(page, "Thank you")
      assert.equal(lost, 2)
      assert.equal((await answerOf(set)).files.length, 1)
    })

    test("each other state of a link says what to do", async (t) => {
      const set = await setUp(t)
      const { firm, sent, wire, relay } = set
      const late = await open(t, set, 0)
      await fill(late)
      const base = linkAddress(wire.url, sent.formId, sent.links[0]!.secret)
      for (const cut of [base.slice(0, -1), base.split("#")[0]!, `${wire.url}/f/`, `${wire.url}/f/abc#v1.x`])
        await title(await visit(t, cut), "This link is not complete")
      const wrong = linkAddress(
        wire.url,
        sent.formId,
        sent.links[0]!.secret.replace(/^./, (letter) => (letter === "A" ? "B" : "A")),
      )
      await title(await visit(t, wrong), "This form does not exist")
      await firm.call("DELETE", `/forms/${sent.formId}/links/${sent.links[1]!.id}`)
      await title(await open(t, set, 1), "This link no longer works")
      const nobody = { ...set, sent: await firm.send({ content: full(), writeTo: "" }) }
      await new Person(relay.url, nobody.sent, 0).answer({})
      const answered = await open(t, nobody, 1)
      await title(answered, "This form was already answered")
      assert.doesNotMatch(await answered.locator("main").innerText(), /write to/)
      relay.clock.now += 31 * DAY
      await send(late)
      await title(late, "This link no longer works")
      assert.match(await late.locator("main").innerText(), /Your own answers were not sent/)
      assert.match(await late.locator("main").innerText(), KEPT)
      assert.equal(await isWarned(late), "beforeunload")
    })

    test("with no connection the page waits, and goes on by itself or with the button", async (t) => {
      const set = await setUp(t)
      for (const helped of [true, false]) {
        let lost = 0
        const page = await open(t, set, 0, {
          prepare: (tab: Page) => tab.route("**/v1/link", (route) => (lost++ < (helped ? 1 : 2) ? route.abort() : route.continue())),
        })
        await title(page, "No connection")
        if (helped) await page.getByRole("button", { name: "Try again" }).click()
        await title(page, "Claims")
      }
    })

    test("a network that answers in place of the relay, and one that says nothing, are no connection", async (t) => {
      const set = await setUp(t)
      const hotel = await open(t, set, 0, {
        prepare: (tab: Page) => tab.route("**/v1/link", (route) => route.fulfill({ contentType: "text/html", body: "<h1>Welcome</h1>" })),
      })
      await title(hotel, "No connection")
      let asked = 0
      const silent = await open(t, set, 0, {
        prepare: async (tab: Page) => {
          await tab.clock.install()
          await tab.route("**/v1/link", () => void asked++)
        },
      })
      while (!asked) await silent.waitForTimeout(20)
      await silent.clock.fastForward(25_000)
      assert.equal(await silent.getByRole("heading").count(), 0)
      await silent.clock.fastForward(6000)
      await title(silent, "No connection")
    })

    test("a form that closes while it loads says so", async (t) => {
      const set = await setUp(t)
      const page = await open(t, set, 0, {
        prepare: (tab: Page) =>
          tab.route("**/v1/link/form", async (route) => {
            await set.firm.call("DELETE", `/forms/${set.sent.formId}`)
            await route.continue()
          }),
      })
      await title(page, "This link no longer works")
    })

    test("a file that changed after the choice is not sent", async (t) => {
      const set = await setUp(t)
      const page = await open(t, set)
      await title(page, "Claims")
      await fill(page)
      const path = join(dataFolder(t), "scan.pdf")
      writeFileSync(path, "a".repeat(100_000))
      await page.getByLabel("Please upload the signed power").setInputFiles(path)
      await page.getByText("scan.pdf").waitFor()
      // Safari sees a change by the second of its time.
      await page.waitForTimeout(1100)
      writeFileSync(path, "b")
      await send(page)
      await page.getByText("scan.pdf is empty or cannot be read. Please choose it again.").waitFor()
      assert.equal(set.wire.requests("POST").length, 0)
      await page.getByRole("button", { name: "Remove scan.pdf" }).click()
      await send(page)
      await title(page, "Thank you")
    })

    test("a file that became empty is not sent, and a progress that is no number does no harm", async (t) => {
      const set = await setUp(t, full({ blocks: [question(POWER)] }))
      const page = await open(t, set, 0, {
        // WebKit gave such a progress once.
        prepare: (tab: Page) =>
          tab.addInitScript(() => Object.defineProperty(ProgressEvent.prototype, "loaded", { get: () => Number.NaN })),
      })
      await page.getByLabel("Please upload the signed power").setInputFiles(PDF)
      await page.getByRole("listitem").getByText(PDF.name).waitFor()
      const size = await page.evaluateHandle(() => {
        const size = Object.getOwnPropertyDescriptor(Blob.prototype, "size")!
        Object.defineProperty(Blob.prototype, "size", { configurable: true, get: () => 0 })
        return size
      })
      await send(page)
      await page.getByText(`${PDF.name} is empty or cannot be read. Please choose it again.`).waitFor()
      assert.equal(set.wire.requests("P").length, 0)
      await page.evaluate((size) => Object.defineProperty(Blob.prototype, "size", size), size)
      await send(page)
      await title(page, "Thank you")
    })

    test("a refused file, a relay with a fault and a relay that is full keep the answers in the page", async (t) => {
      const set = await setUp(t, full({ blocks: [question(REMARK), question(POWER)] }))
      const page = await open(t, set)
      await title(page, "Claims")
      await page.locator("textarea").fill("my words")
      await page.getByLabel("Please upload the signed power").setInputFiles(PDF)
      await page.getByText(PDF.name).waitFor()
      const refuseOnce = (path: string, status: number, body: string, headers = {}) =>
        page.route(path, (route) => route.fulfill({ status, body, headers }), { times: 1 })

      await refuseOnce("**/link/files/*", 413, "<h1>413 Request Entity Too Large</h1>")
      await send(page)
      await page.getByText("A file is too large for this service.").waitFor()
      await refuseOnce("**/link/answer", 400, '{"error":"invalid"}')
      await send(page)
      await page.getByText("Your answers could not be sent. Please try again.").waitFor()
      await refuseOnce("**/link/answer", 400, "<h1>Bad request</h1>")
      await send(page)
      await page.getByText("Your answers could not be sent. Please try again.").waitFor()
      assert.equal(await page.getByRole("textbox").inputValue(), "my words")

      await refuseOnce("**/link/answer", 503, '{"error":"relay_full"}')
      await refuseOnce("**/link/files/*", 429, '{"error":"too_many_requests"}', { "retry-after": "1" })
      await send(page)
      await title(page, "Thank you")
      assert.deepEqual((await answerOf(set)).values.remark, "my words")
    })

    test("a relay that always loses the files does not keep the page busy without end", async (t) => {
      const set = await setUp(t, full({ blocks: [question(POWER)] }))
      let tries = 0
      const page = await open(t, set, 0, {
        prepare: (tab: Page) =>
          tab.route("**/link/answer", (route) => (tries++, route.fulfill({ status: 409, body: '{"error":"file_missing"}' }))),
      })
      await page.getByLabel("Please upload the signed power").setInputFiles(PDF)
      await page.getByText(PDF.name).waitFor()
      await send(page)
      await page.getByText("The service has no room for these files at the moment.").waitFor()
      assert.equal(tries, 3)
    })

    test("a person can cancel while there is no connection, and an upload that is silent starts again", async (t) => {
      const set = await setUp(t, full({ blocks: [question(POWER)] }))
      const page = await open(t, set, 0, { prepare: (tab: Page) => tab.clock.install() })
      await page.getByLabel("Please upload the signed power").setInputFiles(PDF)
      await page.getByText(PDF.name).waitFor()
      await page.route("**/link/files/*", (route) => route.abort())
      await send(page)
      await page.getByText("No connection. This page tries again by itself.").waitFor()
      await page.getByRole("button", { name: "Cancel" }).click()
      await page.getByRole("button", { name: "Send answers" }).waitFor()

      await page.unroute("**/link/files/*")
      let silent = 0
      await page.route("**/link/files/*", () => void silent++, { times: 1 })
      await send(page)
      while (!silent) await page.waitForTimeout(20)
      await page.clock.fastForward(91_000)
      await page.getByText("No connection. This page tries again by itself.").waitFor()
      await page.clock.fastForward(2000)
      await title(page, "Thank you")
    })

    test("a form with no answer at all does not leave the page", async (t) => {
      const set = await setUp(t, full({ blocks: [question(REMARK), question({ ...POWER, required: false })] }))
      const page = await open(t, set)
      await send(page)
      await page.getByText("There is no answer yet. Please answer at least one question.").waitFor()
      await page.getByRole("textbox", { name: "Anything we should know" }).fill("Nothing")
      await send(page)
      await page.getByRole("button", { name: "Send anyway" }).click()
      await title(page, "Thank you")
      assert.deepEqual((await answerOf(set)).values, { remark: "Nothing", power: null })
    })

    test("the page asks before it sends a form with a question that has no answer", async (t) => {
      const set = await setUp(t, full({ blocks: [question(REMARK), question(SHOWN)] }))
      const page = await open(t, set)
      await page.getByRole("textbox", { name: "Anything we should know" }).fill("Nothing")
      await send(page)
      await page.getByText("1 question has no answer.").waitFor()
      await page.getByRole("button", { name: "Go back" }).click()
      await page.getByLabel("When was the gripper first shown").fill("2024-09-12")
      await send(page)
      await title(page, "Thank you")
      assert.deepEqual((await answerOf(set)).values, { remark: "Nothing", shown: "2024-09-12" })
    })

    test("an answer with words that nobody can see is no answer, also in a question that needs none", async (t) => {
      const set = await setUp(t, full({ blocks: [question(REMARK)] }))
      const page = await open(t, set)
      await page.getByRole("textbox", { name: "Anything we should know" }).fill("\u200b \u00ad")
      await send(page)
      assert.equal(await page.getByRole("alert").innerText(), "There is no answer yet. Please answer at least one question.")
      assert.equal(await page.evaluate(() => document.activeElement!.tagName), "TEXTAREA")
      assert.equal(set.wire.requests("POST").length, 0)
    })

    test("the page names the missing answers after the required ones, on a phone in each language", async (t) => {
      const cases = [
        [
          "en",
          "Send answers",
          "2 questions have no answer.\nAfter you send, you cannot change your answers.\nGo back\nSend anyway",
          "1 question has no answer.",
        ],
        [
          "de",
          "Antworten senden",
          "2 Fragen haben keine Antwort.\nNach dem Senden können Sie Ihre Antworten nicht mehr ändern.\nZurück\nTrotzdem senden",
          "1 Frage hat keine Antwort.",
        ],
        [
          "fr",
          "Envoyer les réponses",
          "2 questions sont sans réponse.\nAprès l’envoi, vous ne pourrez plus modifier vos réponses.\nRevenir\nEnvoyer quand même",
          "1 question est sans réponse.",
        ],
      ] as const
      for (const [language, label, words, one] of cases) {
        const blocks = [question({ ...REMARK, required: true }), question(SHOWN), question({ ...POWER, required: false })]
        const set = await setUp(t, full({ language, blocks }))
        const page = await open(t, set, 0, { viewport: { width: 320, height: 640 } })
        const ask = page
          .getByRole("group")
          .filter({ hasText: words.split("\n")[0]! })
          .last()
        const act = page.getByRole("button", { name: label })
        await act.click()
        assert.equal(await ask.count(), 0)
        await page.locator("textarea").fill("x")
        await act.click()
        assert.equal((await ask.innerText()).replaceAll(/\n+/g, "\n"), words)
        assert.ok(await ask.evaluate((node) => node === document.activeElement))
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
        // A change makes the count old, so the page asks again.
        await page.locator("textarea").fill("y")
        await act.waitFor()
        assert.equal(await ask.count(), 0)
        await page.locator("input[type=date]").fill("2024-09-12")
        await act.click()
        await page.getByText(one).waitFor()
        assert.equal(set.wire.requests("POST").length, 0)
      }
    })

    test("a form with no required question, no person and no file can be sent with one answer", async (t) => {
      const logo = { type: "image/png" as const, data: toBase64url(pngHead(10, 10)) }
      const set = await setUp(
        t,
        full({
          from: "",
          letterhead: { ...note("").letterhead, logo },
          blocks: [question(REMARK), question({ ...POWER, required: false })],
        }),
      )
      const page = await open(t, set)
      await title(page, "Claims")
      assert.doesNotMatch(await page.locator("main").innerText(), /from |required answers/)
      // The picture has only a head, so it is no picture.
      await page.locator("header img").waitFor({ state: "detached" })
      await page.getByRole("textbox", { name: "Anything we should know" }).fill("Nothing")
      await send(page)
      await page.getByRole("button", { name: "Send anyway" }).click()
      await title(page, "Thank you")
      assert.deepEqual(await answerOf(set), { values: { remark: "Nothing", power: null }, files: [] })
    })

    test("the longest words fit at each width, also for a large zoom, and a finger finds each target", async (t) => {
      const set = await setUp(t, worst("de"))
      const page = await open(t, set)
      await title(page, /Rückfrage/)
      await page.locator("input[type=file]").setInputFiles(TEN_FILES)
      await page.getByText("scan 9.pdf").waitFor()
      const measures = () =>
        page.evaluate(() => {
          const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect()
          const wide = [...document.querySelectorAll("main *")].filter((part) => part.getBoundingClientRect().right > innerWidth + 0.5)
          const label = getComputedStyle(document.querySelector(".label")!)
          return {
            wide: wide.map((part) => part.className),
            scrolls: document.documentElement.scrollWidth > innerWidth,
            column: [box(".form").left, box(".form").width],
            label: [label.fontSize, label.fontWeight, label.lineHeight].join(),
            field: box("input.field").height,
            option: Math.min(...[...document.querySelectorAll(".option")].map((option) => option.getBoundingClientRect().height)),
            send: [box(".send").width, box(".send").height],
            labelToField: box("textarea").top - document.querySelector("label[for]")!.getBoundingClientRect().bottom,
            remove: box(".remove").height,
          }
        })
      for (const width of [320, 390, 474, 610, 720, 1440]) {
        await page.setViewportSize({ width, height: 800 })
        const seen = await measures()
        assert.deepEqual([seen.wide, seen.scrolls], [[], false], `${width} px`)
        const small = width <= 758
        const column = Math.min(700, width - 50)
        assert.deepEqual([seen.column[1], seen.column[0]], [column, (width - column) / 2], `${width} px`)
        assert.equal(seen.label, `${small ? 18 : 20}px,600,25px`)
        assert.deepEqual([seen.field, seen.labelToField], [36, 12])
        assert.ok(seen.option >= (small ? 48 : 30), `${seen.option}`)
        assert.equal(seen.send[1], small ? 48 : 36)
        assert.equal(seen.send[0] === column, small)
        assert.ok(seen.remove >= 44)
      }
    })

    test("files can be dropped, and what is no file is refused", async (t) => {
      const set = await setUp(t, full({ fileBytes: 300 * 1024 * 1024 }))
      const page = await open(t, set)
      const zone = page.getByText("Choose files, or drop them here")
      const drop = async (megabytes: number, name: string) => {
        const dataTransfer = await page.evaluateHandle(
          ([megabytes, name]) => {
            const moved = new DataTransfer()
            const part = new Blob([new Uint8Array(1024 * 1024)])
            moved.items.add(new File(Array(megabytes).fill(part), name))
            return moved
          },
          [megabytes, name] as const,
        )
        await zone.dispatchEvent("dragover", { dataTransfer })
        assert.notEqual(await zone.getAttribute("data-over"), null)
        await zone.dispatchEvent("drop", { dataTransfer })
        assert.equal(await zone.getAttribute("data-over"), null)
      }
      await drop(1, "scan.pdf")
      await page.getByRole("listitem").getByText("scan.pdf").waitFor()
      await drop(250, "film.mov")
      await page.getByText("All files together are too large.").waitFor()
      // A browser gives a folder as a file that it cannot read.
      await page.evaluate(() => {
        Blob.prototype.arrayBuffer = () => Promise.reject(new DOMException("", "NotReadableError"))
      })
      await drop(1, "a folder")
      await page.getByText("a folder is empty or cannot be read.").waitFor()
      assert.equal(await page.getByRole("listitem").count(), 1)
    })

    test("the logo shows", async (t) => {
      const logo = { type: "image/png" as const, data: toBase64url(pngOf(120, 40, [31, 58, 95])) }
      const set = await setUp(t, full({ letterhead: { ...note("").letterhead, logo } }))
      const page = await open(t, set)
      await page.waitForFunction(() => document.querySelector("img")?.naturalWidth === 120)
      assert.equal((await page.locator("header img").boundingBox())!.height, 40)
    })

    test("when the firm is gone at the sending, and the connection too, the page still says what is true", async (t) => {
      const set = await setUp(t)
      const pages = [await open(t, set, 0), await open(t, set, 1)]
      for (const page of pages) await fill(page)
      await new Person(set.relay.url, set.sent, 0).answer({})
      let lost = 0
      await pages[1]!.route("**/v1/link", (route) => (lost++ ? route.continue() : route.abort()))
      await send(pages[1]!)
      await title(pages[1]!, "No connection")
      assert.match(await pages[1]!.locator("main").innerText(), /Example Patent Attorneys/)
      await title(pages[1]!, "This form was already answered")

      const gone = await setUp(t)
      const page = await open(t, gone)
      await fill(page)
      gone.relay.store.endCredential(gone.relay.store.credentials()[0]!.id, { deleteAnswers: true })
      await send(page)
      await title(page, "This form does not exist")
      const deleted = await page.locator("main").innerText()
      assert.match(deleted, /Example Patent Attorneys/)
      assert.match(deleted, /Your own answers were not sent/)
      assert.match(deleted, KEPT)
    })

    test("each word of each language uses all that it is given", async (t) => {
      const set = await setUp(t)
      const page = await open(t, set)
      await title(page, "Claims")
      const wrong = await page.evaluate(async () => {
        const module = "/src/page/words.js"
        const page: typeof import("../src/page/words.ts") = await import(module)
        const wrong: string[] = []
        // A name can start with any letter or article: "de Anna", "le cabinet Cabinet Dupont".
        const before = { en: /\b(the|firm) «X»/i, de: /\b(nur|die|der|kanzlei) «X»/i, fr: /\b(de|du|le|la|à|au|que|cabinet) «X»/i }
        const dates = ["until", "sentOn", "sameLinkOn"]
        for (const language of ["en", "de", "fr"] as const) {
          page.speak(language)
          if (page.words.problems(1).includes("7")) wrong.push(language)
          for (const [name, word] of Object.entries(page.words)) {
            const given = typeof word === "function" ? ["7", "8", "«X»"].slice(0, word.length) : []
            const text = typeof word === "function" ? (word as (...all: string[]) => string)(...given) : word
            if (!text || given.some((part) => !text.includes(part))) wrong.push(`${language} ${name}`)
            if (
              typeof word === "function" &&
              !dates.includes(name) &&
              before[language].test((word as (...all: string[]) => string)("«X»", "7", "«X»"))
            )
              wrong.push(`${language} ${name}: a word before the name`)
          }
        }
        return wrong
      })
      assert.deepEqual(wrong, [])
    })

    test("two end dates that differ: the page sends nothing", async (t) => {
      const set = await setUp(t, full({ from: "" }))
      const page = await open(t, set, 0, {
        prepare: (tab: Page) =>
          tab.route("**/v1/link", async (route) => {
            const reply = await route.fetch()
            await route.fulfill({ response: reply, json: { ...(await reply.json()), endsAt: "2027-05-01T10:00:00.000Z" } })
          }),
      })
      await title(page, "This form cannot be answered")
      assert.match(await page.locator("main").innerText(), /tell Example Patent Attorneys/)
      assert.equal(await page.getByRole("button").count(), 0)
      assert.equal(set.wire.requests("P").length, 0)
    })

    test("a wrong file is refused at the choice", async (t) => {
      const set = await setUp(t, full({ fileBytes: 1024 * 1024 }))
      const page = await open(t, set)
      const input = page.getByLabel("Please upload the signed power")
      await input.setInputFiles([
        { name: "big.pdf", mimeType: "", buffer: Buffer.alloc(1024 * 1024 + 1) },
        { name: "empty.pdf", mimeType: "", buffer: Buffer.alloc(0) },
        { name: "good.pdf", mimeType: "", buffer: Buffer.alloc(1024 * 1024) },
      ])
      await page.getByText("big.pdf is larger than 1 MB. empty.pdf is empty or cannot be read.").waitFor()
      assert.equal(await page.getByRole("listitem").count(), 1)
      const many = Array.from({ length: 20 }, (_, at) => ({ name: `${at}.pdf`, mimeType: "", buffer: Buffer.from("x") }))
      await input.setInputFiles(many)
      await page.getByText("You can send at most 20 files.").waitFor()
      assert.equal(await page.getByRole("listitem").count(), 20)
    })

    test("the page warns before answers are lost, and only then", async (t) => {
      const set = await setUp(t)
      const empty = await open(t, set)
      await title(empty, "Claims")
      await empty.getByRole("radio", { name: "Call me first" }).focus()
      assert.equal(await isWarned(empty), "none")
      const page = await open(t, set)
      await page.getByRole("textbox", { name: "Anything" }).click()
      await page.keyboard.type("A long answer")
      assert.equal(await isWarned(page), "beforeunload")
    })

    test("another link in the same tab opens that link", async (t) => {
      const set = await setUp(t)
      const page = await open(t, set)
      await title(page, "Claims")
      await new Person(set.relay.url, set.sent, 0).answer({})
      await page.goto(linkAddress(set.wire.url, set.sent.formId, set.sent.links[1]!.secret))
      await title(page, "This form was already answered")
    })

    test("a person can do all with the keyboard", async (t) => {
      const set = await setUp(
        t,
        full({
          blocks: [question({ ...CLAIMS, required: false } as Question), question({ ...CLAIMS, id: "more", multiple: true } as Question)],
        }),
      )
      const page = await open(t, set)
      await title(page, "Claims")
      await page.getByRole("radio", { name: "Keep claims" }).focus()
      await page.keyboard.press("ArrowDown")
      assert.ok(await page.getByRole("radio", { name: "Pursue the narrower" }).isChecked())
      await page.getByRole("button", { name: "Clear the choice" }).press("Enter")
      assert.equal(await page.getByRole("radio", { checked: true }).count(), 0)
      await page.getByRole("checkbox", { name: "Keep claims" }).press("Space")
      await page.getByRole("checkbox", { name: "Call me first" }).press("Space")
      await page.getByRole("button", { name: "Send answers" }).press("Enter")
      await page.getByText("1 question has no answer.").waitFor()
      // The focus is on the question of the page, so the next stops are its two buttons. Safari on a Mac goes to a button only with Option.
      const nextStop = engine === webkit && process.platform === "darwin" ? "Alt+Tab" : "Tab"
      await page.keyboard.press(nextStop)
      await page.keyboard.press("Enter")
      assert.equal(await page.evaluate(() => (document.activeElement as HTMLInputElement).type), "radio")
      await page.getByRole("button", { name: "Send answers" }).press("Enter")
      await page.keyboard.press(nextStop)
      await page.keyboard.press(nextStop)
      await page.keyboard.press("Enter")
      await title(page, "Thank you")
      assert.ok(await page.evaluate(() => document.activeElement!.tagName === "H1"))
      assert.deepEqual((await answerOf(set)).values, { claims: null, more: ["a", "c"] })
    })

    test("the words of the page follow the form, and before it the browser", async (t) => {
      const cases = [
        ["de", "Antworten senden", "bitte bis zum 31. Dezember 2026 antworten", "Dieser Link ist nicht vollständig"],
        ["fr", "Envoyer les réponses", "merci de répondre au plus tard le 31 décembre 2026", "Ce lien n’est pas complet"],
      ] as const
      for (const [language, button, until, cut] of cases) {
        const set = await setUp(t, full({ language }), "2026-12-01T22:59:59.999Z")
        const page = await open(t, set)
        await page.getByRole("button", { name: button }).click()
        assert.ok((await page.locator("main").innerText()).includes(until))
        assert.equal(await page.locator("html").getAttribute("lang"), language)
        await title(await visit(t, `${set.wire.url}/f/x`, { locale: language }), cut)
      }
    })

    test("the first day of a month in French", async (t) => {
      const set = await setUp(t, full({ language: "fr" }), "2026-12-02T10:00:00.000Z")
      const page = await open(t, set)
      assert.match(
        await page.locator(".about").innerText(),
        /envoyé par Person Zero · merci de répondre au plus tard le 1er janvier 2027 à 11:00/,
      )
    })

    test("a browser that is too old, and a page that did not arrive, say so", async (t) => {
      const set = await setUp(t)
      const old = { prepare: (tab: Page) => tab.addInitScript("delete AbortSignal.prototype.throwIfAborted") }
      await (await open(t, set, 0, old)).getByText("This browser cannot open the form.").waitFor()
      const broken = {
        locale: "de",
        broken: true,
        prepare: (tab: Page) => tab.route("**/src/page/send.js", (route) => route.fulfill({ contentType: "text/javascript", body: "a b" })),
      }
      await (await open(t, set, 0, broken)).getByText("Dieser Browser kann das Formular nicht öffnen.").waitFor()
      const cut = { prepare: (tab: Page) => tab.route("**/src/page/send.js", (route) => route.abort()) }
      await (await open(t, set, 0, cut)).getByText("There is no connection. Please load this page again.").waitFor()
    })

    test("one link in two tabs: only the tab whose bytes the relay took says thank you", async (t) => {
      const set = await setUp(t)
      const pages = [await open(t, set), await open(t, set)]
      for (const [at, page] of pages.entries()) {
        await fill(page)
        await page.getByRole("textbox", { name: "Anything" }).fill(["FIRST", "SECOND"][at]!)
      }
      await send(pages[0]!)
      await title(pages[0]!, "Thank you")
      await send(pages[1]!)
      await title(pages[1]!, "This form was already answered")
      const lost = await pages[1]!.locator("main").innerText()
      assert.match(lost, /The answers were sent with this link on 1 December 2026 at 11:00\./)
      assert.match(lost, /Your own answers were not sent\.[^]*write to Person Zero[^]*SECOND/)
      assert.doesNotMatch(lost, /Thank you/)
      assert.equal((await answerOf(set)).values.remark, "FIRST")
    })

    test("a refusal of a form with no person names nobody, and the answers stay", async (t) => {
      const set = await setUp(t, full({ from: "", blocks: [question(REMARK)] }))
      const page = await open(t, set)
      await title(page, "Claims")
      await new Person(set.relay.url, set.sent, 0).answer({})
      // Nothing is lost yet, so the browser does not hold the person. Not with isWarned: it closes the tab, and the count of the code that ran goes with it.
      const isFree = () => page.evaluate(() => dispatchEvent(new Event("beforeunload", { cancelable: true })))
      assert.ok(await isFree())
      await page.getByRole("textbox", { name: "Anything we should know" }).fill("Nothing")
      await send(page)
      await title(page, "This form was already answered")
      const words = await page.locator("main").innerText()
      assert.match(words, /Your own answers were not sent/)
      assert.match(words, /You can copy/)
      assert.doesNotMatch(words, /write to/)
      assert.ok(!(await isFree()))
    })

    test("a word of success needs the reply of the relay itself", async (t) => {
      const set = await setUp(t, full({ blocks: [question(REMARK)] }))
      const page = await open(t, set)
      await title(page, "Claims")
      let asked = 0
      const strange = [{}, { state: "answered", by: "other", answeredAt: "2026-12-01T10:00:00.000Z" }]
      await page.route("**/link/answer", (route) => {
        const json = strange[asked++]
        return json ? route.fulfill({ json }) : route.continue()
      })
      await page.getByRole("textbox", { name: "Anything we should know" }).fill("Nothing")
      await send(page)
      await title(page, "Thank you")
      assert.equal(asked, 3)
      assert.deepEqual((await answerOf(set)).values, { remark: "Nothing" })
    })

    test("a file shows at once, and the sending waits until it is read", async (t) => {
      const set = await setUp(t, full({ blocks: [question({ ...POWER, required: false })] }))
      const slow = (tab: Page) =>
        tab.addInitScript(() => {
          const read = Blob.prototype.arrayBuffer
          const waiting: (() => void)[] = []
          Object.assign(window, { release: () => waiting.splice(0).forEach((go) => go()) })
          Blob.prototype.arrayBuffer = async function () {
            if (this.size === 1) await new Promise<void>((done) => waiting.push(done))
            if ((window as any).broken) throw new DOMException("", "NotReadableError")
            return read.call(this)
          }
        })
      const page = await open(t, set, 0, { prepare: slow })
      const input = page.getByLabel("Please upload the signed power")
      const release = (broken: boolean) =>
        page.evaluate((broken) => {
          Object.assign(window, { broken })
          ;(window as any).release()
        }, broken)
      await input.setInputFiles(PDF)
      await page.getByRole("listitem").getByText(PDF.name).waitFor()
      await send(page)
      await page.getByText("Reading your files").waitFor()
      await page.getByRole("button", { name: "Cancel" }).click()
      await send(page)
      await page.getByText("Reading your files").waitFor()
      assert.equal(set.wire.requests("P").length, 0)
      // The read fails while the person waits: nothing goes out without the file.
      await release(true)
      await page.getByText(`${PDF.name} is empty or cannot be read. Please choose it again.`).waitFor()
      assert.equal(await page.getByRole("alert").innerText(), "One answer needs a look.")
      assert.equal(await page.evaluate(() => (document.activeElement as HTMLInputElement).type), "file")
      assert.equal(await page.getByRole("listitem").count(), 0)
      assert.equal(set.wire.requests("P").length, 0)

      // A file that the person takes away before it is read is not missed.
      await input.setInputFiles({ ...PDF, name: "other.pdf" })
      await page.getByRole("button", { name: "Remove other.pdf" }).click()
      await release(true)
      await input.setInputFiles(PDF)
      await send(page)
      await page.getByText("Reading your files").waitFor()
      await release(false)
      await title(page, "Thank you")
      assert.deepEqual(
        (await answerOf(set)).files.map((file) => file.name),
        [PDF.name],
      )
    })

    test("uploads from before a reload do not block new ones, and two tabs do not take the room without end", async (t) => {
      const set = await setUp(t, full({ blocks: [question(POWER)] }))
      set.relay.store.limits.filesPerLink = 2
      const before = new Person(set.relay.url, set.sent, 0)
      for (const name of ["a", "b"]) assert.equal((await before.upload("old", name)).reply.status, 201)
      const two = ["one.pdf", "two.pdf"].map((name) => ({ ...PDF, name }))
      const pages = [await open(t, set), await open(t, set)]
      for (const page of pages) {
        await page.getByLabel("Please upload the signed power").setInputFiles(two)
        await page.getByText("two.pdf").waitFor()
      }
      await Promise.all(pages.map(send))
      const ends = /Thank you|already answered|The service has no room/
      for (const page of pages) await page.getByText(ends).first().waitFor()
      assert.ok(set.wire.requests("PUT").length <= 2 * 3 * 2)
      const thanked = await Promise.all(pages.map((page) => page.getByText("Thank you").count()))
      if (thanked.every((count) => !count)) {
        await send(pages[0]!)
        await title(pages[0]!, "Thank you")
      }
      assert.equal((await answerOf(set)).files.length, 2)
    })

    test("only the relay itself says that a form does not exist", async (t) => {
      const set = await setUp(t)
      const replies = [
        { status: 403, body: "<h1>Forbidden</h1>" },
        { status: 403, body: '{"error":"not_found"}' },
        { status: 404, body: "<h1>Not found</h1>" },
      ]
      let blocked = true
      for (const reply of replies) {
        blocked = true
        const page = await open(t, set, 0, {
          prepare: (tab: Page) => tab.route("**/v1/link", (route) => (blocked ? route.fulfill(reply) : route.continue())),
        })
        await title(page, "The form could not be loaded")
        assert.doesNotMatch(await page.locator("main").innerText(), /exist|deleted/)
        blocked = false
        await page.getByRole("button", { name: "Try again" }).click()
        await title(page, "Claims")
      }
    })

    test("a relay that says open and then closed is not asked without end", async (t) => {
      const set = await setUp(t)
      let views = 0
      const page = await open(t, set, 0, {
        prepare: async (tab: Page) => {
          await tab.route("**/v1/link", (route) => (views++, route.continue()))
          await tab.route("**/v1/link/form", (route) => route.fulfill({ status: 410, body: '{"error":"closed"}' }))
        },
      })
      await title(page, "The form could not be loaded")
      assert.equal(views, 3)
    })

    test("a false refusal gives the form back, with a word and with the answers", async (t) => {
      const set = await setUp(t)
      const page = await open(t, set)
      await fill(page)
      for (const [status, code] of [
        [410, "closed"],
        [409, "answered"],
        [404, "not_found"],
      ] as const) {
        await page.route("**/link/answer", (route) => route.fulfill({ status, json: { error: code } }), { times: 1 })
        await send(page)
        await page.getByText("Your answers could not be sent. Please try again.").waitFor()
        assert.equal(await page.getByRole("textbox", { name: "Anything" }).inputValue(), "Ein Wettbewerber größer als wir.\nZeile 2")
        assert.ok(await page.getByRole("radio", { name: "Pursue the narrower set" }).isChecked())
      }
      // Also when the state cannot be asked.
      await page.route("**/link/answer", (route) => route.fulfill({ status: 410, json: { error: "closed" } }), { times: 1 })
      await page.route("**/v1/link", (route) => route.fulfill({ status: 403, body: "Forbidden" }), { times: 1 })
      await send(page)
      await page.getByText("Your answers could not be sent. Please try again.").waitFor()
      await send(page)
      await title(page, "Thank you")
      assert.equal((await answerOf(set)).files.length, 1)
    })

    test("a long answer has time by its size, and a silent one starts again", async (t) => {
      const many = Array.from({ length: 30 }, (_, at) => question({ ...REMARK, id: `q${at}` }))
      const set = await setUp(t, full({ blocks: many }))
      const page = await open(t, set, 0, { prepare: (tab: Page) => tab.clock.install() })
      await title(page, "Claims")
      for (const field of await page.getByRole("textbox").all()) await field.fill("x".repeat(5000))
      let asked = 0
      await page.route("**/link/answer", (route) => (asked++ ? route.continue() : undefined))
      await send(page)
      while (!asked) await page.waitForTimeout(20)
      // 200 kB at 32 kbit/s take 50 seconds.
      await page.clock.fastForward(60_000)
      await page.waitForTimeout(100)
      assert.equal(await page.getByText("No connection.").count(), 0)
      await page.clock.fastForward(90_000)
      await page.getByText("No connection. This page tries again by itself.").waitFor()
      await page.clock.fastForward(2000)
      await title(page, "Thank you")
      assert.equal(asked, 2)
    })

    test("while the answers go out the form is locked, the focus is on the sending, and the answer itself has no Cancel", async (t) => {
      const set = await setUp(t)
      const page = await open(t, set)
      await fill(page)
      const held: (() => void)[] = []
      const hold = (path: string) =>
        page.route(path, (route) => new Promise<void>((done) => held.push(() => done(route.continue()))), { times: 1 })
      await hold("**/link/files/*")
      await hold("**/link/answer")
      await send(page)
      await page.getByText("Sending file 1 of 1").waitFor()
      const seen = () =>
        page.evaluate(() => ({
          locked: [...document.querySelectorAll("main input, main textarea")].every((field) => field.matches(":disabled")),
          focus: document.activeElement!.className,
        }))
      assert.deepEqual(await seen(), { locked: true, focus: "sending" })
      assert.ok(await page.getByRole("button", { name: "Cancel" }).isVisible())
      while (!held.length) await page.waitForTimeout(20)
      held.shift()!()
      await page.getByText("Sending your answers").waitFor()
      assert.equal(await page.getByRole("button", { name: "Cancel" }).count(), 0)
      assert.deepEqual(await seen(), { locked: true, focus: "sending" })
      while (!held.length) await page.waitForTimeout(20)
      held.shift()!()
      await title(page, "Thank you")
    })

    test("the page waits as long as the relay asks, within reason, and goes on at once when the device is online", async (t) => {
      const set = await setUp(t)
      const times: number[] = []
      const replies: Record<string, string>[] = [{ "retry-after": "60" }, { "retry-after": "99999999999" }, { "retry-after": "120" }]
      const page = await open(t, set, 0, {
        prepare: async (tab: Page) => {
          await tab.clock.install()
          await tab.route("**/v1/link", (route) => {
            const headers = replies[times.push(Date.now()) - 1]
            return headers ? route.fulfill({ status: 429, headers, json: { error: "too_many_requests" } }) : route.continue()
          })
        },
      })
      await title(page, "No connection")
      const asked = async (count: number) => {
        while (times.length < count) await page.waitForTimeout(20)
        await page.waitForTimeout(150)
        assert.equal(times.length, count)
      }
      await page.clock.fastForward(55_000)
      await asked(1)
      await page.clock.fastForward(6000)
      await asked(2)
      await page.clock.fastForward(200_000)
      await asked(2)
      await page.clock.fastForward(101_000)
      await asked(3)
      await page.evaluate(() => dispatchEvent(new Event("online")))
      await title(page, "Claims")
    })

    test("the browser sends no text to a service and keeps none, and each field has its direction and its complaint", async (t) => {
      const set = await setUp(t)
      const page = await open(t, set)
      await title(page, "Claims")
      const seen = await page.evaluate(() => {
        const html = document.documentElement
        const fields = [...document.querySelectorAll<HTMLElement>("textarea, input[type=date]")]
        const described = [...document.querySelectorAll("fieldset.question, textarea, input[type=date], input[type=file]")]
        return {
          page: [html.translate, html.spellcheck, document.querySelector<HTMLMetaElement>("meta[name=google]")?.content],
          fields: fields.map((field) => [
            field.translate,
            field.spellcheck,
            ...["autocomplete", "writingsuggestions"].map((name) => field.getAttribute(name)),
          ]),
          described: described.map((field) =>
            field
              .getAttribute("aria-describedby")!
              .split(" ")
              .map((id) => document.getElementById(id)?.className),
          ),
          direction: ["h1", ".firm", ".address", ".note", ".label span", ".option span", "textarea"].map((part) =>
            document.querySelector(part)!.getAttribute("dir"),
          ),
        }
      })
      assert.deepEqual(seen, {
        page: [false, false, "notranslate"],
        fields: Array(2).fill([false, false, "off", "false"]),
        described: Array(4).fill(["complaint"]),
        direction: Array(7).fill("auto"),
      })
    })

    test("a picture that is larger than its head said is not drawn", async (t) => {
      const logo = { type: "image/png" as const, data: toBase64url(pngOf(120, 40, [31, 58, 95])) }
      const set = await setUp(t, full({ letterhead: { ...note("").letterhead, logo } }))
      const page = await open(t, set, 0, {
        prepare: (tab: Page) =>
          tab.addInitScript(() => {
            Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", { get: () => 9000 })
            Object.defineProperty(HTMLImageElement.prototype, "naturalHeight", { get: () => 5000 })
          }),
      })
      await title(page, "Claims")
      await page.waitForTimeout(300)
      assert.equal(await page.locator("header img:visible").count(), 0)
    })
  })

test("each line of the page ran in Chromium", () => {
  // The reload that comes at once takes the coverage of this line with it. "another link in the same tab" is its test.
  const known = /hashchange/
  assert.deepEqual(
    coverage.missing("src/page/").filter((line) => !known.test(line)),
    [],
  )
})
