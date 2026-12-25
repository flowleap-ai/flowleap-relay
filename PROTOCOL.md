# The protocol of the relay, version 1

Two programs call the relay. The **firm server** posts a form and fetches the answer. The **page of the person** opens the form and sends the answer. Both use the same crypto module, `src/crypto/index.ts` (`@flowleap/relay/crypto`), which runs in Node and in a browser with no package. The relay only moves bytes that it cannot read.

## Who holds which key

| Value | Made by | Who has it | What it opens |
|---|---|---|---|
| Key pair of the firm (P-256) | `newFirmKeys` on the firm server | The private key: only the firm server. The public key: in the sealed form | Answers, together with the secret of the link |
| Secret of a link (256 bits) | `sealForm` | The firm server, and each person who has the address of the link | The form, and who answered |
| Content key of a form | `sealForm` | The relay has it only sealed, one time for each link | The form and the notices |
| Token of a link | `linkToken`, from the secret | The page. It goes to the relay in a header; the relay stores only its SHA-256, which is the **id of the link** | Nothing. It proves the link to the relay |
| Key of a file | `sealFile` | The page until it sends the answer; then only the sealed answer | That file |
| Credential of a firm | The operator (`credential create`) | The firm server; the relay stores the SHA-256 of its secret | Nothing. It proves the firm to the relay |

The address of a link is `https://<relay>/f/<form id>#v1.<secret>` (`linkAddress`, `readLinkAddress`). A browser does not send the part after `#`.

## The formats

Each sealed value starts with one byte, the version `1`. Each one has associated data: the text `flowleap-relay/v1`, the purpose and the ids, with a line break between them. So a value opens only in its own place. "Box" means a random IV of 12 bytes and AES-256-GCM. `derive(secret, purpose)` is HKDF-SHA-256 with an empty salt and the same kind of text (purpose, form id) as `info`.

| Value | Format | Associated data |
|---|---|---|
| Form | Box with `derive(content key, "form")`: JSON `{ firmPublicKey, endsAt, content }`, filled to a multiple of 4096 bytes | `form`, form id |
| Key of a link | Box with `derive(link secret, "link key")`: the content key (32 bytes) and the SHA-256 of the sealed form (32 bytes) | `link key`, form id, link id |
| Notice of a link | Box with `derive(content key, "notice")`: JSON `{ answeredBy, writeTo }`, filled to a multiple of 256 bytes | `notice`, form id, link id |
| Answer | HPKE (RFC 9180), single shot, mode PSK, DHKEM(P-256, HKDF-SHA256), HKDF-SHA256, AES-256-GCM: the encapsulated key (65 bytes), then the ciphertext of JSON `{ values, files }`, filled to a multiple of 4096 bytes. The PSK is `derive(link secret, "answer")`, its id is the text `link`, link id | `answer`, form id, link id (also the `info` of HPKE) |
| File | Chunks of 65,536 bytes, each AES-256-GCM with the key of the file; the IV is the number of the chunk (96 bits, big endian) | `file`, form id, link id, file id, size of the file |

- The fill hides a length: the sealed text is 4 bytes with the length of the JSON, the JSON, then zeros.
- The SHA-256 of the form in the key of a link stops a holder of one link from making another form for a second holder.
- `files` in the answer has the id, the key, the name, the type and the size of each file. The relay sees only the id and the sealed size.

## The content of a form

`content` has its own schema with its own version, in `src/form/index.ts` (`@flowleap/relay/form`). `sealForm` and `openForm` check it with `checkContent`, so a firm cannot seal a form that the page would refuse. Only the known fields go through. The content has no HTML.

| Field | What it is |
|---|---|
| `version` | `1`. A page refuses another number. So the relay gets a new version first, then the firm servers use it |
| `language` | `en`, `de` or `fr`, for the words of the page itself |
| `letterhead` | `name` (with a letter or a digit), `address` (a line for each line), `font` (`sans` or `serif`) and `logo`: null, or `{ type, data }` with a PNG or a JPEG as base64url, at most 512 kB and 16 million pixels. The check reads the bytes, not only the type. It refuses a JPEG with a marker before the frame that is no table, no comment and no data of a program |
| `title`, `from` | The title of the form, and the person of the firm who asks |
| `blocks` | The cover note and the questions in one list, in the order of the text: `paragraph`, `heading` (level 1 to 3), `list`, `question` |
| `fileBytes` | The largest file that the firm takes |

- Words are a list of `{ text, bold?, italic?, link? }`. A line break in a paragraph is `\n`. A link goes only to `http` or `https`, with no user name in it.
- A question is `{ id, kind, label, required }`; a `choice` also has `options` (`{ id, label }`) and `multiple`. An id has 1 to 64 letters, digits, `-` or `_`, and starts with a letter or a digit. A form has at most 50 questions, and each id is there once.
- `values` in the answer has one entry for each question, under its id. A `choice` gives a list of the ids of options, also when only one is allowed. A `text` gives the words, at most 5,000 letters. A `date` gives `YYYY-MM-DD`. A `file` gives a list of ids of `files`. No answer is `null`.
- `problemOf(question, value)` says what is wrong with a value. Words that nobody can see (spaces, control characters, a zero width space) are no answer. The page asks it before it sends. The firm server asks it again, because any program with the link can send an answer. It must also check that each file id is in `files`, and that no entry is without a question.

## The calls

All paths start with `/v1`. Bodies are JSON, and bytes in JSON are base64url. The sealed form, the sealed answer and each sealed file come back as raw bytes (`application/octet-stream`). Each request with a body needs `Content-Length`. A connection carries one call at a time: a call that arrives before the last one ended closes the connection. The connection closes after each reply of raw bytes. A call that takes longer than 15 minutes in one direction is closed. A body with a field that is not in this list is refused. An error is `{ "error": "<code>" }`.

### The firm server

Header: `Authorization: Bearer relay1.<id>.<secret>`.

| Call | Body | Answer |
|---|---|---|
| `PUT /forms/<form id>` | `{ endsAt, form, links: [{ id, key, notice }] }`. `endsAt` is an ISO time in UTC with milliseconds | 201 `{ state: "open" }`; the same post again: 200 and the state of now; another post with this id: 409 `conflict` |
| `GET /events?after=<number>` | | `{ events: [{ seq, type, formId, linkId, at }], next, more }`, at most 200 events. `type` is `opened` (the first time for a link), `answered`, or `expired` (7 days after the end the relay deleted an answer that the firm had not confirmed). A number that the relay never gave: 409 `unknown_place` |
| `GET /waiting?after=<number>` | | Only the events that wait for the firm, in the same form and with the same pages: `answered` until the confirmation, and `expired` for 90 days |
| `GET /forms/<form id>/answer` | | `{ linkId, answeredAt, files: [{ id, size }] }`; before an answer: 409 `not_answered`; after the confirmation or a withdrawal: 410 `gone` |
| `GET /forms/<form id>/answer/bytes` | | The sealed bytes of the answer; the same codes |
| `GET /forms/<form id>/files/<file id>` | | The sealed bytes of a file of the answer; the same codes |
| `POST /forms/<form id>/confirm/<digest>` | | `{ state: "confirmed" }`. `digest` is the SHA-256 (base64url) of the sealed bytes of the answer; another one: 409 `conflict`; before an answer: 409 `not_answered` |
| `DELETE /forms/<form id>` | | `{ state: "withdrawn" }`; an answer that is not confirmed: 409 `answered`, so fetch it first |
| `DELETE /forms/<form id>/links/<link id>` | | `{ state }`. An answer that this link sent stays. The last link of an open form withdraws the form |

A form of another firm gives 404 `not_found`, as a form that does not exist.

**The limits.** An operator can change them; these are the ones of a new relay.

| What | At most |
|---|---|
| `endsAt` | 186 days ahead |
| Sealed form | 4 MB |
| Links of a form | 50 |
| Sealed answer without its files | 1 MB |
| Sealed file | 26,220,801 bytes: 25 MB and the seal |
| Files of a link | 20, together 250 MB. A new upload takes the place of the oldest ones of its link |
| Files of a form, of all links | 1 GB |
| Forms of a firm | 20,000 |
| Room of a firm | 20 GB. Each open form takes 1 MB more, for its answer |
| In a minute | 600 calls and 120 posts of a firm; 300 calls and 20 wrong guesses of an address |

**The rules for the firm server**

1. Save the sealed post and the secret of each link before the first `PUT`. After a lost response, send the same post again. A new seal of the same form is another post.
2. Save each page of events with its `next` in one transaction, then ask with `after=<next>`. Follow `more`. Reading an event twice is safe: make each act on an event repeatable. After `unknown_place`, and with a new credential, start again from 0: the relay runs on an old copy. An event only tells what happened. To know what to do, read all pages of `GET /waiting` from 0 each time, and fetch each form that is `answered` there. If you already have that answer, only confirm it again. An old copy of the volume can give a new event a number that is not above your place, so an event can be missing, but nothing is missing in `/waiting`. The events of a form are deleted with the form; `expired` stays for 90 days.
3. Fetch the answer and each file, open them, and store them. Confirm only then. The relay deletes the bytes at the confirmation, and nothing can bring them back.
4. Compare the files in the opened answer with the files in the response. A missing file means that the relay lost it or kept it back.
5. An answer that does not open is not from an honest page with this link. Tell a person. After the confirmation the form stays closed, so a new form is needed.
6. After `too_many_requests` wait for the time in `Retry-After`, then make the same call again. After a network error or a status of 500 or more, try again later: each call can be repeated.
7. For each new `expired` in `/waiting`, tell the owner of the form: the client answered and the answer is gone, so the firm must ask again.
8. An answer proves only that someone had the link. `openAnswer` checks its form, so a file id is safe in a path. The values, and the names and types of the files, are the words of the sender: check the values against the questions, and never use a name as a path.
9. Give `sealForm` the same `endsAt` as the post.
10. A 404 for a `DELETE` or a `confirm` means that the form is gone already.
11. An old copy of the volume opens again what you withdrew, and does not know your last forms and confirmations. So repeat the last calls once a day, and after each `unknown_place`, for each form until 7 days after its end: the `PUT` of an open form, then the `DELETE` of each withdrawn form and link, and the `confirm` of each answer that you have. On the right volume they change nothing. When a `confirm` gives `not_answered`, the form is open again: withdraw it. When a `DELETE` gives `answered`, a person answered a form that you withdrew: fetch the answer and ask a person of the firm.

### The page of the person

The relay serves the page at `/f/<form id>`, also for an address that is cut, and its files under `/src/`.

Header: `Authorization: Bearer <token of the link>`. All calls go to the origin of the page; the relay sends no CORS header.

| Call | Body | Answer |
|---|---|---|
| `GET /link` | | One of the four states below |
| `GET /link/form` | | The sealed bytes of the form, only in the state `open`; else 409 `answered` or 410 `closed` |
| `PUT /link/files/<file id>` | The sealed bytes of one file | 201; the same bytes again: 200; other bytes with this id: 409 `conflict`. When the link has no room, the relay deletes its oldest uploads for it. 413 `quota`: there is still no room, for the form, for the firm, or beside an upload that is still arriving |
| `DELETE /link/files/<file id>` | | 204, also when there is no such file |
| `POST /link/answer` | `{ answer, files: [<file id>] }` | The state `answered`, by `you`; the same answer again: the same, also when the firm withdrew the link later. Another answer was first: 409 `answered` |

| State of `GET /link` | Fields | What the page can say |
|---|---|---|
| `open` | `endsAt`, `key` | The form, from `GET /link/form` |
| `answered`, `by: "you"` | `answeredAt` | "The answers were sent with this link on ...". Not "Thank you": see rule 9 |
| `answered`, `by: "other"` | `answeredAt`, `linkId`, `key`, `notice` | "Answered by ... on ...", with `openNotice` |
| `closed` | `endsAt` | "This link no longer works". The relay does not say if the firm withdrew the link or if its end came |

A link that the relay does not know gives 404 `not_found`. This is also the answer 7 days after the end.

**The rules for the page**

1. Upload the files when the person sends, then the answer. An upload that no answer took is deleted after 24 hours, and with the answer of any link. It is also deleted when the link needs its room: after a reload the old uploads of the page are of no use, and only the relay still knows them.
2. After a lost response of the answer, send the same bytes again. A new seal is another answer.
3. `file_missing` means that an upload is gone: seal and upload the file again. Do this only a few times. Two tabs with one link can take the room from each other.
4. A browser sends a `Blob` with its length. Collect the chunks of `sealFile` in a `Blob`; a stream as a body has no length and is refused.
5. After the answer drop the answer, the files and their keys. The page cannot open the sealed answer, because the private key is on the firm server.
6. Show the `endsAt` of the opened form: it is the date of the firm. The `endsAt` and the `answeredAt` of the relay are only the word of the relay. If the two end dates differ, do not send the answer.
7. A link has one open `GET /link/form` and one open `POST /link/answer`. A new one closes the one before, so after a lost connection make the call again at once, with the same bytes.
8. Load no script, font or image of another origin, and serve the page with a strict `Content-Security-Policy`.
9. Say that the answers were sent only when `POST /link/answer` gave the state `answered`, by `you`, for these bytes. `GET /link` says `by: "you"` for each person and each tab with this link, also when their own answers did not go out. After a refusal keep the answers of the person readable.
10. An error is a word of the relay only with its code and its status from this document. A proxy can send a 403 or a 404 of its own, which does not say that the form is gone.

### Anyone

`GET /healthz` gives 200 `{ "ok": true }` when the database answers.

### The codes

`invalid` 400, `unauthorized` 401, `not_found` 404, `answered` `conflict` `file_missing` `not_answered` `unknown_place` 409, `closed` `gone` 410, `length_required` 411, `quota` `too_large` 413, `too_many_requests` 429, `fault` 500, `relay_full` 503.

## When the relay deletes

| When | What goes | What stays |
|---|---|---|
| A link answers | The uploads that the answer does not name, of all links | The form, the answer, its files |
| The firm confirms | The form, the answer, its files, the key of the link that answered, the other notices | The ids, the times, two digests, the notice of the link that answered and the keys of the other links: with them the other links can still show who answered |
| The firm withdraws a link | Its key, its uploads and its notice | The ids and times. If this link sent the answer, also its notice, so that the other links can show who answered |
| The firm withdraws the form | The form, all keys, notices and uploads | The ids and times |
| 7 days after `endsAt` | Everything, also an answer that the firm did not confirm | For such an answer the event `expired`: the ids of the form and the link, and the time, for 90 days. Else nothing |
| 24 hours after an upload with no answer | The upload | |
| A link needs room for a new upload | Its oldest uploads that no answer named, as many as needed | The other uploads |
| The operator ends a credential | All forms of the firm | The id and the times of the credential |

An answer can come until `endsAt`, so the firm always has at least 7 days to fetch it.

## What the relay sees

- The sizes: of the sealed form (in steps of 4 kB), of the sealed answer (in steps of 4 kB), of each file (exact), and the number of links and of files.
- The times: of the post, of the end, of the first opening of each link, of each upload, of the answer, and of each call.
- The random ids of the credential, the form, the links and the files, and which of them belong together.
- The network address of the firm server and of each person, while they are connected. The relay counts them in memory for at most one minute and never writes them.
- The user agent and the other headers that a program sends. The relay does not read them.

It does not see the names, the questions, the answers, the names or the types of files, or the secret of a link.

A new version of a format or of a call gets a new number. Version 1 does not change.
