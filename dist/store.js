// The store of the relay: one SQLite database and one folder of files, on one volume. It holds sealed bytes, ids, sizes and times.
//
// A form is `open` until one of three things happens: a link answers it (`answered`), the firm withdraws it (`withdrawn`), or its end comes.
// `answered` becomes `confirmed` when the firm says that it has the answer. Each change is one transaction, so of two answers one wins.
//
// Each sealed form, answer and upload is a file, so a slow caller never holds a whole one in memory. A body that arrives also goes to a file
// first. The row of a file is written after the file is whole and on the disk. A file with no row is not stored: `sweep` deletes it.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createWriteStream, closeSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statfsSync, writeFileSync, } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { DatabaseSync } from "node:sqlite";
import { DIGEST } from "./bodies.js";
import { Refusal } from "./refusal.js";
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
/** The clock on the wall may run this far ahead of the time that passed, before a sweep trusts it less than its last sweep. */
const CLOCK_JUMP = HOUR;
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
    answered_at INTEGER,
    answered_link TEXT,
    answer_hash TEXT
  ) STRICT;
  CREATE INDEX forms_of_credential ON forms (credential_id);
  CREATE INDEX forms_open ON forms (credential_id) WHERE state = 'open';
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
  -- The id of an upload has 22 letters. The sealed form has the id 'form' and no link, and the sealed answer has the id 'answer'.
  CREATE TABLE files (
    stored_as TEXT PRIMARY KEY,
    credential_id TEXT NOT NULL REFERENCES credentials,
    form_id TEXT NOT NULL REFERENCES forms ON DELETE CASCADE,
    link_id TEXT REFERENCES links ON DELETE CASCADE,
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
    -- 1 while the firm must act on it: until it confirms the answer, and for a lost answer as long as the event is there.
    waiting INTEGER NOT NULL,
    PRIMARY KEY (credential_id, seq)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX events_of_form ON events (form_id);
  CREATE INDEX events_expired ON events (at) WHERE type = 'expired';
  CREATE INDEX events_waiting ON events (credential_id, seq) WHERE waiting = 1;
  CREATE TABLE sweeps (last_at INTEGER NOT NULL) STRICT;
  PRAGMA user_version = 1;
`;
const sha256 = (data) => createHash("sha256").update(data);
const base64url = (bytes) => Buffer.from(bytes).toString("base64url");
const iso = (at) => new Date(at).toISOString();
const newId = () => randomBytes(16).toString("base64url");
export class Store {
    limits;
    #now;
    #monotonic;
    #folder;
    #db;
    #bodies = new Set();
    /** The files of the rows that the change of this moment deleted. */
    #dropped = [];
    /** The two clocks at the last sweep. At a start, the wall time is the one of the last sweep before it. */
    #lastSweep;
    constructor({ data, limits, now, monotonic = () => performance.now() }) {
        if (!data)
            throw new Error("RELAY_DATA does not name the folder of the relay");
        this.limits = limits;
        this.#now = now;
        this.#monotonic = monotonic;
        this.#folder = join(data, "files");
        mkdirSync(this.#folder, { recursive: true, mode: 0o700 });
        this.#db = new DatabaseSync(join(data, "relay.db"), { timeout: 5000 });
        // secure_delete writes zeros over a deleted value. The journal of the other modes keeps old pages; TRUNCATE empties it at each commit.
        this.#db.exec("PRAGMA secure_delete = ON; PRAGMA journal_mode = TRUNCATE; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON");
        this.#change(() => {
            const version = this.#db.prepare("PRAGMA user_version").get().user_version;
            if (version === 0)
                this.#db.exec(SCHEMA);
            else if (version !== 1)
                throw new Error("the database is of a later version of the relay");
        });
        const last = this.#get("SELECT last_at FROM sweeps");
        this.#lastSweep = { wall: last?.last_at ?? now(), monotonic: monotonic() };
    }
    close() {
        this.#db.close();
    }
    /** Throws when the database does not answer. */
    check() {
        this.#db.prepare("SELECT 1 FROM credentials LIMIT 1").get();
    }
    // The credentials. Only the operator changes them (src/cli.ts).
    createCredential() {
        const id = newId();
        const secret = randomBytes(32);
        this.#run("INSERT INTO credentials (id, secret_hash, created_at) VALUES (?, ?, ?)", id, sha256(secret).digest(), this.#now());
        return `relay1.${id}.${base64url(secret)}`;
    }
    /** A new secret for the same firm: the old one stops at once, and the forms stay. */
    renewCredential(id) {
        const secret = randomBytes(32);
        const changed = this.#run("UPDATE credentials SET secret_hash = ? WHERE id = ? AND ended_at IS NULL", sha256(secret).digest(), id);
        if (!changed)
            throw new Error("no active credential has this id");
        return `relay1.${id}.${base64url(secret)}`;
    }
    /** The firm and each of its links stop at once, and its forms are deleted. */
    endCredential(id, options = { deleteAnswers: false }) {
        this.#change(() => {
            const waiting = this.#answersNotConfirmed(id);
            if (waiting && !options.deleteAnswers)
                throw new Error(`${waiting} answer(s) wait for the firm. Add --delete-answers to delete them with the credential`);
            if (!this.#run("UPDATE credentials SET ended_at = ? WHERE id = ? AND ended_at IS NULL", this.#now(), id))
                throw new Error("no active credential has this id");
            this.#dropFiles("credential_id = ?", id);
            this.#run("DELETE FROM forms WHERE credential_id = ?", id);
            this.#run("DELETE FROM events WHERE credential_id = ?", id);
        });
    }
    credentials() {
        const rows = this.#all("SELECT * FROM credentials ORDER BY created_at, id");
        return rows.map((row) => ({
            id: row.id,
            createdAt: iso(row.created_at),
            endedAt: row.ended_at === null ? null : iso(row.ended_at),
            forms: this.#number("SELECT count(*) AS n FROM forms WHERE credential_id = ?", row.id),
            answersNotConfirmed: this.#answersNotConfirmed(row.id),
        }));
    }
    #answersNotConfirmed(credentialId) {
        return this.#number("SELECT count(*) AS n FROM forms WHERE credential_id = ? AND state = 'answered'", credentialId);
    }
    // The calls of a firm.
    /** The credential that a caller proves, or null. */
    credentialOf(bearer) {
        const [version, id, secret, ...rest] = bearer.split(".");
        if (version !== "relay1" || !id || !secret || rest.length)
            return null;
        const credential = { id, secretHash: sha256(Buffer.from(secret, "base64url")).digest() };
        return this.#isActive(credential) ? credential : null;
    }
    #isActive({ id, secretHash }) {
        const row = this.#get("SELECT secret_hash FROM credentials WHERE id = ? AND ended_at IS NULL", id);
        return row !== null && timingSafeEqual(row.secret_hash, secretHash);
    }
    /** A change of a firm. The operator can end or renew the credential at any time before it. */
    #changeOf(credential, work) {
        return this.#change(() => {
            if (!this.#isActive(credential))
                throw new Refusal("unauthorized");
            return work();
        });
    }
    /** The body of a post. It also takes the room of the answer. A repeated post needs no room. */
    receivePost({ id }, formId, size, content) {
        const room = size + this.limits.answerBytes;
        if (!this.#get("SELECT 1 FROM forms WHERE id = ? AND credential_id = ?", formId, id))
            this.#checkRoom(id, room);
        return this.#receiveText({ credentialId: id }, room, content);
    }
    post(credential, formId, post) {
        const credentialId = credential.id;
        const { endsAt, form, links } = post;
        const hash = sha256(JSON.stringify([endsAt, base64url(form), links.map((link) => [link.id, base64url(link.key), base64url(link.notice)])]));
        const postHash = hash.digest("base64url");
        return this.#changeOf(credential, () => {
            const known = this.#get("SELECT credential_id, state, post_hash FROM forms WHERE id = ?", formId);
            if (known) {
                if (known.credential_id !== credentialId || known.post_hash !== postHash)
                    throw new Refusal("conflict");
                return { created: false, state: known.state };
            }
            const now = this.#now();
            if (endsAt <= now || endsAt > now + this.limits.daysAhead * DAY)
                throw new Refusal("invalid");
            if (links.some((link) => this.#get("SELECT 1 FROM links WHERE id = ?", link.id)))
                throw new Refusal("conflict");
            const forms = this.#number("SELECT count(*) AS n FROM forms WHERE credential_id = ?", credentialId);
            if (forms >= this.limits.formsPerCredential)
                throw new Refusal("quota");
            this.#run(`INSERT INTO forms (id, credential_id, state, post_hash, ends_at, delete_at) VALUES (?, ?, 'open', ?, ?, ?)`, ...[formId, credentialId, postHash, endsAt, endsAt + this.limits.daysAfterEnd * DAY]);
            this.#keep(form, { credentialId, formId }, "form");
            for (const { id, key, notice } of links)
                this.#run("INSERT INTO links (id, form_id, key, notice) VALUES (?, ?, ?, ?)", id, formId, key, notice);
            return { created: true, state: "open" };
        });
    }
    /**
     * One page of the events of a firm, or of those that wait for it. An old copy of the volume can give a new event a number that the firm
     * already saw, so the firm reads what waits from 0 each time. A new event has the highest number, so no page misses it.
     */
    events(credentialId, after, which = "all") {
        // An old copy of the volume came back. The firm reads again from 0 what the copy knows.
        if (after > this.#number("SELECT last_event AS n FROM credentials WHERE id = ?", credentialId))
            throw new Refusal("unknown_place");
        const most = this.limits.eventsPerPage;
        const rows = this.#all(`SELECT seq, type, form_id, link_id, at FROM events WHERE credential_id = ? AND seq > ?${which === "waiting" ? " AND waiting = 1" : ""} ORDER BY seq LIMIT ?`, ...[credentialId, after, most + 1]);
        const events = rows.slice(0, most).map(({ seq, type, form_id, link_id, at }) => {
            return { seq, type, formId: form_id, linkId: link_id, at: iso(at) };
        });
        return { events, next: events.at(-1)?.seq ?? after, more: rows.length > most };
    }
    answer(credentialId, formId) {
        const form = this.#answered(credentialId, formId);
        const files = this.#all("SELECT id, size FROM files WHERE form_id = ? AND id NOT IN ('form', 'answer') ORDER BY id", formId);
        return { linkId: form.answered_link, answeredAt: iso(form.answered_at), files };
    }
    answerBytes(credentialId, formId) {
        this.#answered(credentialId, formId);
        return this.#file(formId, "answer");
    }
    /** A file of the sent answer. An upload that is not in an answer is not there for the firm. */
    file(credentialId, formId, fileId) {
        this.#answered(credentialId, formId);
        return this.#file(formId, fileId);
    }
    /** The form with its answer, which waits for the firm. */
    #answered(credentialId, formId) {
        const form = this.#formOf(credentialId, formId);
        if (form.state === "open")
            throw new Refusal("not_answered");
        if (form.state !== "answered")
            throw new Refusal("gone");
        return form;
    }
    #file(formId, id) {
        const file = this.#get("SELECT stored_as, size FROM files WHERE form_id = ? AND id = ?", formId, id);
        if (!file)
            throw new Refusal("not_found");
        return { path: join(this.#folder, file.stored_as), size: file.size };
    }
    /**
     * The firm has the answer with this digest. Now the form, the answer and the files go. The other links keep their key, and the notice of
     * the link that answered stays, so that each of them can still show who answered.
     */
    confirm(credential, formId, digest) {
        return this.#changeOf(credential, () => {
            const form = this.#formOf(credential.id, formId);
            if (!form.answer_hash)
                throw new Refusal("not_answered");
            if (form.answer_hash !== digest)
                throw new Refusal("conflict");
            if (form.state !== "answered")
                return { state: form.state };
            this.#run("UPDATE forms SET state = 'confirmed' WHERE id = ?", formId);
            this.#run("UPDATE events SET waiting = 0 WHERE credential_id = ? AND form_id = ? AND type = 'answered'", credential.id, formId);
            this.#run("UPDATE links SET key = NULL WHERE id = ?", form.answered_link);
            this.#run("UPDATE links SET notice = NULL WHERE form_id = ? AND id <> ?", formId, form.answered_link);
            this.#dropFiles("form_id = ?", formId);
            return { state: "confirmed" };
        });
    }
    withdraw(credential, formId) {
        return this.#changeOf(credential, () => {
            const { state } = this.#formOf(credential.id, formId);
            if (state === "answered")
                throw new Refusal("answered");
            this.#withdrawForm(formId);
            return { state: "withdrawn" };
        });
    }
    /** One link stops. An answer that it sent stays, with its notice for the other links, and the last link of an open form takes the form with it. */
    withdrawLink(credential, formId, linkId) {
        return this.#changeOf(credential, () => {
            const { state, answered_link: answeredLink } = this.#formOf(credential.id, formId);
            const found = this.#run(`UPDATE links SET key = NULL, notice = CASE id WHEN ? THEN notice END, withdrawn_at = coalesce(withdrawn_at, ?)
         WHERE id = ? AND form_id = ?`, ...[answeredLink, this.#now(), linkId, formId]);
            if (!found)
                throw new Refusal("not_found");
            if (state !== "open")
                return { state };
            this.#dropFiles("link_id = ?", linkId);
            if (this.#get("SELECT 1 FROM links WHERE form_id = ? AND withdrawn_at IS NULL", formId))
                return { state };
            this.#withdrawForm(formId);
            return { state: "withdrawn" };
        });
    }
    #withdrawForm(formId) {
        this.#run("UPDATE forms SET state = 'withdrawn' WHERE id = ?", formId);
        this.#run("UPDATE links SET key = NULL, notice = NULL WHERE form_id = ?", formId);
        this.#dropFiles("form_id = ?", formId);
    }
    #formOf(credentialId, formId) {
        const form = this.#get("SELECT id, state, ends_at, answered_at, answered_link, answer_hash FROM forms WHERE id = ? AND credential_id = ?", ...[formId, credentialId]);
        if (!form)
            throw new Refusal("not_found");
        return form;
    }
    // The calls of a person.
    /** The link that a caller proves with its token. The store has only the digest of the token, which is the id of the link. */
    linkOf(token) {
        return DIGEST.test(token) ? this.#link(sha256(Buffer.from(token, "base64url")).digest("base64url")) : null;
    }
    #link(id) {
        return this.#get(`SELECT links.id, form_id, opened_at, withdrawn_at, credential_id, state, ends_at, answered_at, answered_link, answer_hash
       FROM links JOIN forms ON forms.id = form_id WHERE links.id = ?`, id);
    }
    /** What the page of this link shows. "closed" does not say if the firm withdrew the link or if its end came. */
    view(link) {
        const state = this.#stateFor(link);
        if (state === "closed")
            return { state, endsAt: iso(link.ends_at) };
        if (state === "answered")
            return this.#answeredView(link);
        if (link.opened_at === null)
            this.#change(() => {
                this.#openLink(link.id);
                this.#run("UPDATE links SET opened_at = ? WHERE id = ?", this.#now(), link.id);
                this.#addEvent(link, "opened");
            });
        const { key } = this.#get("SELECT key FROM links WHERE id = ?", link.id);
        return { state, endsAt: iso(link.ends_at), key: base64url(key) };
    }
    /** The sealed form. Only `view` gives the key for it, so `view` counts as the opening. */
    form(link) {
        this.#openLink(link.id);
        return this.#file(link.form_id, "form");
    }
    #answeredView(link) {
        const answeredAt = iso(link.answered_at);
        const linkId = link.answered_link;
        if (linkId === link.id)
            return { state: "answered", answeredAt, by: "you" };
        const { key } = this.#get("SELECT key FROM links WHERE id = ?", link.id);
        const { notice } = this.#get("SELECT notice FROM links WHERE id = ?", linkId);
        return { state: "answered", answeredAt, by: "other", linkId, key: base64url(key), notice: base64url(notice) };
    }
    #stateFor(link) {
        if (link.withdrawn_at !== null || link.state === "withdrawn")
            return "closed";
        if (link.state !== "open")
            return "answered";
        return link.ends_at <= this.#now() ? "closed" : "open";
    }
    /** The link as it is now, if it can still send something. */
    #openLink(id) {
        const link = this.#link(id);
        if (!link)
            throw new Refusal("not_found");
        const state = this.#stateFor(link);
        if (state !== "open")
            throw new Refusal(state);
        return link;
    }
    async upload(link, fileId, size, content) {
        const { credential_id: credentialId, form_id: formId } = this.#openLink(link.id);
        const known = this.#get("SELECT hash FROM files WHERE link_id = ? AND id = ?", link.id, fileId);
        if (known) {
            // Only read it: a repeat takes no room, so it must not write to the disk.
            const hash = createHash("sha256");
            for await (const part of content)
                hash.update(part);
            if (hash.digest("base64url") !== known.hash)
                throw new Refusal("conflict");
            return { created: false };
        }
        this.#change(() => this.#makeRoom(link, size));
        const owner = { credentialId, formId, linkId: link.id };
        const created = await this.#receive(owner, size, content, (storedAs, hash) => this.#addUpload(owner, { stored_as: storedAs, id: fileId, size, hash }));
        return { created };
    }
    /** False when the relay has the same upload already. */
    #addUpload(owner, file) {
        this.#flushFolder();
        return this.#change(() => {
            this.#openLink(owner.linkId);
            const known = this.#get("SELECT hash FROM files WHERE link_id = ? AND id = ?", owner.linkId, file.id);
            if (known && known.hash !== file.hash)
                throw new Refusal("conflict");
            if (!known)
                this.#addFile(owner, file);
            return !known;
        });
    }
    /** Write a body to a new file, part by part, so that a slow caller holds no memory. Without a true from `keep` the file goes again. */
    async #receive(owner, size, content, keep) {
        const body = { ...owner, storedAs: newId(), size };
        const path = join(this.#folder, body.storedAs);
        const hash = createHash("sha256");
        // An open body counts as stored, so bodies at the same time cannot pass a limit together.
        this.#bodies.add(body);
        let kept = false;
        try {
            const hashed = async function* (parts) {
                for await (const part of parts) {
                    hash.update(part);
                    yield part;
                }
            };
            await pipeline(content, hashed, createWriteStream(path, { flags: "wx", mode: 0o600, flush: true }));
            kept = keep(body.storedAs, hash.digest("base64url"));
            return kept;
        }
        finally {
            this.#bodies.delete(body);
            if (!kept)
                rmSync(path, { force: true });
        }
    }
    /** The text of a whole body. Only one is in memory at a time, because the caller uses it at once. */
    async #receiveText(owner, size, content) {
        let text = "";
        await this.#receive(owner, size, content, (storedAs) => {
            text = readFileSync(join(this.#folder, storedAs), "utf8");
            return false;
        });
        return text;
    }
    /** Write sealed bytes to a file of their own, in a change. If the change fails, the file has no row and `sweep` deletes it. */
    #keep(bytes, owner, id) {
        const file = { stored_as: newId(), id, size: bytes.length, hash: sha256(bytes).digest("base64url") };
        writeFileSync(join(this.#folder, file.stored_as), bytes, { flag: "wx", mode: 0o600, flush: true });
        this.#flushFolder();
        this.#addFile(owner, file);
    }
    #addFile({ credentialId, formId, linkId }, { stored_as, id, size, hash }) {
        this.#run("INSERT INTO files (stored_as, credential_id, form_id, link_id, id, size, hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", ...[stored_as, credentialId, formId, linkId ?? null, id, size, hash, this.#now()]);
    }
    /** Refuse an upload that has no room, or make its room. A refusal drops nothing, because all of this is one change. */
    #makeRoom(link, size) {
        const open = [...this.#bodies];
        this.#dropOldest(link.id, open.filter((upload) => upload.linkId === link.id), size);
        const formBytes = this.#number("SELECT coalesce(sum(size), 0) AS n FROM files WHERE form_id = ? AND link_id IS NOT NULL", link.form_id);
        const ofForm = open.filter((upload) => upload.formId === link.form_id);
        if (formBytes + total(ofForm) + size > this.limits.bytesPerForm)
            throw new Refusal("quota");
        this.#checkRoom(link.credential_id, size);
    }
    /**
     * Uploads of the same link that no answer named stay after a reload of the page, and nobody can tell which ones are still wanted. So the
     * oldest ones go when a new one needs their place. A page that still wants one hears `file_missing` at its answer and sends it again.
     */
    #dropOldest(linkId, open, size) {
        const stored = this.#all("SELECT stored_as, size FROM files WHERE link_id = ? ORDER BY rowid", linkId);
        let files = stored.length + open.length + 1;
        let bytes = stored.reduce((sum, file) => sum + file.size, 0) + total(open) + size;
        const isOver = () => files > this.limits.filesPerLink || bytes > this.limits.bytesPerLink;
        for (const file of stored) {
            if (!isOver())
                return;
            this.#dropFiles("stored_as = ?", file.stored_as);
            files--;
            bytes -= file.size;
        }
        if (isOver())
            throw new Refusal("quota");
    }
    /** The room of a firm and of the volume. Each open form keeps the room of one answer, so an accepted form can always be answered. */
    #checkRoom(credentialId, size) {
        const { answerBytes, bytesPerCredential, freeBytes } = this.limits;
        const stored = this.#number("SELECT coalesce(sum(size), 0) AS n FROM files WHERE credential_id = ?", credentialId) +
            this.#number("SELECT count(*) AS n FROM forms WHERE credential_id = ? AND state = 'open'", credentialId) * answerBytes +
            total([...this.#bodies].filter((body) => body.credentialId === credentialId));
        if (stored + size > bytesPerCredential)
            throw new Refusal("quota");
        this.#checkFree(size, freeBytes + this.#number("SELECT count(*) AS n FROM forms WHERE state = 'open'") * answerBytes);
    }
    #checkFree(size, left) {
        const { bavail, bsize } = statfsSync(this.#folder);
        if (bavail * bsize - total([...this.#bodies]) - size < left)
            throw new Refusal("relay_full");
    }
    removeUpload(link, fileId) {
        this.#change(() => {
            this.#openLink(link.id);
            this.#dropFiles("link_id = ? AND id = ?", link.id, fileId);
        });
    }
    receiveAnswer(size, content) {
        this.#checkFree(size, this.limits.lastBytes);
        return this.#receiveText({}, size, content);
    }
    /** Refuse a link that can send no answer, before its body arrives. The link that answered may repeat its answer. */
    checkAnswer(link) {
        if (link.answered_link !== link.id)
            this.#openLink(link.id);
    }
    /** The first answer wins. The same answer again, for example after a lost response, gives the same result. */
    sendAnswer(link, { answer, files }) {
        const hash = sha256(answer).digest("base64url");
        return this.#change(() => {
            const now = this.#link(link.id);
            // Also when the firm withdrew the link later: the person must hear that the answer arrived.
            if (now?.answered_link === link.id && now.answer_hash === hash)
                return this.#answeredView(now);
            this.#openLink(link.id);
            const uploaded = this.#all("SELECT id FROM files WHERE link_id = ?", link.id).map((file) => file.id);
            if (files.some((id) => !uploaded.includes(id)))
                throw new Refusal("file_missing");
            this.#run("UPDATE forms SET state = 'answered', answered_at = ?, answered_link = ?, answer_hash = ? WHERE id = ?", ...[this.#now(), link.id, hash, link.form_id]);
            this.#addEvent(link, "answered");
            this.#dropFiles("form_id = ? AND link_id IS NOT NULL AND NOT (link_id = ? AND id IN (SELECT value FROM json_each(?)))", ...[link.form_id, link.id, JSON.stringify(files)]);
            this.#keep(answer, { credentialId: link.credential_id, formId: link.form_id, linkId: link.id }, "answer");
            return this.#answeredView(this.#link(link.id));
        });
    }
    // Deletion.
    /**
     * Delete each form 7 days after its end, each upload that no answer took, and each file with no row. An answer that the firm did not
     * confirm goes too, and the firm gets the event "expired".
     */
    sweep() {
        const clockJumped = this.#clockJumped();
        const deleted = clockJumped ? { forms: 0, files: 0, answersLost: 0 } : this.#change(() => this.#deleteOld());
        const known = new Set(this.#all("SELECT stored_as FROM files").map((file) => file.stored_as));
        for (const upload of this.#bodies)
            known.add(upload.storedAs);
        const lost = readdirSync(this.#folder).filter((name) => !known.has(name));
        this.#deleteFromDisk(lost);
        return { ...deleted, files: deleted.files + lost.length, clockJumped };
    }
    /** A wrong clock must not delete what is still needed: after a jump ahead, one sweep deletes nothing, and the next one goes on. */
    #clockJumped() {
        const now = { wall: this.#now(), monotonic: this.#monotonic() };
        const ahead = now.wall - this.#lastSweep.wall - (now.monotonic - this.#lastSweep.monotonic);
        this.#lastSweep = now;
        this.#change(() => {
            if (!this.#run("UPDATE sweeps SET last_at = ?", now.wall))
                this.#run("INSERT INTO sweeps VALUES (?)", now.wall);
        });
        return ahead > CLOCK_JUMP;
    }
    #deleteOld() {
        const now = this.#now();
        const answers = this.#all("SELECT credential_id, id AS form_id, answered_link AS id FROM forms WHERE delete_at <= ? AND state = 'answered'", now);
        const old = this.#dropFiles("form_id IN (SELECT id FROM forms WHERE delete_at <= ?)", now);
        const unused = this.#dropFiles("link_id IS NOT NULL AND created_at <= ? AND form_id IN (SELECT id FROM forms WHERE state = 'open')", now - this.limits.uploadHours * HOUR);
        // A firm can use an id again after its form is deleted. The event "expired" of the first form stays.
        this.#run("DELETE FROM events WHERE type <> 'expired' AND (credential_id, form_id) IN (SELECT credential_id, id FROM forms WHERE delete_at <= ?)", now);
        this.#run("DELETE FROM events WHERE type = 'expired' AND at <= ?", now - this.limits.expiredEventDays * DAY);
        const forms = this.#run("DELETE FROM forms WHERE delete_at <= ?", now);
        for (const answer of answers)
            this.#addEvent(answer, "expired");
        return { forms, files: old + unused, answersLost: answers.length };
    }
    /** Delete the rows of these uploads, in a change. The files go after its commit: a crash between the two leaves files for `sweep`. */
    #dropFiles(where, ...values) {
        const files = this.#all(`DELETE FROM files WHERE ${where} RETURNING stored_as`, ...values);
        this.#dropped.push(...files.map((file) => file.stored_as));
        return files.length;
    }
    #deleteFromDisk(names) {
        for (const name of names)
            rmSync(join(this.#folder, name), { force: true });
        if (names.length)
            this.#flushFolder();
    }
    #flushFolder() {
        const folder = openSync(this.#folder, "r");
        fsyncSync(folder);
        closeSync(folder);
    }
    #addEvent(link, type) {
        const { last_event: seq } = this.#get("UPDATE credentials SET last_event = last_event + 1 WHERE id = ? RETURNING last_event", link.credential_id);
        this.#run("INSERT INTO events (credential_id, seq, type, form_id, link_id, at, waiting) VALUES (?, ?, ?, ?, ?, ?, ?)", ...[link.credential_id, seq, type, link.form_id, link.id, this.#now(), type === "opened" ? 0 : 1]);
    }
    // The database.
    #change(work) {
        this.#dropped = [];
        this.#db.exec("BEGIN IMMEDIATE");
        try {
            const result = work();
            this.#db.exec("COMMIT");
            this.#deleteFromDisk(this.#dropped);
            return result;
        }
        catch (error) {
            if (this.#db.isTransaction)
                this.#db.exec("ROLLBACK");
            throw error;
        }
    }
    #get(sql, ...values) {
        return this.#db.prepare(sql).get(...values) ?? null;
    }
    #all(sql, ...values) {
        return this.#db.prepare(sql).all(...values);
    }
    #run(sql, ...values) {
        return Number(this.#db.prepare(sql).run(...values).changes);
    }
    #number(sql, ...values) {
        return this.#get(sql, ...values).n;
    }
}
const total = (bodies) => bodies.reduce((sum, body) => sum + body.size, 0);
