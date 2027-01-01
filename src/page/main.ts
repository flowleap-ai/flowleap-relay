// The page of the person: it opens the form with the secret of the link, takes the answers and sends them encrypted. The secret and the
// answers are only in the memory of this page. PROTOCOL.md, "The rules for the page", says what it must do.
import { digest, fromBase64url, linkToken, type Notice, openForm, openNotice, type OpenedForm, readLinkAddress } from "../crypto/index.ts"
import { type FormContent, problemOf, questionsIn } from "../form/index.ts"
import { type Calls, callsOf, type LinkView, pause, Refused, untilAnswered } from "./calls.ts"
import { button, el } from "./dom.ts"
import { type Field, fieldOf } from "./questions.ts"
import { type Draft, type Progress, senderOf, Unreadable } from "./send.ts"
import { blockOf, keptOf, letterheadOf, show, showMessage, titleOf } from "./show.ts"
import { browserLanguage, dateAndTime, lastDay, speak, words } from "./words.ts"

type Link = { formId: string; secret: string; linkId: string; calls: Calls }

/** Answers that the relay did not take. The person must hear it in each state that follows, and must not lose them. */
type Unsent = { content: FormContent; kept: HTMLElement /** Show the form again, as it was. */; back: () => void }

/** A relay can say "open" and then refuse the form, once for each change. More often is a fault of the relay. */
const LOOKS = 3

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
async function look(link: Link, unsent?: Unsent): Promise<void> {
  for (let looks = 1; ; looks++)
    try {
      return await showState(link, await loaded(() => link.calls.view(), unsent), unsent)
    } catch (error) {
      if (!(error instanceof Refused)) return say(unsent, words.brokenTitle, [words.broken])
      if (error.code === "not_found") return say(unsent, words.unknownTitle, [words.unknown])
      if (unsent) return unsent.back()
      // The relay refuses the form when the state changed after `view`.
      if ((error.code !== "answered" && error.code !== "closed") || looks === LOOKS)
        return say(undefined, words.refusedTitle, [words.refused], () => void look(link))
      await pause(looks)
    }
}

/** One message in place of the form. Answers that did not go out stay below it, and the browser warns before they are lost. */
function say(unsent: Unsent | undefined, title: string, lines: string[], again?: () => void): void {
  const said = unsent ? [words.notSent, ...lines] : lines
  showMessage({ letterhead: unsent?.content.letterhead, title, lines: said, again, below: unsent?.kept })
  warnBeforeLeaving(Boolean(unsent))
}

/** Load until the relay answers, and say so when there is no connection. */
function loaded<T>(run: () => Promise<T>, unsent?: Unsent): Promise<T> {
  let shown = false
  return untilAnswered(run, () => {
    if (shown) return
    shown = true
    // The wait for the next try ends early when the device is online again, and also with this button.
    say(unsent, words.offlineTitle, [words.offline], () => void dispatchEvent(new Event("online")))
  })
}

async function showState(link: Link, view: LinkView, unsent: Unsent | undefined): Promise<void> {
  if (view.state === "open") return unsent ? unsent.back() : showOpen(link, view, await openedForm(link, view.key))
  if (view.state === "closed") return say(unsent, words.closedTitle, [words.closed])
  const at = dateAndTime(view.answeredAt)
  if (view.by === "other") {
    const { answeredBy, writeTo } = await noticeOf(link, view)
    return say(unsent, words.otherTitle, [words.otherOn(answeredBy, at), ...(writeTo ? [words.writeTo(writeTo)] : [])])
  }
  // This link sent an answer, but not from this page as it is now: another tab, a page before a reload, or another person with the link.
  const from = unsent?.content.from
  say(unsent, words.otherTitle, [words.sameLinkOn(at), ...(unsent ? (from ? [words.writeTo(from)] : []) : [words.notAgain, words.notYou])])
}

const openedForm = async ({ formId, secret, calls }: Link, key: string): Promise<OpenedForm> =>
  openForm({ formId, secret, key: fromBase64url(key), form: await loaded(calls.form) })

const noticeOf = ({ formId, secret }: Link, view: LinkView & { by: "other" }): Promise<Notice> =>
  openNotice({ formId, secret, key: fromBase64url(view.key), answeredLinkId: view.linkId, notice: fromBase64url(view.notice) })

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
  const page = [letterheadOf(letterhead), ...titleOf(content, lastDay(endsAt)), form, end]
  show(...page)
  changed()

  /** Words that nobody can see are no answer, as for a question that must have one. */
  function isGiven(field: Field): boolean {
    return problemOf({ ...field.question, required: true }, field.value()) !== "required"
  }

  function changed(): void {
    const given = fields.filter((field) => field.question.required && isGiven(field)).length
    count.textContent = required ? words.given(given, required) : ""
    warnBeforeLeaving(fields.some(isGiven))
    problems.textContent = ""
    // The count of the question below the form is old now.
    if (!form.disabled && !send.isConnected) end.replaceChildren(...atRest)
  }

  function draftOf(): Draft {
    const draft: Draft = { values: {}, files: {} }
    for (const field of fields) {
      if (field.question.kind === "file") draft.files[field.question.id] = field.files()
      else draft.values[field.question.id] = isGiven(field) ? field.value() : null
    }
    return draft
  }

  /** Nobody can change an answer that is sent, so the person says that the questions without one stay so. */
  function ask(empty: Field[]): void {
    const back = () => {
      end.replaceChildren(...atRest)
      empty[0]!.focus()
    }
    const node = el(
      "div",
      { class: "ask", role: "group", tabindex: "-1", "aria-labelledby": "ask-count ask-final" },
      el("p", { class: "stage", id: "ask-count" }, words.unanswered(empty.length)),
      el("p", { id: "ask-final" }, words.final),
      el(
        "div",
        { class: "acts" },
        button("send", words.goBack, back),
        button("again", words.sendAnyway, () => void sendAnswers(true)),
      ),
    )
    end.replaceChildren(node)
    node.focus()
  }

  async function sendAnswers(anyway = false): Promise<void> {
    const wrong = fields.filter((field) => field.check())
    if (wrong.length) {
      problems.textContent = words.problems(wrong.length)
      return wrong[0]!.focus()
    }
    const empty = fields.filter((field) => !isGiven(field))
    if (empty.length && empty.length === fields.length) {
      problems.textContent = words.noAnswer
      return empty[0]!.focus()
    }
    if (empty.length && !anyway) return ask(empty)
    const cancel = new AbortController()
    const cancelled = new Promise<never>((_, fail) => cancel.signal.addEventListener("abort", fail))
    const state = sendingState(() => cancel.abort())
    form.disabled = true
    end.replaceChildren(state.node)
    state.node.focus()
    warnBeforeLeaving(true)
    try {
      const chosen = fields.map((field) => field.files().length)
      state.report({ stage: "read" })
      await Promise.race([Promise.all(fields.map((field) => field.read())), cancelled])
      const unread = fields.filter((field, at) => field.files().length < chosen[at]!)
      if (unread.length) {
        unlock(words.problems(unread.length))
        return unread[0]!.focus()
      }
      const answeredAt = await sender.send(draftOf(), cancel.signal, state.report, state.waiting)
      warnBeforeLeaving(false)
      // The only word of success: the relay took these bytes.
      const lines = [words.sentOn(dateAndTime(answeredAt)), words.notAgain]
      showMessage({ letterhead, title: words.sentTitle, lines })
    } catch (error) {
      if (error instanceof Refused && ["answered", "closed", "not_found"].includes(error.code)) {
        const answers = fields.filter(isGiven).map((field) => ({ label: field.question.label, text: field.inWords() }))
        return look(link, { content, kept: keptOf(answers), back })
      }
      unlock(cancel.signal.aborted ? "" : messageOf(error))
      send.focus()
    }
  }

  function unlock(problem: string): void {
    form.disabled = false
    end.replaceChildren(...atRest)
    problems.textContent = problem
  }

  function back(): void {
    show(...page)
    unlock(words.failed)
    send.focus()
  }

  function messageOf(error: unknown): string {
    if (error instanceof Unreadable) return words.unreadable(error.file.name)
    // The page keeps to the limits of a usual relay. This one has smaller limits, no room at the moment, or a proxy with a limit.
    if (error instanceof Refused && error.code === "too_large") return words.tooLargeHere
    if (error instanceof Refused && ["quota", "file_missing"].includes(error.code)) return words.noRoom
    return words.failed
  }
}

function textOf(progress: Progress): string {
  if (progress.stage === "file") return words.sendingFile(progress.at, progress.all, progress.name)
  return progress.stage === "read" ? words.reading : words.sendingAnswer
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
      const text = textOf(progress)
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
