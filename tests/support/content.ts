import { crc32, deflateSync } from "node:zlib"
import { type Block, CONTENT_VERSION, type FormContent, type Question } from "../../src/form/index.ts"

/** The smallest form: a cover note of one paragraph. */
export const note = (text: string, change: Partial<FormContent> = {}): FormContent => ({
  version: CONTENT_VERSION,
  language: "en",
  letterhead: { name: "Example Patent Attorneys", address: "Example Street 1\n80331 München", font: "serif", logo: null },
  title: "Claims and power of attorney",
  from: "Person Zero",
  blocks: [{ type: "paragraph", words: [{ text }] }],
  fileBytes: 25 * 1024 * 1024,
  ...change,
})

export const question = (record: Question): Block => ({ type: "question", question: record })
export const CLAIMS: Question = {
  id: "claims",
  kind: "choice",
  label: "Which claims do you want to keep?",
  required: true,
  multiple: false,
  options: [
    { id: "a", label: "Keep claims 1 to 5 as filed" },
    { id: "b", label: "Pursue the narrower set (auxiliary request 2)" },
    { id: "c", label: "Call me first" },
  ],
}
export const REMARK: Question = {
  id: "remark",
  kind: "text",
  label: "Anything we should know before we reply to the EPO?",
  required: false,
}
export const SHOWN: Question = { id: "shown", kind: "date", label: "When was the gripper first shown in public?", required: false }
export const POWER: Question = { id: "power", kind: "file", label: "Please upload the signed power of attorney", required: true }
export const FOUR = [CLAIMS, REMARK, SHOWN, POWER].map(question)

/** A PNG with a head that gives this size. No browser can draw it. */
export function pngHead(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
  new DataView(bytes.buffer).setUint32(16, width)
  new DataView(bytes.buffer).setUint32(20, height)
  return bytes
}

/** A real picture in one colour, on a clear ground. */
export function pngOf(width: number, height: number, [red, green, blue]: [number, number, number]): Uint8Array {
  const chunk = (type: string, data: Uint8Array) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const [length, check] = [Buffer.alloc(4), Buffer.alloc(4)]
    length.writeUInt32BE(data.length)
    check.writeUInt32BE(crc32(body))
    return Buffer.concat([length, body, check])
  }
  const head = Buffer.from(pngHead(width, height).slice(16, 29))
  head.set([8, 6, 0, 0, 0], 8)
  const pixels = Buffer.alloc(height * (1 + width * 4))
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const edge = Math.min(x, y, width - 1 - x, height - 1 - y) < height / 10
      const inside = !edge && (x < height ? (x + y) % 40 < 26 : y > height * 0.35 && y < height * 0.65)
      pixels.set([red, green, blue, inside ? 255 : 0], y * (1 + width * 4) + 1 + x * 4)
    }
  return Buffer.concat([pngHead(1, 1).slice(0, 8), chunk("IHDR", head), chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))])
}
