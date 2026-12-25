// The content of a client form: one small schema with a version. The firm server makes it, and `sealForm` checks it. The page of the person
// shows it, and `openForm` checks it again, because the page trusts nothing. It has no HTML: only words, and the few forms that they have.
import { fromBase64url } from "../crypto/bytes.js";
import { isLogo } from "./logo.js";
export { fitsLogo } from "./logo.js";
/** A change of the schema gets a new number. A page refuses a number that it does not know. */
export const CONTENT_VERSION = 1;
const NAME_LETTERS = 1000;
const TEXT_LETTERS = 100_000;
const LINK_LETTERS = 2000;
const LIST_ENTRIES = 2000;
/** 50 answers of 5,000 letters fit into the largest sealed answer that a relay takes (1 MB). */
const QUESTIONS = 50;
const ANSWER_LETTERS = 5000;
/** The text names the place and never the value, so an error can go into a log. */
function refuse(place) {
    throw new Error(`form content: ${place}`);
}
function object(value, place) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
        refuse(`${place}is not an object`);
    return value;
}
function text(value, place, most = NAME_LETTERS) {
    if (typeof value !== "string" || value.length > most)
        refuse(place);
    return value;
}
function flag(value, place) {
    if (typeof value !== "boolean")
        refuse(place);
    return value;
}
function oneOf(value, known, place) {
    if (!known.includes(value))
        refuse(place);
    return value;
}
function list(value, place, read) {
    if (!Array.isArray(value) || value.length > LIST_ENTRIES)
        refuse(place);
    return value.map((entry, at) => read(entry, `${place}[${at}]`));
}
/** An id is a name of a field in the answer, so it cannot be a name that JavaScript uses, such as __proto__. */
const isId = (value) => typeof value === "string" && /^[A-Za-z0-9][\w-]{0,63}$/.test(value);
const areDifferent = (values) => new Set(values).size === values.length;
function isWebAddress(address) {
    if (!/^https?:\/\//i.test(address))
        return false;
    try {
        // "https://example.com@evil.example" looks like the first name and goes to the second one.
        const { username, password } = new URL(address);
        return !username && !password;
    }
    catch {
        return false;
    }
}
function readSpan(value, place) {
    const { text: words, bold, italic, link } = object(value, `${place} `);
    const span = { text: text(words, `${place}.text`, TEXT_LETTERS) };
    if (bold !== undefined)
        span.bold = flag(bold, `${place}.bold`);
    if (italic !== undefined)
        span.italic = flag(italic, `${place}.italic`);
    if (link !== undefined) {
        span.link = text(link, `${place}.link`, LINK_LETTERS);
        if (!isWebAddress(span.link))
            refuse(`${place}.link`);
    }
    return span;
}
const readWords = (value, place) => list(value, place, readSpan);
function readOption(value, place) {
    const { id, label } = object(value, `${place} `);
    if (!isId(id))
        refuse(`${place}.id`);
    return { id, label: text(label, `${place}.label`) };
}
function readQuestion(value, place) {
    const { id, kind, label, required, options, multiple } = object(value, `${place} `);
    if (!isId(id))
        refuse(`${place}.id`);
    const base = { id, label: text(label, `${place}.label`), required: flag(required, `${place}.required`) };
    const known = oneOf(kind, ["choice", "text", "date", "file"], `${place}.kind`);
    if (known === "choice") {
        const read = list(options, `${place}.options`, readOption);
        if (!read.length || !areDifferent(read.map((option) => option.id)))
            refuse(`${place}.options`);
        return { ...base, kind: known, options: read, multiple: flag(multiple, `${place}.multiple`) };
    }
    if (options !== undefined || multiple !== undefined)
        refuse(`${place}.options`);
    return { ...base, kind: known };
}
function readBlock(value, place) {
    const block = object(value, `${place} `);
    const type = oneOf(block.type, ["paragraph", "heading", "list", "question"], `${place}.type`);
    switch (type) {
        case "paragraph":
            return { type, words: readWords(block.words, `${place}.words`) };
        case "heading":
            return { type, level: oneOf(block.level, [1, 2, 3], `${place}.level`), words: readWords(block.words, `${place}.words`) };
        case "list":
            return { type, ordered: flag(block.ordered, `${place}.ordered`), items: list(block.items, `${place}.items`, readWords) };
        case "question":
            return { type, question: readQuestion(block.question, `${place}.question`) };
    }
}
function readLogo(value) {
    if (value === null)
        return null;
    const place = "letterhead.logo";
    const { type, data } = object(value, `${place} `);
    if (typeof data !== "string" || !/^[\w-]*$/.test(data) || data.length % 4 === 1 || !isLogo(type, fromBase64url(data)))
        refuse(place);
    return { type, data };
}
function readLetterhead(value) {
    const { name, address, font, logo } = object(value, "letterhead ");
    const firm = text(name, "letterhead.name");
    // The page says who has the key. With an empty name it would say nothing.
    if (!/[\p{L}\p{N}]/u.test(firm))
        refuse("letterhead.name");
    return {
        name: firm,
        address: text(address, "letterhead.address"),
        font: oneOf(font, ["sans", "serif"], "letterhead.font"),
        logo: readLogo(logo),
    };
}
export const questionsIn = (content) => content.blocks.flatMap((block) => (block.type === "question" ? [block.question] : []));
/** Only the known fields come back. A value that does not fit the schema throws, with its place. */
export function checkContent(value) {
    const { version, language, letterhead, title, from, blocks, fileBytes } = object(value, "");
    if (version !== CONTENT_VERSION)
        refuse("version");
    if (!Number.isSafeInteger(fileBytes) || fileBytes < 1)
        refuse("fileBytes");
    const content = {
        version,
        language: oneOf(language, ["en", "de", "fr"], "language"),
        letterhead: readLetterhead(letterhead),
        title: text(title, "title"),
        from: text(from, "from"),
        blocks: list(blocks, "blocks", readBlock),
        fileBytes: fileBytes,
    };
    const ids = questionsIn(content).map((question) => question.id);
    if (ids.length > QUESTIONS || !areDifferent(ids))
        refuse("blocks have too many questions, or two with one id");
    return content;
}
/** A space, a control character, or one that no page shows, such as a zero width space, a soft hyphen or an empty letter of Braille. */
const UNSEEN = /[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/gu;
/** A person can see something of these words. An invisible character between real words, as in an emoji, is a part of them. */
const hasWords = (value) => value.replace(UNSEEN, "") !== "";
/** What is wrong with a value for this question, or null. The page asks before it sends, and the firm server after it opens an answer. */
export function problemOf(question, value) {
    if (value === null || (Array.isArray(value) && !value.length) || (typeof value === "string" && !hasWords(value)))
        return question.required ? "required" : null;
    switch (question.kind) {
        case "text":
            if (typeof value !== "string")
                return "invalid";
            return value.length > ANSWER_LETTERS ? "too_long" : null;
        case "date":
            return typeof value === "string" && isDay(value) ? null : "invalid";
        case "choice":
            if (!areIds(value) || (value.length > 1 && !question.multiple))
                return "invalid";
            return value.every((id) => question.options.some((option) => option.id === id)) ? null : "invalid";
        case "file":
            return areIds(value) ? null : "invalid";
    }
}
const areIds = (value) => Array.isArray(value) && value.every((id) => typeof id === "string") && areDifferent(value);
/** A day that exists, from 1900 to 2199: a person can type "24" for the year 2024, and a browser reads the year 24. */
function isDay(value) {
    if (!/^(19|20|21)\d\d-\d\d-\d\d$/.test(value))
        return false;
    const day = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(value);
}
