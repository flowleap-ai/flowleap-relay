// The store of the relay: one SQLite database and one folder of uploads, on one volume. It holds sealed bytes, ids, sizes and times.
//
// A form is `open` until one of three things happens: a link answers it (`answered`), the firm withdraws it (`withdrawn`), or its end comes.
// `answered` becomes `confirmed` when the firm says that it has the answer. Each change is one transaction, so of two answers one wins.
//
// The row of an upload is written after its file is whole and on the disk. A file with no row is no upload: `sweep` deletes it.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import { createWriteStream, closeSync, fsyncSync, mkdirSync, openSync, readdirSync, rmSync, statfsSync } from "node:fs"
import { join } from "node:path"
import type { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { DatabaseSync, type SQLInputValue } from "node:sqlite"
import { type AnswerPost, DIGEST, type FormPost } from "./bodies.ts"
import type { Limits } from "./limits.ts"
import { Refusal } from "./refusal.ts"

const DAY = 24 * 60 * 60 * 1000
const HOUR = 60 * 60 * 1000
/** The clock on the wall may run this far ahead of the time that passed, before a sweep trusts it less than its last sweep. */
const CLOCK_JUMP = HOUR

const SCHEMA = `
  CREATE TABLE credentials (
    id TEXT PRIMARY KEY,
    secret_hash BLOB NOT NULL,
    created_at INTEGER NOT NULL,
    ended_at INTEGER,
    last_event INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE TABLE forms (
    id TEXT PRIMARY KEY,
    credential_id TEXT NOT NULL REFERENCES credentials,
    state TEXT NOT NULL CHECK (state IN ('open', 'answered', 'confirmed', 'withdrawn')),
    post_hash TEXT NOT NULL,
    ends_at INTEGER NOT NULL,
    delete_at INTEGER NOT NULL,
    bytes INTEGER NOT NULL,
    answered_at INTEGER,
    answered_link TEXT,
    answer_hash TEXT,
    answer BLOB,
    form BLOB
  ) STRICT;
  CREATE INDEX forms_of_credential ON forms (credential_id, bytes);
  CREATE INDEX forms_to_delete ON forms (delete_at);
  CREATE TABLE links (
    id TEXT PRIMARY KEY,
    form_id TEXT NOT NULL REFERENCES forms ON DELETE CASCADE,
    opened_at INTEGER,
    withdrawn_at INTEGER,
    key BLOB,
    notice BLOB
  ) STRICT;
  CREATE INDEX links_of_form ON links (form_id);
  CREATE TABLE files (
    stored_as TEXT PRIMARY KEY,
    credential_id TEXT NOT NULL REFERENCES credentials,
    form_id TEXT NOT NULL REFERENCES forms ON DELETE CASCADE,
    link_id TEXT NOT NULL REFERENCES links ON DELETE CASCADE,
    id TEXT NOT NULL,
    size INTEGER NOT NULL,
    hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (link_id, id)
  ) STRICT;
  CREATE INDEX files_of_credential ON files (credential_id, size);
  CREATE INDEX files_of_form ON files (form_id, size);
  CREATE TABLE events (
    credential_id TEXT NOT NULL REFERENCES credentials,
    seq INTEGER NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('opened', 'answered', 'expired')),
    form_id TEXT NOT NULL,
    link_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (credential_id, seq)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX events_of_form ON events (form_id);
  CREATE INDEX events_expired ON events (at) WHERE type = 'expired';
  CREATE TABLE sweeps (last_at INTEGER NOT NULL) STRICT;
  PRAGMA user_version = 1;
`

type State = "open" | "answered" | "confirmed" | "withdrawn"

type FormRow = {
  id: string
  credential_id: string
  state: State
  post_hash: string
  ends_at: number
  /** The sealed form and the sealed answer. */
  bytes: number
  answered_at: number | null
  answered_link: string | null
  answer_hash: string | null
}

/** One link with its form: what each call of a person needs. */
export type Link = Omit<FormRow, "id" | "post_hash"> & {
  id: string
  form_id: string
  opened_at: number | null
  withdrawn_at: number | null
}

/** What a caller proved: the credential, and which of its secrets. A change checks both again, because a body can arrive slowly. */
export type Credential = { id: string; secretHash: Uint8Array }

type FileRow = { stored_as: string; id: string; size: number; hash: string }

export type LinkView =
  | { state: "open"; endsAt: string; form: string; key: string }
  | { state: "answered"; answeredAt: string; by: "you" }
  | { state: "answered"; answeredAt: string; by: "other"; linkId: string; key: string; notice: string }
  | { state: "closed"; endsAt: string }

type OpenUpload = { storedAs: string; credentialId: string; formId: string; linkId: string; size: number }

const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data)
const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url")
const iso = (at: number) => new Date(at).toISOString()
const newId = () => randomBytes(16).toString("base64url")

/** What one sweep did. */
export type Swept = { forms: number; files: number; answersLost: number; clockJumped: boolean }

type StoreOptions = {
  data: string
  limits: Limits
  now: () => number
  /** A clock that nobody can set, in milliseconds. */
  monotonic?: () => number
}

export class Store {
  readonly limits: Limits
  readonly #now: () => number
  readonly #monotonic: () => number
  readonly #folder: string
  readonly #db: DatabaseSync
  readonly #uploads = new Set<OpenUpload>()
  /** The files of the rows that the change of this moment deleted. */
  #dropped: string[] = []

  /** The two clocks at the last sweep. At a start, the wall time is the one of the last sweep before it. */
  #lastSweep: { wall: number; monotonic: number }

  constructor({ data, limits, now, monotonic = () => performance.now() }: StoreOptions) {
    if (!data) throw new Error("RELAY_DATA does not name the folder of the relay")
    this.limits = limits
    this.#now = now
    this.#monotonic = monotonic
    this.#folder = join(data, "files")
    mkdirSync(this.#folder, { recursive: true, mode: 0o700 })
    this.#db = new DatabaseSync(join(data, "relay.db"), { timeout: 5000 })
    // secure_delete writes zeros over a deleted value. The journal of the other modes keeps old pages; TRUNCATE empties it at each commit.
    this.#db.exec("PRAGMA secure_delete = ON; PRAGMA journal_mode = TRUNCATE; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON")
    this.#change(() => {
      const version = this.#db.prepare("PRAGMA user_version").get()!.user_version
      if (version === 0) this.#db.exec(SCHEMA)
      else if (version !== 1) throw new Error("the database is of a later version of the relay")
    })
    const last = this.#get<{ last_at: number }>("SELECT last_at FROM sweeps")
    this.#lastSweep = { wall: last?.last_at ?? now(), monotonic: monotonic() }
  }

  close(): void {
    this.#db.close()
  }

  /** Throws when the database does not answer. */
  check(): void {
    this.#db.prepare("SELECT 1 FROM credentials LIMIT 1").get()
  }

  // The credentials. Only the operator changes them (src/cli.ts).

  createCredential(): string {
    const id = newId()
    const secret = randomBytes(32)
    this.#run("INSERT INTO credentials (id, secret_hash, created_at) VALUES (?, ?, ?)", id, sha256(secret).digest(), this.#now())
    return `relay1.${id}.${base64url(secret)}`
  }

  /** A new secret for the same firm: the old one stops at once, and the forms stay. */
  renewCredential(id: string): string {
    const secret = randomBytes(32)
    const changed = this.#run("UPDATE credentials SET secret_hash = ? WHERE id = ? AND ended_at IS NULL", sha256(secret).digest(), id)
    if (!changed) throw new Error("no active credential has this id")
    return `relay1.${id}.${base64url(secret)}`
  }

  /** The firm and each of its links stop at once, and its forms are deleted. */
  endCredential(id: string, options = { deleteAnswers: false }): void {
    this.#change(() => {
      const waiting = this.#answersNotConfirmed(id)
      if (waiting && !options.deleteAnswers)
        throw new Error(`${waiting} answer(s) wait for the firm. Add --delete-answers to delete them with the credential`)
      if (!this.#run("UPDATE credentials SET ended_at = ? WHERE id = ? AND ended_at IS NULL", this.#now(), id))
        throw new Error("no active credential has this id")
      this.#dropFiles("credential_id = ?", id)
      this.#run("DELETE FROM forms WHERE credential_id = ?", id)
      this.#run("DELETE FROM events WHERE credential_id = ?", id)
    })
  }

  credentials(): { id: string; createdAt: string; endedAt: string | null; forms: number; answersNotConfirmed: number }[] {
    const rows = this.#all<{ id: string; created_at: number; ended_at: number | null }>("SELECT * FROM credentials ORDER BY created_at, id")
    return rows.map((row) => ({
      id: row.id,
      createdAt: iso(row.created_at),
      endedAt: row.ended_at === null ? null : iso(row.ended_at),
      forms: this.#number("SELECT count(*) AS n FROM forms WHERE credential_id = ?", row.id),
      answersNotConfirmed: this.#answersNotConfirmed(row.id),
    }))
  }

  #answersNotConfirmed(credentialId: string): number {
    return this.#number("SELECT count(*) AS n FROM forms WHERE credential_id = ? AND state = 'answered'", credentialId)
  }

  // The calls of a firm.

  /** The credential that a caller proves, or null. */
  credentialOf(bearer: string): Credential | null {
    const [version, id, secret, ...rest] = bearer.split(".")
    if (version !== "relay1" || !id || !secret || rest.length) return null
    const credential = { id, secretHash: sha256(Buffer.from(secret, "base64url")).digest() }
    return this.#isActive(credential) ? credential : null
  }

  #isActive({ id, secretHash }: Credential): boolean {
    const row = this.#get<{ secret_hash: Uint8Array }>("SELECT secret_hash FROM credentials WHERE id = ? AND ended_at IS NULL", id)
    return row !== null && timingSafeEqual(row.secret_hash, secretHash)
  }

  /** A change of a firm. The operator can end or renew the credential at any time before it. */
  #changeOf<T>(credential: Credential, work: () => T): T {
    return this.#change(() => {
      if (!this.#isActive(credential)) throw new Refusal("unauthorized")
      return work()
    })
  }

  post(credential: Credential, formId: string, post: FormPost): { created: boolean; state: State } {
    const credentialId = credential.id
    const { endsAt, form, links } = post
    const hash = sha256(
      JSON.stringify([endsAt, base64url(form), links.map((link) => [link.id, base64url(link.key), base64url(link.notice)])]),
    )
    const postHash = hash.digest("base64url")
    return this.#changeOf(credential, () => {
      const known = this.#get<FormRow>("SELECT credential_id, state, post_hash FROM forms WHERE id = ?", formId)
      if (known) {
        if (known.credential_id !== credentialId || known.post_hash !== postHash) throw new Refusal("conflict")
        return { created: false, state: known.state }
      }
      const now = this.#now()
      if (endsAt <= now || endsAt > now + this.limits.daysAhead * DAY) throw new Refusal("invalid")
      if (links.some((link) => this.#get("SELECT 1 FROM links WHERE id = ?", link.id))) throw new Refusal("conflict")
      const forms = this.#number("SELECT count(*) AS n FROM forms WHERE credential_id = ?", credentialId)
      if (forms >= this.limits.formsPerCredential) throw new Refusal("quota")
      this.#checkRoom(credentialId, form.length)
      this.#run(
        `INSERT INTO forms (id, credential_id, state, post_hash, ends_at, delete_at, bytes, form) VALUES (?, ?, 'open', ?, ?, ?, ?, ?)`,
        ...[formId, credentialId, postHash, endsAt, endsAt + this.limits.daysAfterEnd * DAY, form.length, form],
      )
      for (const { id, key, notice } of links)
        this.#run("INSERT INTO links (id, form_id, key, notice) VALUES (?, ?, ?, ?)", id, formId, key, notice)
      return { created: true, state: "open" }
    })
  }

  events(credentialId: string, after: number) {
    // The relay lost its data, or an old copy of its volume came back. New events would hide behind this place.
    if (after > this.#number("SELECT last_event AS n FROM credentials WHERE id = ?", credentialId)) throw new Refusal("unknown_place")
    const most = this.limits.eventsPerPage
    const rows = this.#all<{ seq: number; type: string; form_id: string; link_id: string; at: number }>(
      "SELECT seq, type, form_id, link_id, at FROM events WHERE credential_id = ? AND seq > ? ORDER BY seq LIMIT ?",
      ...[credentialId, after, most + 1],
    )
    const events = rows.slice(0, most).map(({ seq, type, form_id, link_id, at }) => {
      return { seq, type, formId: form_id, linkId: link_id, at: iso(at) }
    })
    return { events, next: events.at(-1)?.seq ?? after, more: rows.length > most }
  }

  answer(credentialId: string, formId: string) {
    const form = this.#formOf(credentialId, formId)
    if (form.state === "open") throw new Refusal("not_answered")
    if (form.state !== "answered") throw new Refusal("gone")
    const { answer } = this.#get<{ answer: Uint8Array }>("SELECT answer FROM forms WHERE id = ?", formId)!
    const files = this.#all<{ id: string; size: number }>("SELECT id, size FROM files WHERE form_id = ? ORDER BY id", formId)
    return { linkId: form.answered_link, answeredAt: iso(form.answered_at!), answer: base64url(answer), files }
  }

  /** The place of a file of the sent answer. An upload that is not in an answer is not there for the firm. */
  file(credentialId: string, formId: string, fileId: string): { path: string; size: number } {
    if (this.#formOf(credentialId, formId).state !== "answered") throw new Refusal("not_found")
    const file = this.#get<FileRow>("SELECT stored_as, size FROM files WHERE form_id = ? AND id = ?", formId, fileId)
    if (!file) throw new Refusal("not_found")
    return { path: join(this.#folder, file.stored_as), size: file.size }
  }

  /**
   * The firm has the answer with this digest. Now the form, the answer and the files go. The other links keep their key, and the notice of
   * the link that answered stays, so that each of them can still show who answered.
   */
  confirm(credential: Credential, formId: string, digest: string): { state: State } {
    return this.#changeOf(credential, () => {
      const form = this.#formOf(credential.id, formId)
      if (!form.answer_hash) throw new Refusal("not_answered")
      if (form.answer_hash !== digest) throw new Refusal("conflict")
      if (form.state !== "answered") return { state: form.state }
      this.#run("UPDATE forms SET state = 'confirmed', form = NULL, answer = NULL, bytes = 0 WHERE id = ?", formId)
      this.#run("UPDATE links SET key = NULL WHERE id = ?", form.answered_link)
      this.#run("UPDATE links SET notice = NULL WHERE form_id = ? AND id <> ?", formId, form.answered_link)
      this.#dropFiles("form_id = ?", formId)
      return { state: "confirmed" }
    })
  }

  withdraw(credential: Credential, formId: string): { state: State } {
    return this.#changeOf(credential, () => {
      const { state } = this.#formOf(credential.id, formId)
      if (state === "answered") throw new Refusal("answered")
      this.#withdrawForm(formId)
      return { state: "withdrawn" }
    })
  }

  /** One link stops. An answer that it sent stays, and the last link of an open form takes the form with it. */
  withdrawLink(credential: Credential, formId: string, linkId: string): { state: State } {
    return this.#changeOf(credential, () => {
      const { state } = this.#formOf(credential.id, formId)
      const found = this.#run(
        "UPDATE links SET key = NULL, withdrawn_at = coalesce(withdrawn_at, ?) WHERE id = ? AND form_id = ?",
        ...[this.#now(), linkId, formId],
      )
      if (!found) throw new Refusal("not_found")
      if (state !== "open") return { state }
      this.#dropFiles("link_id = ?", linkId)
      if (this.#get("SELECT 1 FROM links WHERE form_id = ? AND withdrawn_at IS NULL", formId)) return { state }
      this.#withdrawForm(formId)
      return { state: "withdrawn" }
    })
  }

  #withdrawForm(formId: string): void {
    this.#run("UPDATE forms SET state = 'withdrawn', form = NULL, bytes = 0 WHERE id = ?", formId)
    this.#run("UPDATE links SET key = NULL, notice = NULL WHERE form_id = ?", formId)
    this.#dropFiles("form_id = ?", formId)
  }

  #formOf(credentialId: string, formId: string): FormRow {
    const form = this.#get<FormRow>(
      "SELECT id, state, ends_at, bytes, answered_at, answered_link, answer_hash FROM forms WHERE id = ? AND credential_id = ?",
      ...[formId, credentialId],
    )
    if (!form) throw new Refusal("not_found")
    return form
  }

  // The calls of a person.

  /** The link that a caller proves with its token. The store has only the digest of the token, which is the id of the link. */
  linkOf(token: string): Link | null {
    return DIGEST.test(token) ? this.#link(sha256(Buffer.from(token, "base64url")).digest("base64url")) : null
  }

  #link(id: string): Link | null {
    return this.#get<Link>(
      `SELECT links.id, form_id, opened_at, withdrawn_at, credential_id, state, ends_at, bytes, answered_at, answered_link, answer_hash
       FROM links JOIN forms ON forms.id = form_id WHERE links.id = ?`,
      id,
    )
  }

  /** What the page of this link shows. "closed" does not say if the firm withdrew the link or if its end came. */
  view(link: Link): LinkView {
    const state = this.#stateFor(link)
    if (state === "closed") return { state, endsAt: iso(link.ends_at) }
    if (state === "answered") return this.#answeredView(link)
    if (link.opened_at === null)
      this.#change(() => {
        this.#openLink(link.id)
        this.#run("UPDATE links SET opened_at = ? WHERE id = ?", this.#now(), link.id)
        this.#addEvent(link, "opened")
      })
    const row = this.#get<{ form: Uint8Array; key: Uint8Array }>(
      "SELECT form, key FROM forms JOIN links ON form_id = forms.id WHERE links.id = ?",
      link.id,
    )!
    return { state, endsAt: iso(link.ends_at), form: base64url(row.form), key: base64url(row.key) }
  }

  #answeredView(link: Link): LinkView {
    const answeredAt = iso(link.answered_at!)
    const linkId = link.answered_link!
    if (linkId === link.id) return { state: "answered", answeredAt, by: "you" }
    const { key } = this.#get<{ key: Uint8Array }>("SELECT key FROM links WHERE id = ?", link.id)!
    const { notice } = this.#get<{ notice: Uint8Array }>("SELECT notice FROM links WHERE id = ?", linkId)!
    return { state: "answered", answeredAt, by: "other", linkId, key: base64url(key), notice: base64url(notice) }
  }

  #stateFor(link: Link): "open" | "answered" | "closed" {
    if (link.withdrawn_at !== null || link.state === "withdrawn") return "closed"
    if (link.state !== "open") return "answered"
    return link.ends_at <= this.#now() ? "closed" : "open"
  }

  /** The link as it is now, if it can still send something. */
  #openLink(id: string): Link {
    const link = this.#link(id)
    if (!link) throw new Refusal("not_found")
    const state = this.#stateFor(link)
    if (state !== "open") throw new Refusal(state)
    return link
  }

  async upload(link: Link, fileId: string, size: number, content: Readable): Promise<{ created: boolean }> {
    const { credential_id: credentialId, form_id: formId } = this.#openLink(link.id)
    if (size > this.limits.fileBytes) throw new Refusal("too_large")
    const hash = createHash("sha256")
    const known = this.#get<FileRow>("SELECT hash FROM files WHERE link_id = ? AND id = ?", link.id, fileId)
    if (known) {
      // Only read it: a repeat takes no room, so it must not write to the disk.
      for await (const part of content) hash.update(part)
      if (hash.digest("base64url") !== known.hash) throw new Refusal("conflict")
      return { created: false }
    }
    this.#checkUpload(link, size)
    const upload = { storedAs: newId(), credentialId, formId, linkId: link.id, size }
    const path = join(this.#folder, upload.storedAs)
    // An open upload counts as stored, so uploads at the same time cannot pass a limit together.
    this.#uploads.add(upload)
    let kept = false
    try {
      const hashed = async function* (parts: AsyncIterable<Buffer>) {
        for await (const part of parts) {
          hash.update(part)
          yield part
        }
      }
      await pipeline(content, hashed, createWriteStream(path, { flags: "wx", mode: 0o600, flush: true }))
      this.#flushFolder()
      kept = this.#addFile(upload, fileId, hash.digest("base64url"))
      return { created: kept }
    } finally {
      this.#uploads.delete(upload)
      if (!kept) rmSync(path, { force: true })
    }
  }

  /** False when the relay has the same upload already. */
  #addFile({ storedAs, credentialId, formId, linkId, size }: OpenUpload, fileId: string, hash: string): boolean {
    return this.#change(() => {
      this.#openLink(linkId)
      const known = this.#get<FileRow>("SELECT hash FROM files WHERE link_id = ? AND id = ?", linkId, fileId)
      if (known && known.hash !== hash) throw new Refusal("conflict")
      if (known) return false
      this.#run(
        "INSERT INTO files (stored_as, credential_id, form_id, link_id, id, size, hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        ...[storedAs, credentialId, formId, linkId, fileId, size, hash, this.#now()],
      )
      return true
    })
  }

  #checkUpload(link: Link, size: number): void {
    const open = [...this.#uploads]
    const ofLink = open.filter((upload) => upload.linkId === link.id)
    const files = this.#number("SELECT count(*) AS n FROM files WHERE link_id = ?", link.id)
    if (files + ofLink.length >= this.limits.filesPerLink) throw new Refusal("quota")
    const linkBytes = this.#number("SELECT coalesce(sum(size), 0) AS n FROM files WHERE link_id = ?", link.id)
    if (linkBytes + total(ofLink) + size > this.limits.bytesPerLink) throw new Refusal("quota")
    const formBytes = this.#number("SELECT coalesce(sum(size), 0) AS n FROM files WHERE form_id = ?", link.form_id)
    const ofForm = open.filter((upload) => upload.formId === link.form_id)
    if (formBytes + total(ofForm) + size > this.limits.bytesPerForm) throw new Refusal("quota")
    this.#checkRoom(link.credential_id, size)
  }

  /** The room of a firm and of the volume. An answer does not ask for it, so an answer is never refused for room. */
  #checkRoom(credentialId: string, size: number): void {
    const stored =
      this.#number("SELECT coalesce(sum(bytes), 0) AS n FROM forms WHERE credential_id = ?", credentialId) +
      this.#number("SELECT coalesce(sum(size), 0) AS n FROM files WHERE credential_id = ?", credentialId) +
      total([...this.#uploads].filter((upload) => upload.credentialId === credentialId))
    if (stored + size > this.limits.bytesPerCredential) throw new Refusal("quota")
    const { bavail, bsize } = statfsSync(this.#folder)
    if (bavail * bsize - total([...this.#uploads]) - size < this.limits.freeBytes) throw new Refusal("relay_full")
  }

  removeUpload(link: Link, fileId: string): void {
    this.#change(() => {
      this.#openLink(link.id)
      this.#dropFiles("link_id = ? AND id = ?", link.id, fileId)
    })
  }

  /** Refuse a link that can send no answer, before its body arrives. The link that answered may repeat its answer. */
  checkAnswer(link: Link): void {
    if (link.answered_link !== link.id) this.#openLink(link.id)
  }

  /** The first answer wins. The same answer again, for example after a lost response, gives the same result. */
  sendAnswer(link: Link, { answer, files }: AnswerPost): LinkView {
    const hash = sha256(answer).digest("base64url")
    return this.#change(() => {
      const now = this.#link(link.id)
      // Also when the firm withdrew the link later: the person must hear that the answer arrived.
      if (now?.answered_link === link.id && now.answer_hash === hash) return this.#answeredView(now)
      this.#openLink(link.id)
      const uploaded = this.#all<FileRow>("SELECT id FROM files WHERE link_id = ?", link.id).map((file) => file.id)
      if (files.some((id) => !uploaded.includes(id))) throw new Refusal("file_missing")
      this.#run(
        `UPDATE forms SET state = 'answered', answered_at = ?, answered_link = ?, answer_hash = ?, answer = ?, bytes = bytes + ? WHERE id = ?`,
        ...[this.#now(), link.id, hash, answer, answer.length, link.form_id],
      )
      this.#addEvent(link, "answered")
      this.#dropFiles(
        "form_id = ? AND NOT (link_id = ? AND id IN (SELECT value FROM json_each(?)))",
        ...[link.form_id, link.id, JSON.stringify(files)],
      )
      return this.#answeredView(this.#link(link.id)!)
    })
  }

  // Deletion.

  /**
   * Delete each form 7 days after its end, each upload that no answer took, and each file with no row. An answer that the firm did not
   * confirm goes too, and the firm gets the event "expired".
   */
  sweep(): Swept {
    const clockJumped = this.#clockJumped()
    const deleted = clockJumped ? { forms: 0, files: 0, answersLost: 0 } : this.#change(() => this.#deleteOld())
    const known = new Set(this.#all<FileRow>("SELECT stored_as FROM files").map((file) => file.stored_as))
    for (const upload of this.#uploads) known.add(upload.storedAs)
    const lost = readdirSync(this.#folder).filter((name) => !known.has(name))
    this.#deleteFromDisk(lost)
    return { ...deleted, files: deleted.files + lost.length, clockJumped }
  }

  /** A wrong clock must not delete what is still needed: after a jump ahead, one sweep deletes nothing, and the next one goes on. */
  #clockJumped(): boolean {
    const now = { wall: this.#now(), monotonic: this.#monotonic() }
    const ahead = now.wall - this.#lastSweep.wall - (now.monotonic - this.#lastSweep.monotonic)
    this.#lastSweep = now
    this.#change(() => {
      if (!this.#run("UPDATE sweeps SET last_at = ?", now.wall)) this.#run("INSERT INTO sweeps VALUES (?)", now.wall)
    })
    return ahead > CLOCK_JUMP
  }

  #deleteOld(): { forms: number; files: number; answersLost: number } {
    const now = this.#now()
    const answers = this.#all<{ credential_id: string; form_id: string; id: string }>(
      "SELECT credential_id, id AS form_id, answered_link AS id FROM forms WHERE delete_at <= ? AND state = 'answered'",
      now,
    )
    const old = this.#dropFiles("form_id IN (SELECT id FROM forms WHERE delete_at <= ?)", now)
    const unused = this.#dropFiles(
      "created_at <= ? AND form_id IN (SELECT id FROM forms WHERE state = 'open')",
      now - this.limits.uploadHours * HOUR,
    )
    this.#run("DELETE FROM events WHERE form_id IN (SELECT id FROM forms WHERE delete_at <= ?)", now)
    this.#run("DELETE FROM events WHERE type = 'expired' AND at <= ?", now - this.limits.expiredEventDays * DAY)
    const forms = this.#run("DELETE FROM forms WHERE delete_at <= ?", now)
    for (const answer of answers) this.#addEvent(answer, "expired")
    return { forms, files: old + unused, answersLost: answers.length }
  }

  /** Delete the rows of these uploads, in a change. The files go after its commit: a crash between the two leaves files for `sweep`. */
  #dropFiles(where: string, ...values: SQLInputValue[]): number {
    const files = this.#all<FileRow>(`DELETE FROM files WHERE ${where} RETURNING stored_as`, ...values)
    this.#dropped.push(...files.map((file) => file.stored_as))
    return files.length
  }

  #deleteFromDisk(names: string[]): void {
    for (const name of names) rmSync(join(this.#folder, name), { force: true })
    if (names.length) this.#flushFolder()
  }

  #flushFolder(): void {
    const folder = openSync(this.#folder, "r")
    fsyncSync(folder)
    closeSync(folder)
  }

  #addEvent(link: { credential_id: string; form_id: string; id: string }, type: "opened" | "answered" | "expired"): void {
    const { last_event: seq } = this.#get<{ last_event: number }>(
      "UPDATE credentials SET last_event = last_event + 1 WHERE id = ? RETURNING last_event",
      link.credential_id,
    )!
    this.#run(
      "INSERT INTO events (credential_id, seq, type, form_id, link_id, at) VALUES (?, ?, ?, ?, ?, ?)",
      ...[link.credential_id, seq, type, link.form_id, link.id, this.#now()],
    )
  }

  // The database.

  #change<T>(work: () => T): T {
    this.#dropped = []
    this.#db.exec("BEGIN IMMEDIATE")
    try {
      const result = work()
      this.#db.exec("COMMIT")
      this.#deleteFromDisk(this.#dropped)
      return result
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec("ROLLBACK")
      throw error
    }
  }

  #get<T>(sql: string, ...values: SQLInputValue[]): T | null {
    return (this.#db.prepare(sql).get(...values) as T | undefined) ?? null
  }

  #all<T>(sql: string, ...values: SQLInputValue[]): T[] {
    return this.#db.prepare(sql).all(...values) as T[]
  }

  #run(sql: string, ...values: SQLInputValue[]): number {
    return Number(this.#db.prepare(sql).run(...values).changes)
  }

  #number(sql: string, ...values: SQLInputValue[]): number {
    return this.#get<{ n: number }>(sql, ...values)!.n
  }
}

const total = (uploads: OpenUpload[]) => uploads.reduce((sum, upload) => sum + upload.size, 0)
