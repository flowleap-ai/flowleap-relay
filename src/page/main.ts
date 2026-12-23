// The page of the person: it opens the form with the secret of the link, takes the answers and sends them encrypted. The secret and the
// answers are only in the memory of this page. PROTOCOL.md, "The rules for the page", says what it must do.
import { digest, fromBase64url, linkToken, type Notice, openForm, openNotice, type OpenedForm, readLinkAddress } from "../crypto/index.ts"
import { type FormContent, questionsIn } from "../form/index.ts"
import { type Calls, callsOf, type LinkView, Refused, untilAnswered } from "./calls.ts"
import { button, el } from "./dom.ts"
import { type Field, fieldOf } from "./questions.ts"
import { type Draft, type Progress, senderOf, Unreadable } from "./send.ts"
import { blockOf, letterheadOf, show, showMessage, titleOf } from "./show.ts"
import { browserLanguage, dateAndTime, lastDay, speak, words } from "./words.ts"

type Link = { formId: string; secret: string; linkId: string; calls: Calls }

/** The letterhead and the person of the firm are known only after the form was open in this page. */
type Known = { content?: FormContent; unsent?: boolean }

const warn = (event: BeforeUnloadEvent) => {
  event.preventDefault()
  // An older browser asks only for this.
  event.returnValue = true
}
const warnBeforeLeaving = (needed: boolean) => (needed ? addEventListener : removeEventListener)("beforeunload", warn as EventListener)

async function start(): Promise<void> {
  // An older browser stops here, and old.ts says so to the person.
  if (!globalThis.crypto?.subtle || !AbortSignal.prototype.throwIfAborted) return
  document.documentElement.dataset.started = ""
  // Another link of the same form changes only the part after "#", and the browser would stay on this page.
  addEventListener("hashchange", () => location.reload())
  speak(browserLanguage())
  const address = readLinkAddress(location.href)
  if (!address) return showMessage({ title: words.cutTitle, lines: [words.cut] })
  const token = await linkToken(address.formId, address.secret)
  await look({ ...address, linkId: await digest(fromBase64url(token)), calls: callsOf(token) })
}

/** Ask the relay for the state of the link and show it. */
async function look(link: Link, known: Known = {}): Promise<void> {
  try {
    await showState(link, await loaded(() => link.calls.view(), known), known)
  } catch (error) {
    // The relay refuses a call when the state changed after `view`.
    if (error instanceof Refused && (error.code === "answered" || error.code === "closed")) return look(link, known)
    warnBeforeLeaving(false)
    const letterhead = known.content?.letterhead
    if (error instanceof Refused) showMessage({ letterhead, title: words.unknownTitle, lines: [words.unknown] })
    else showMessage({ letterhead, title: words.brokenTitle, lines: [words.broken] })
  }
}

/** Load until the relay answers, and say so when there is no connection. */
function loaded<T>(run: () => Promise<T>, known: Known = {}): Promise<T> {
  let shown = false
  return untilAnswered(run, () => {
    if (shown) return
    shown = true
    // The wait for the next try ends early when the device is online again, and also with this button.
    const again = () => void dispatchEvent(new Event("online"))
    showMessage({ letterhead: known.content?.letterhead, title: words.offlineTitle, lines: [words.offline], again })
  })
}

async function showState(link: Link, view: LinkView, known: Known): Promise<void> {
  if (view.state === "open") return showOpen(link, view, await openedForm(link, view.key))
  const letterhead = known.content?.letterhead
  const unsent = known.unsent ? [words.notSent] : []
  if (view.state === "closed") showMessage({ letterhead, title: words.closedTitle, lines: [...unsent, words.closed] })
  else if (view.by === "you") showSent(view.answeredAt, known)
  else {
    const { answeredBy, writeTo } = await noticeOf(link, view)
    const lines = [words.otherOn(answeredBy, dateAndTime(view.answeredAt)), ...unsent, ...(writeTo ? [words.writeTo(writeTo)] : [])]
    showMessage({ letterhead, title: words.otherTitle, lines })
  }
  warnBeforeLeaving(false)
}

const openedForm = async ({ formId, secret, calls }: Link, key: string): Promise<OpenedForm> =>
  openForm({ formId, secret, key: fromBase64url(key), form: await loaded(calls.form) })

const noticeOf = ({ formId, secret }: Link, view: LinkView & { by: "other" }): Promise<Notice> =>
  openNotice({ formId, secret, key: fromBase64url(view.key), answeredLinkId: view.linkId, notice: fromBase64url(view.notice) })

const showSent = (answeredAt: string, { content }: Known) =>
  showMessage({ letterhead: content?.letterhead, title: words.sentTitle, lines: [words.sentOn(dateAndTime(answeredAt)), words.notAgain] })

function showOpen(link: Link, view: LinkView & { state: "open" }, { firmPublicKey, endsAt, content }: OpenedForm): void {
  speak(content.language)
  const { letterhead } = content
  // The relay can say another end than the firm. Then it is not clear who is right, so nothing goes out.
  if (view.endsAt !== endsAt)
    return showMessage({ letterhead, title: words.datesTitle, lines: [words.dates(content.from || letterhead.name)] })

  const sender = senderOf({ formId: link.formId, linkId: link.linkId, secret: link.secret, firmPublicKey }, link.calls)
  const fields: Field[] = []
  const around = {
    changed,
    allFiles: () => fields.flatMap((field) => field.files()),
    removed: sender.drop,
    fileBytes: content.fileBytes,
  }
  const parts = content.blocks.map((block) => {
    if (block.type !== "question") return blockOf(block)
    const field = fieldOf(block.question, around)
    fields.push(field)
    return field.node
  })
  const form = el("fieldset", { class: "form" }, ...parts)
  const required = questionsIn(content).filter((question) => question.required).length
  const count = el("p", { class: "small" })
  const problems = el("p", { class: "complaint", role: "alert" })
  const send = button("send", words.send, () => void sendAnswers())
  const atRest = [problems, send, count, el("p", { class: "small" }, `${words.stays} ${words.onlyFirm(letterhead.name)}`)]
  const end = el("div", { class: "end" }, ...atRest)
  show(letterheadOf(letterhead), ...titleOf(content, lastDay(endsAt)), form, end)
  changed()

  function isGiven(field: Field): boolean {
    const value = field.value()
    return Array.isArray(value) ? value.length > 0 : Boolean(value?.trim())
  }

  function changed(): void {
    const given = fields.filter((field) => field.question.required && isGiven(field)).length
    count.textContent = required ? words.given(given, required) : ""
    warnBeforeLeaving(fields.some(isGiven))
    problems.textContent = ""
  }

  function draftOf(): Draft {
    const draft: Draft = { values: {}, files: {} }
    for (const field of fields) {
      if (field.question.kind === "file") draft.files[field.question.id] = field.files()
      else draft.values[field.question.id] = isGiven(field) ? field.value() : null
    }
    return draft
  }

  async function sendAnswers(): Promise<void> {
    const wrong = fields.filter((field) => field.check())
    if (wrong.length) {
      problems.textContent = words.problems(wrong.length)
      return wrong[0]!.focus()
    }
    const cancel = new AbortController()
    const state = sendingState(() => cancel.abort())
    form.disabled = true
    end.replaceChildren(state.node)
    state.node.focus()
    warnBeforeLeaving(true)
    try {
      const answeredAt = await sender.send(draftOf(), cancel.signal, state.report, state.waiting)
      warnBeforeLeaving(false)
      showSent(answeredAt, { content })
    } catch (error) {
      if (error instanceof Refused && ["answered", "closed", "not_found"].includes(error.code)) return look(link, { content, unsent: true })
      form.disabled = false
      end.replaceChildren(...atRest)
      if (!cancel.signal.aborted) problems.textContent = messageOf(error)
      send.focus()
    }
  }

  function messageOf(error: unknown): string {
    if (error instanceof Unreadable) return words.unreadable(error.file.name)
    if (error instanceof Refused && (error.code === "quota" || error.code === "too_large")) return words.tooMuch
    return words.failed
  }
}

/** The part that stands in place of the button while the answers go out. */
function sendingState(cancelled: () => void) {
  const stage = el("p", { class: "stage", "aria-live": "polite" })
  const wait = el("p", { class: "complaint", "aria-live": "polite" })
  const bar = el("progress", { max: "1", value: "0" })
  const cancel = button("again", words.cancel, cancelled)
  const node = el("div", { class: "sending", tabindex: "-1" }, stage, bar, wait, cancel)
  let said = ""
  return {
    node,
    waiting: (lost: boolean) => wait.replaceChildren(lost ? words.waiting : ""),
    report(progress: Progress) {
      const text = progress.stage === "file" ? words.sendingFile(progress.at, progress.all, progress.name) : words.sendingAnswer
      // A screen reader says each change of the text, so the text changes only with the file.
      if (text !== said) stage.textContent = said = text
      if (progress.stage === "file") bar.value = progress.share
      else bar.removeAttribute("value")
      cancel.hidden = progress.stage === "answer"
      wait.replaceChildren()
      bar.setAttribute("aria-label", text)
    },
  }
}

void start()
