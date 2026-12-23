// One question on the page: its label, its field, its value and what is wrong with it.
import { sealedFileSize } from "../crypto/index.ts"
import { type AnswerValue, problemOf, type Question } from "../form/index.ts"
import { button, el, said } from "./dom.ts"
import { fileSize, words } from "./words.ts"

/** The limits of a relay for the files of one link. */
const MOST_FILES = 20
const MOST_BYTES = 250 * 1024 * 1024

export type Field = {
  question: Question
  node: HTMLElement
  value: () => AnswerValue
  files: () => File[]
  /** Show what is wrong with the value. False: nothing. */
  check: () => boolean
  focus: () => void
}

/** What a field shares with the rest of the page. */
export type Around = {
  changed: () => void
  /** The files of all questions. */
  allFiles: () => File[]
  removed: (file: File) => void
  fileBytes: number
}

let made = 0
const newName = () => `q${++made}`

const labelOf = (question: Question) => [
  said("span", "", question.label),
  question.required ? el("span", { class: "required" }, ` · ${words.required}`) : null,
]

/** The line under a field that says what is wrong. It is always in the page, so that a screen reader says a new text. */
function complaint(id: string) {
  const line = el("p", { class: "complaint", id, "aria-live": "polite" })
  return { line, say: (text: string) => line.replaceChildren(text) }
}

const PROBLEMS = { required: () => words.missing, invalid: () => words.badDate, too_long: () => words.tooLong }

export function fieldOf(question: Question, around: Around): Field {
  switch (question.kind) {
    case "choice":
      return choiceField(question, around)
    case "text":
    case "date":
      return typedField(question, around)
    case "file":
      return fileField(question, around)
  }
}

/** The parts that are the same for each kind. `broken` is a problem that the value does not show. */
function field(
  question: Question,
  parts: { node: HTMLElement; target: HTMLElement; complaint: ReturnType<typeof complaint> },
  value: () => AnswerValue,
  broken = () => false,
): Field & { again: () => void } {
  let shown = false
  function check(): boolean {
    const problem = broken() ? "invalid" : problemOf(question, value())
    shown = problem !== null
    parts.complaint.say(problem ? PROBLEMS[problem]() : "")
    parts.target.toggleAttribute("data-wrong", shown)
    if (shown) parts.target.setAttribute("aria-invalid", "true")
    else parts.target.removeAttribute("aria-invalid")
    return shown
  }
  return {
    question,
    node: parts.node,
    value,
    files: () => [],
    check,
    focus: () => (parts.target.matches("input, textarea") ? parts.target : parts.target.querySelector("input")!).focus(),
    /** A person who corrects a value sees the complaint go, and no new one comes while they type. */
    again: () => void (shown && check()),
  }
}

function choiceField(question: Question & { kind: "choice" }, around: Around): Field {
  const name = newName()
  const wrong = complaint(`${name}-wrong`)
  const inputs = question.options.map(() => el("input", { type: question.multiple ? "checkbox" : "radio", name }))
  const value = () => question.options.filter((_, at) => inputs[at]!.checked).map((option) => option.id)
  const options = question.options.map((option, at) => el("label", { class: "option" }, inputs[at]!, said("span", "", option.label)))
  // A radio button cannot be switched off, so a question that needs no answer has a way back.
  const clear = button("clear", words.clear, () => {
    for (const input of inputs) input.checked = false
    inputs[0]!.focus()
    changed()
  })
  clear.hidden = true
  const hint = question.multiple ? el("p", { class: "hint", id: `${name}-hint` }, words.several) : null
  const node = el(
    "fieldset",
    {
      class: "question",
      role: question.multiple ? "group" : "radiogroup",
      "aria-describedby": `${hint ? `${name}-hint ` : ""}${name}-wrong`,
    },
    el("legend", { class: "label" }, ...labelOf(question)),
    hint,
    el("div", { class: "options" }, ...options),
    clear,
    wrong.line,
  )
  const made = field(question, { node, target: node, complaint: wrong }, value)
  function changed() {
    clear.hidden = question.multiple || question.required || !value().length
    made.again()
    around.changed()
  }
  node.addEventListener("change", changed)
  return made
}

function typedField(question: Question & { kind: "text" | "date" }, around: Around): Field {
  const name = newName()
  const wrong = complaint(`${name}-wrong`)
  const shared = { id: name, class: "field", "aria-describedby": `${name}-wrong`, "aria-required": String(question.required) }
  const input =
    question.kind === "date"
      ? el("input", { ...shared, type: "date", min: "1900-01-01", max: "2199-12-31" })
      : el("textarea", { ...shared, rows: "3", dir: "auto", placeholder: words.write })
  const node = el("div", { class: "question" }, el("label", { class: "label", for: name }, ...labelOf(question)), input, wrong.line)
  // A date that is typed in part has no value. Without this check the firm would hear that the person gave no date.
  const made = field(
    question,
    { node, target: input, complaint: wrong },
    () => input.value || null,
    () => input.validity.badInput,
  )
  input.addEventListener("input", () => {
    made.again()
    around.changed()
  })
  return made
}

function fileField(question: Question & { kind: "file" }, around: Around): Field {
  const name = newName()
  const wrong = complaint(`${name}-wrong`)
  let files: File[] = []
  const rows = el("ul", { class: "files" })
  const input = el("input", {
    type: "file",
    id: name,
    class: "unseen",
    multiple: true,
    "aria-labelledby": `${name}-label ${name}-zone`,
    "aria-describedby": `${name}-wrong`,
  })
  const limit = fileSize(around.fileBytes)
  const zone = el("label", { class: "zone", for: name, id: `${name}-zone` }, words.drop, el("small", {}, words.fileLimit(limit)))
  const node = el(
    "div",
    { class: "question" },
    el("p", { class: "label", id: `${name}-label` }, ...labelOf(question)),
    input,
    zone,
    rows,
    wrong.line,
  )
  const made = field(question, { node, target: input, complaint: wrong }, () => files.map((_, at) => String(at)))

  function refusalOf(file: File): string | null {
    if (file.size > around.fileBytes) return words.tooLarge(file.name, limit)
    const all = around.allFiles()
    if (all.length >= MOST_FILES) return words.tooMany
    if ([...all, file].reduce((sum, { size }) => sum + sealedFileSize(size), 0) > MOST_BYTES) return words.tooMuch
    return null
  }

  async function add(chosen: File[]): Promise<void> {
    const refusals = new Set<string>()
    for (const file of chosen) {
      // A folder that is dropped looks like a file, and only the read tells.
      const first = await file
        .slice(0, 1)
        .arrayBuffer()
        .catch(() => null)
      const refusal = first?.byteLength ? refusalOf(file) : words.unreadable(file.name)
      if (refusal) refusals.add(refusal)
      else {
        files = [...files, file]
        rows.append(rowOf(file))
      }
    }
    made.again()
    if (refusals.size) wrong.say([...refusals].join(" "))
    around.changed()
  }

  function rowOf(file: File): HTMLElement {
    const remove = button("remove", "", () => {
      files = files.filter((other) => other !== file)
      row.remove()
      input.focus()
      around.removed(file)
      made.again()
      around.changed()
    })
    remove.setAttribute("aria-label", words.remove(file.name))
    const row = el("li", { class: "file" }, said("span", "name", file.name), el("span", { class: "size" }, fileSize(file.size)), remove)
    return row
  }

  input.addEventListener("change", () => {
    void add([...input.files!])
    // The same file can be chosen again after it was taken away.
    input.value = ""
  })
  for (const type of ["dragover", "dragleave", "drop"] as const)
    zone.addEventListener(type, (event) => {
      event.preventDefault()
      zone.toggleAttribute("data-over", type === "dragover")
      if (type === "drop" && !input.matches(":disabled")) void add([...event.dataTransfer!.files])
    })
  return { ...made, files: () => files }
}
