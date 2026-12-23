// What the page shows: the paper of the firm, the open form, and one short message for each other state.
import { fromBase64url } from "../crypto/index.ts"
import { type Block, fitsLogo, type FormContent, type Letterhead, type Span } from "../form/index.ts"
import { button, el, said } from "./dom.ts"
import { words } from "./words.ts"

const page = document.getElementById("page")!

/** Put one state on the page. A new state is a new page for the person, so the reading starts at its title. */
export function show(...parts: (Node | null)[]): void {
  page.replaceChildren(...parts.filter((part) => part !== null))
  scrollTo(0, 0)
}

export function showMessage(input: {
  letterhead?: Letterhead | undefined
  title: string
  lines: string[]
  again?: (() => void) | undefined
  below?: HTMLElement | null | undefined
}): void {
  const { letterhead, title, lines, again, below = null } = input
  const head = said("h1", "", title)
  head.tabIndex = -1
  show(
    letterhead ? letterheadOf(letterhead) : null,
    el("div", { class: "message" }, head, ...lines.map((line) => said("p", "", line)), again ? button("again", words.again, again) : null),
    below,
  )
  head.focus()
}

/** The answers that did not go out, as text. The person can read and copy them, and change nothing. */
export function keptOf(answers: { label: string; text: string }[]): HTMLElement | null {
  if (!answers.length) return null
  return el(
    "section",
    { class: "kept" },
    el("h2", {}, words.kept),
    el("p", { class: "small" }, words.copy),
    ...answers.flatMap(({ label, text }) => [said("h3", "", label), said("p", "", text)]),
  )
}

export function letterheadOf({ name, address, font, logo }: Letterhead): HTMLElement {
  document.documentElement.dataset.font = font
  return el(
    "header",
    { class: "letterhead" },
    logo ? logoOf(logo) : null,
    el(
      "div",
      { class: "sender" },
      said("p", "firm", name),
      said(
        "p",
        "address",
        address
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean)
          .join(" · "),
      ),
    ),
  )
}

/** The name of the firm stands beside the logo, so the logo says nothing more to a screen reader. */
function logoOf({ type, data }: NonNullable<Letterhead["logo"]>): HTMLElement {
  const address = URL.createObjectURL(new Blob([fromBase64url(data)], { type }))
  // The check of the bytes can be wrong about a strange file. So nothing is drawn before the browser says how large the picture is.
  const picture = el("img", { class: "logo", alt: "", hidden: true, src: address })
  picture.addEventListener("load", () => {
    URL.revokeObjectURL(address)
    if (fitsLogo(picture.naturalWidth, picture.naturalHeight)) picture.hidden = false
    else picture.remove()
  })
  // A head that is right does not make a whole picture.
  picture.addEventListener("error", () => picture.remove())
  return picture
}

function wordsOf(spans: Span[]): Node[] {
  return spans.map(({ text, bold, italic, link }) => {
    let node: Node = document.createTextNode(text)
    if (italic) node = el("em", {}, node)
    if (bold) node = el("strong", {}, node)
    // A new tab, because the answers of this page are lost when the person leaves it.
    return link ? el("a", { href: link, target: "_blank", rel: "noopener noreferrer" }, node) : node
  })
}

export function blockOf(block: Exclude<Block, { type: "question" }>): HTMLElement {
  switch (block.type) {
    case "paragraph":
      return said("p", "note", ...wordsOf(block.words))
    case "heading":
      return said((["h2", "h3", "h4"] as const)[block.level - 1]!, "", ...wordsOf(block.words))
    case "list":
      return el(block.ordered ? "ol" : "ul", { class: "note" }, ...block.items.map((item) => said("li", "", ...wordsOf(item))))
  }
}

export const titleOf = ({ title, from }: FormContent, until: string): HTMLElement[] => [
  said("h1", "", title),
  el("p", { class: "about" }, [from && words.from(from), words.until(until)].filter(Boolean).join(" · ")),
]
