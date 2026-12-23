// A form with the longest words that a firm could write. All names are invented.
import type { FormContent, Language, Question } from "../../src/form/index.ts"
import { toBase64url } from "../../src/crypto/index.ts"
import { CLAIMS, note, pngOf, POWER, question, REMARK, SHOWN } from "./content.ts"

const GERMAN =
  "Bitte bestätigen Sie, ob die Anmelderin die Ansprüche 1 bis 5 in der ursprünglich eingereichten Fassung aufrechterhalten möchte, oder ob wir den engeren Anspruchssatz gemäß Hilfsantrag 2 weiterverfolgen sollen (Rechtsschutzversicherungsgesellschaften und Patentverletzungsverfahrensbeteiligte bitte gesondert angeben)"
const PARAGRAPH =
  "Before we reply to the exam report, we need a decision from you. The examiner finds claims 1 to 5 new, but not inventive over the two documents of the search report. We see a good chance for the narrower set, because the soft finger of the gripper is not shown there. "
const FILE = "Vollmacht_unterzeichnet_Example_Advanced_Intelligent_Manufacturing_2026-12-15_final_version_2_signed_and_scanned.pdf"
const LETTERS = [..."ABCDEFGHIJKL"]

export const LOGO = { type: "image/png" as const, data: toBase64url(pngOf(480, 160, [31, 58, 95])) }

export function worst(language: Language): FormContent {
  const several: Question = {
    ...CLAIMS,
    id: "states",
    multiple: true,
    required: false,
    label: "In welchen Staaten?",
    options: LETTERS.map((id, at) => ({ id, label: at === 0 ? "X" : at === 1 ? GERMAN.slice(0, 200) : `Option ${id}` })),
  } as Question
  return note("", {
    language,
    letterhead: {
      name: "Example, Muster, Ångström & Çağlar Patentanwälte Partnerschaftsgesellschaft mbB",
      address: "Beispielstraße 12\nHinterhaus, 4. Obergeschoss\n80331 München\nTel. +49 89 123 456\nkanzlei@example.com\nwww.example.com",
      font: "serif",
      logo: LOGO,
    },
    title: "Rückfrage zu Ansprüchen, Vollmacht und Erstveröffentlichung der Greifvorrichtung mit weichem Finger",
    blocks: [
      { type: "paragraph", words: [{ text: PARAGRAPH.repeat(10) }] },
      { type: "heading", level: 2, words: [{ text: "Donaudampfschifffahrtsgesellschaftskapitänspatentverletzungsklage" }] },
      {
        type: "list",
        ordered: true,
        items: [
          [{ text: "The search report", link: `https://example.com/${"a-very-long-address/".repeat(8)}` }],
          [{ text: "Bold and italic", bold: true, italic: true }, { text: ` ${"unbroken".repeat(14)}` }],
        ],
      },
      question({ ...CLAIMS, label: GERMAN }),
      question(several),
      question({ ...REMARK, label: "?" }),
      question(SHOWN),
      question(POWER),
    ],
  })
}

export const TEN_FILES = Array.from({ length: 10 }, (_, at) => ({
  name: at ? `scan ${at}.pdf` : FILE,
  mimeType: "application/pdf",
  buffer: Buffer.alloc(at ? 40_000 * at : 412_000, 1),
}))
