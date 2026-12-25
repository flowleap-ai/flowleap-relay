// The content of a form: what the firm may seal, and what the page accepts.
import assert from "node:assert/strict"
import { test } from "node:test"
import { newFirmKeys, newId, openForm, sealForm, toBase64url } from "../src/crypto/index.ts"
import { type Block, checkContent, type FormContent, type Question, problemOf } from "../src/form/index.ts"
import { CLAIMS, FOUR, note, pngHead, POWER, question, REMARK, SHOWN } from "./support/content.ts"

const refused = (content: unknown, path: RegExp) => assert.throws(() => checkContent(content), path)
const withBlocks = (...blocks: unknown[]) => note("", { blocks: blocks as Block[] })
const withQuestion = (change: object, base: Question = CLAIMS) => withBlocks(question({ ...base, ...change } as Question))
const withLogo = (type: string, bytes: Uint8Array) =>
  note("", { letterhead: { ...note("").letterhead, logo: { type: type as "image/png", data: toBase64url(bytes) } } })

/** A JPEG with two segments before its frame, one fill byte, and the frame of this size. */
const jpeg = (width: number, height: number) =>
  new Uint8Array([
    ...[0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xff, 0xc4, 0, 3, 9, 0xff, 0xc2, 0, 11, 8],
    ...[height >> 8, height & 255, width >> 8, width & 255, 3, 0, 0, 0],
  ])

test("each block, each kind of question and a logo go through the seal and come back", async () => {
  const content: FormContent = note("", {
    language: "de",
    blocks: [
      { type: "heading", level: 2, words: [{ text: "Vor der Erwiderung" }] },
      {
        type: "paragraph",
        words: [{ text: "Bitte " }, { text: "bald", bold: true, italic: true }, { text: "lesen", link: "https://example.com/a?b=1" }],
      },
      { type: "list", ordered: true, items: [[{ text: "eins" }], []] },
      ...FOUR,
    ],
  })
  content.letterhead.logo = { type: "image/png", data: toBase64url(pngHead(1200, 400)) }
  const formId = newId()
  const endsAt = "2026-12-21T22:59:59.999Z"
  const { publicKey } = await newFirmKeys()
  const { form, links } = await sealForm({
    formId,
    firmPublicKey: publicKey,
    endsAt,
    content,
    recipients: [{ notice: { answeredBy: "A", writeTo: "B" } }],
  })
  assert.deepEqual((await openForm({ formId, secret: links[0]!.secret, key: links[0]!.key, form })).content, content)
})

test("a form that the page would refuse cannot be sealed", async () => {
  const content = withBlocks({ type: "html", html: "<b>" })
  const { publicKey } = await newFirmKeys()
  await assert.rejects(
    sealForm({ formId: newId(), firmPublicKey: publicKey, endsAt: "2026-12-21T22:59:59.999Z", content, recipients: [] }),
    /form content: blocks\[0\]\.type/,
  )
})

test("only the known fields come back", () => {
  const extra = {
    ...note("x"),
    internal: "not for the client",
    blocks: [{ type: "paragraph", words: [{ text: "x", color: "red" }], draft: 1 }],
  }
  assert.deepEqual(checkContent(extra), note("x"))
})

test("each wrong value is refused, with its place and never its words", () => {
  const cases: [unknown, RegExp][] = [
    [null, /form content: is not an object/],
    [{ ...note(""), version: 2 }, /version/],
    [{ ...note(""), language: "it" }, /language/],
    [{ ...note(""), title: 7 }, /title/],
    [{ ...note(""), from: "x".repeat(1001) }, /from/],
    [{ ...note(""), fileBytes: 0 }, /fileBytes/],
    [{ ...note(""), fileBytes: 1.5 }, /fileBytes/],
    [{ ...note(""), blocks: {} }, /blocks/],
    [{ ...note(""), letterhead: { ...note("").letterhead, font: "url(x)" } }, /letterhead\.font/],
    [{ ...note(""), letterhead: { ...note("").letterhead, address: null } }, /letterhead\.address/],
    ...["", " \n", "\u200b", "–"].map((name): [unknown, RegExp] => [
      { ...note(""), letterhead: { ...note("").letterhead, name } },
      /letterhead\.name/,
    ]),
    [withBlocks({ type: "heading", level: 4, words: [] }), /blocks\[0\]\.level/],
    [withBlocks({ type: "list", ordered: "yes", items: [] }), /blocks\[0\]\.ordered/],
    [withBlocks({ type: "paragraph", words: [{ text: "x", bold: 1 }] }), /blocks\[0\]\.words\[0\]\.bold/],
    [withQuestion({ id: "" }), /question\.id/],
    [withQuestion({ id: "__proto__" }), /question\.id/],
    [withQuestion({ kind: "password" }), /question\.kind/],
    [withQuestion({ required: undefined }), /question\.required/],
    [withQuestion({ options: [{ id: "a b", label: "1" }] }), /options\[0\]\.id/],
    [withQuestion({ options: [] }), /question\.options/],
    [withQuestion({ options: undefined }), /question\.options/],
    [
      withQuestion({
        options: [
          { id: "a", label: "1" },
          { id: "a", label: "2" },
        ],
      }),
      /question\.options/,
    ],
    [withQuestion({ options: [{ id: "a", label: "1" }] }, REMARK), /question\.options/],
    [withQuestion({ multiple: true }, REMARK), /question\.options/],
    [withBlocks(...FOUR, question(CLAIMS)), /blocks/],
    [withBlocks(...Array.from({ length: 51 }, (_, at) => question({ ...REMARK, id: `q${at}` }))), /blocks/],
  ]
  for (const [content, place] of cases) refused(content, place)
  assert.throws(
    () => checkContent({ ...note(""), language: "Secret Client AG" }),
    (error: Error) => !error.message.includes("Secret"),
  )
})

test("a link goes only to http and https, with no name before the host", () => {
  const link = (address: string) => withBlocks({ type: "paragraph", words: [{ text: "x", link: address }] })
  for (const good of ["https://example.com/", "http://example.com/a#b"]) checkContent(link(good))
  const bad = [
    "javascript:alert(1)",
    " javascript:alert(1)",
    "JAVASCRIPT:alert(1)",
    "data:text/html,x",
    "/f/x",
    "//example.com",
    "",
    "https://",
    "blob:https://x/y",
  ]
  for (const address of [
    ...bad,
    "https://example.com@evil.example/",
    "https://:x@evil.example/",
    `https://example.com/${"x".repeat(2000)}`,
  ])
    refused(link(address), /words\[0\]\.link/)
})

test("a logo is a PNG or a JPEG by its bytes, and small when it is drawn", () => {
  checkContent(withLogo("image/png", pngHead(4000, 4000)))
  checkContent(withLogo("image/jpeg", jpeg(1200, 400)))
  const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
  const cases: [string, Uint8Array][] = [
    ["image/svg+xml", svg],
    ["image/png", svg],
    ["image/jpeg", svg],
    ["image/png", jpeg(10, 10)],
    ["image/jpeg", pngHead(10, 10)],
    ["image/png", pngHead(10, 10).slice(0, 20)],
    ["image/png", pngHead(0, 10)],
    ["image/png", pngHead(4001, 4000)],
    ["image/png", pngHead(100_000, 100)],
    ["image/jpeg", jpeg(0, 10)],
    ["image/jpeg", jpeg(10, 10).slice(0, 14)],
    ["image/jpeg", new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 2, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7])],
    // Each marker with no length. A browser goes on after it to the real frame, and a reader of lengths jumps over that to a small one.
    ...[0x00, 0x01, 0xd0, 0xd7, 0xd8, 0xd9].map((marker): [string, Uint8Array] => [
      "image/jpeg",
      new Uint8Array([0xff, 0xd8, 0xff, marker, 0, 21, ...jpeg(9000, 5000).slice(14), ...Array(8).fill(0), ...jpeg(10, 10).slice(14)]),
    ]),
    // The picture itself starts before any frame.
    ["image/jpeg", new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2, ...jpeg(10, 10).slice(14)])],
    // A first chunk that is not the head.
    ["image/png", pngHead(10, 10).with(12, 0x74)],
    ["image/png", new Uint8Array(512 * 1024 + 1)],
  ]
  for (const [type, bytes] of cases) refused(withLogo(type, bytes), /letterhead\.logo/)
  refused({ ...note(""), letterhead: { ...note("").letterhead, logo: { type: "image/png", data: "%%%" } } }, /letterhead\.logo/)
})

test("an answer fits its question", () => {
  const several = { ...CLAIMS, multiple: true } as Question
  const cases: [Question, unknown, ReturnType<typeof problemOf>][] = [
    [CLAIMS, null, "required"],
    [CLAIMS, [], "required"],
    [CLAIMS, ["a"], null],
    [CLAIMS, ["a", "b"], "invalid"],
    [CLAIMS, ["z"], "invalid"],
    [CLAIMS, "a", "invalid"],
    [several, ["a", "b"], null],
    [several, ["a", "a"], "invalid"],
    [REMARK, null, null],
    [REMARK, "x".repeat(5000), null],
    [REMARK, "x".repeat(5001), "too_long"],
    [REMARK, ["x"], "invalid"],
    [{ ...REMARK, required: true }, "  \n", "required"],
    // Words that nobody can see are no answer.
    ...["\u200b", "\u0007", "\u200d", "\u00ad", "\u3164", "\u2800", " \u2060\ufeff"].flatMap((unseen): typeof cases => [
      [{ ...REMARK, required: true }, unseen, "required"],
      [REMARK, unseen, null],
      [{ ...SHOWN, required: true }, unseen, "required"],
      [{ ...SHOWN, required: false }, unseen, null],
    ]),
    ...["Claims\u200b 1", "\u{1f469}\u200d\u{1f52c}", "5", "–"].map((seen): (typeof cases)[number] => [
      { ...REMARK, required: true },
      seen,
      null,
    ]),
    [SHOWN, "2024-09-12", null],
    [SHOWN, "2024-02-30", "invalid"],
    [SHOWN, "2024-13-01", "invalid"],
    [SHOWN, "0024-09-12", "invalid"],
    [SHOWN, "12.09.2024", "invalid"],
    [POWER, [], "required"],
    [POWER, ["7bJ0Q0nVQ1mYlqv2bXk0Aw"], null],
    [POWER, [7], "invalid"],
  ]
  for (const [record, value, problem] of cases)
    assert.equal(problemOf(record, value), problem, `${record.id} ${JSON.stringify(value)?.slice(0, 40)}`)
})
