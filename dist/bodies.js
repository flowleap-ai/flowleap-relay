import { Refusal } from "./refusal.js";
export const RANDOM_ID = /^[\w-]{22}$/;
export const DIGEST = /^[\w-]{43}$/;
/** The key and the notice of a link are 77 and 285 bytes today. The limit leaves room for a later version. */
const SMALL_BYTES = 1024;
const base64Length = (bytes) => Math.ceil((bytes * 4) / 3);
export const formPostLimit = ({ formBytes, linksPerForm }) => base64Length(formBytes) + linksPerForm * (2 * base64Length(SMALL_BYTES) + 200) + 200;
export const answerPostLimit = ({ answerBytes, filesPerLink }) => base64Length(answerBytes) + filesPerLink * 30 + 200;
function object(value, ...names) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
        throw new Refusal("invalid");
    if (Object.keys(value).sort().join() !== names.sort().join())
        throw new Refusal("invalid");
    return value;
}
function list(value, most) {
    if (!Array.isArray(value))
        throw new Refusal("invalid");
    if (value.length > most)
        throw new Refusal("too_large");
    return value;
}
function sealed(value, most, over) {
    if (typeof value !== "string" || !/^[\w-]+$/.test(value) || value.length % 4 === 1)
        throw new Refusal("invalid");
    if (value.length > base64Length(most))
        throw new Refusal(over);
    return Buffer.from(value, "base64url");
}
function text(value, shape) {
    if (typeof value !== "string" || !shape.test(value))
        throw new Refusal("invalid");
    return value;
}
function time(value) {
    const at = typeof value === "string" ? Date.parse(value) : Number.NaN;
    if (Number.isNaN(at) || new Date(at).toISOString() !== value)
        throw new Refusal("invalid");
    return at;
}
export function readFormPost(body, limits) {
    const { endsAt, form, links } = object(body, "endsAt", "form", "links");
    const read = list(links, limits.linksPerForm).map((entry) => {
        const { id, key, notice } = object(entry, "id", "key", "notice");
        return { id: text(id, DIGEST), key: sealed(key, SMALL_BYTES, "invalid"), notice: sealed(notice, SMALL_BYTES, "invalid") };
    });
    if (!read.length || new Set(read.map((link) => link.id)).size !== read.length)
        throw new Refusal("invalid");
    return { endsAt: time(endsAt), form: sealed(form, limits.formBytes, "too_large"), links: read };
}
export function readAnswerPost(body, limits) {
    const { answer, files } = object(body, "answer", "files");
    const ids = list(files, limits.filesPerLink).map((id) => text(id, RANDOM_ID));
    return { answer: sealed(answer, limits.answerBytes, "too_large"), files: [...new Set(ids)] };
}
