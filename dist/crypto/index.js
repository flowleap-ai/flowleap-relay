// The crypto of client forms. The firm server (Node) and the page of the person (a browser) use this one module, with WebCrypto and no
// package. PROTOCOL.md says who holds which key. The relay itself uses only `sealedFileSize`.
import { concat, fromBase64url, toBase64url } from "./bytes.js";
import { checkVersion, derive, label, openBox, pack, sealBox, unpack, VERSION } from "./box.js";
import * as hpke from "./hpke.js";
import { checkAnswer, checkForm, checkNotice } from "./shapes.js";
export { fromBase64url, toBase64url } from "./bytes.js";
const FORM_BLOCK = 4096;
const ANSWER_BLOCK = 4096;
const NOTICE_BLOCK = 256;
const FILE_CHUNK = 65_536;
const TAG_BYTES = 16;
const CURVE = { name: "ECDH", namedCurve: "P-256" };
/** Refuse before the seal what the other side would refuse after it opens. JSON drops some values, so the check reads what JSON keeps. */
const packChecked = (check, value, block) => pack(check(JSON.parse(JSON.stringify(value ?? null))), block);
const random = (bytes) => crypto.getRandomValues(new Uint8Array(bytes));
/** A new random id of 128 bits, for a form or a file. */
export const newId = () => toBase64url(random(16));
/** SHA-256 as base64url. */
export const digest = async (bytes) => toBase64url(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
export async function newFirmKeys() {
    const pair = await crypto.subtle.generateKey(CURVE, true, ["deriveBits"]);
    return {
        publicKey: toBase64url(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))),
        privateKey: toBase64url(new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey))),
    };
}
/** The proof of a link for the relay. The relay stores only its digest, which is the id of the link. */
export const linkToken = async (formId, secret) => toBase64url(await derive(fromBase64url(secret), "link token", formId));
const linkIdOf = async (formId, secret) => digest(fromBase64url(await linkToken(formId, secret)));
export const linkAddress = (relay, formId, secret) => new URL(`/f/${formId}#v1.${secret}`, relay).href;
export function readLinkAddress(address) {
    const url = new URL(address);
    const formId = /^\/f\/([\w-]{22})$/.exec(url.pathname)?.[1];
    const secret = /^#v1\.([\w-]{43})$/.exec(url.hash)?.[1];
    return formId && secret ? { formId, secret } : null;
}
/** Seal one form for its recipients. Each call makes new keys, so the firm stores the result before it posts it, and a retry posts the same. */
export async function sealForm(input) {
    const { formId, firmPublicKey, endsAt, content, recipients } = input;
    const contentKey = random(32);
    const formKey = await derive(contentKey, "form", formId);
    const noticeKey = await derive(contentKey, "notice", formId);
    const form = await sealBox(formKey, label("form", formId), packChecked(checkForm, { firmPublicKey, endsAt, content }, FORM_BLOCK));
    const formDigest = fromBase64url(await digest(form));
    const links = await Promise.all(recipients.map(async ({ notice }) => {
        const secret = toBase64url(random(32));
        const id = await linkIdOf(formId, secret);
        // Each holder has the content key. The digest binds the link to this form, so no other holder can make a form for it.
        const key = await sealBox(await derive(fromBase64url(secret), "link key", formId), label("link key", formId, id), concat(contentKey, formDigest));
        return {
            id,
            secret,
            key,
            notice: await sealBox(noticeKey, label("notice", formId, id), packChecked(checkNotice, notice, NOTICE_BLOCK)),
        };
    }));
    return { form, links };
}
async function openLinkKey({ formId, secret, key }) {
    const place = label("link key", formId, await linkIdOf(formId, secret));
    const plain = await openBox(await derive(fromBase64url(secret), "link key", formId), place, key);
    return { contentKey: plain.slice(0, 32), formDigest: toBase64url(plain.slice(32)) };
}
export async function openForm(input) {
    const { contentKey, formDigest } = await openLinkKey(input);
    if ((await digest(input.form)) !== formDigest)
        throw new Error("this is not the form that the firm sent to this link");
    return checkForm(unpack(await openBox(await derive(contentKey, "form", input.formId), label("form", input.formId), input.form)));
}
export async function openNotice(input) {
    const { contentKey } = await openLinkKey(input);
    const place = label("notice", input.formId, input.answeredLinkId);
    return checkNotice(unpack(await openBox(await derive(contentKey, "notice", input.formId), place, input.notice)));
}
/** The bytes that the relay stores for a file of `size` bytes. */
export const sealedFileSize = (size) => 1 + size + chunksOf(size) * TAG_BYTES;
const chunksOf = (size) => Math.max(1, Math.ceil(size / FILE_CHUNK));
/** AES-256-GCM of one chunk. The key is new for each file, so the number of the chunk is a safe IV and holds the order. */
function chunkAlgorithm(place, entry, chunk) {
    const iv = new Uint8Array(12);
    new DataView(iv.buffer).setUint32(8, chunk);
    return { name: "AES-GCM", iv, additionalData: label("file", place.formId, place.linkId, entry.id, entry.size) };
}
/**
 * Seal one file, chunk by chunk. The key is made here and used for one pass, so `bytes` can be read once: to send the file again, keep the
 * sealed bytes or seal it again, which gives a new id and a new key.
 */
export async function sealFile(input) {
    const { file } = input;
    const raw = random(32);
    const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
    const entry = { id: newId(), key: toBase64url(raw), name: file.name, type: file.type, size: file.size };
    async function* sealed() {
        yield new Uint8Array([VERSION]);
        for (let chunk = 0; chunk < chunksOf(entry.size); chunk++) {
            const plain = await file.slice(chunk * FILE_CHUNK, (chunk + 1) * FILE_CHUNK).arrayBuffer();
            yield new Uint8Array(await crypto.subtle.encrypt(chunkAlgorithm(input, entry, chunk), key, plain));
        }
    }
    return { entry, bytes: sealed() };
}
/** Open a file, chunk by chunk. Each chunk is checked, but only the end of the loop proves the whole file: use no part of it before. */
export async function* openFile(input) {
    const { entry } = input;
    const key = await crypto.subtle.importKey("raw", fromBase64url(entry.key), "AES-GCM", false, ["decrypt"]);
    const total = chunksOf(entry.size);
    let rest = new Uint8Array(0);
    let started = false;
    let chunk = 0;
    // The last chunk is shorter, and `sealedLength` gives its end from the size in the entry.
    const sealedLength = () => Math.min(FILE_CHUNK, entry.size - chunk * FILE_CHUNK) + TAG_BYTES;
    for await (const part of input.bytes) {
        rest = concat(rest, part);
        if (!started && rest.length) {
            checkVersion(rest);
            rest = rest.slice(1);
            started = true;
        }
        let at = 0;
        while (chunk < total && rest.length - at >= sealedLength()) {
            const sealed = rest.subarray(at, at + sealedLength());
            yield new Uint8Array(await crypto.subtle.decrypt(chunkAlgorithm(input, entry, chunk), key, sealed));
            at += sealed.length;
            chunk++;
        }
        rest = rest.slice(at);
    }
    if (chunk !== total || rest.length)
        throw new Error("the file does not have the length that the answer says");
}
const ANSWER_HEAD = 1 + hpke.PUBLIC_KEY_BYTES;
/** The secret of the link is a part of the key of the answer, so the private key of the firm alone does not open it. */
async function ofAnswer(formId, secret) {
    const linkId = await linkIdOf(formId, secret);
    const place = label("answer", formId, linkId);
    return { info: place, aad: place, psk: await derive(fromBase64url(secret), "answer", formId), pskId: label("link", linkId) };
}
/** Seal an answer for the firm. The caller cannot open the result again. An answer has at most 100 files. */
export async function sealAnswer(input) {
    const shared = await ofAnswer(input.formId, input.secret);
    const plaintext = packChecked(checkAnswer, input.answer, ANSWER_BLOCK);
    const { enc, ciphertext } = await hpke.seal({ ...shared, publicKey: fromBase64url(input.firmPublicKey), plaintext });
    return concat(new Uint8Array([VERSION]), enc, ciphertext);
}
/**
 * Open an answer. Its form is checked: an id is safe in a path. The values, and the name and the type of a file, are the words of the sender:
 * check them against the questions, and never use a name as a path.
 */
export async function openAnswer(input) {
    checkVersion(input.sealed);
    const recipient = {
        publicKey: fromBase64url(input.keys.publicKey),
        privateKey: await crypto.subtle.importKey("pkcs8", fromBase64url(input.keys.privateKey), CURVE, false, ["deriveBits"]),
    };
    const shared = await ofAnswer(input.formId, input.secret);
    const enc = input.sealed.slice(1, ANSWER_HEAD);
    return checkAnswer(unpack(await hpke.open({ ...shared, recipient, enc, ciphertext: input.sealed.slice(ANSWER_HEAD) })));
}
