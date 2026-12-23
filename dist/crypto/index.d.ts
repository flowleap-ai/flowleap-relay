import { type Bytes } from "./bytes.ts";
import type { FormContent } from "../form/index.ts";
export { type Bytes, fromBase64url, toBase64url } from "./bytes.ts";
/** Base64url of random or hashed bytes: 22 letters for 128 bits, 43 letters for 256 bits. */
export type Id = string;
/** The key pair of a firm. The private key never leaves the firm server. */
export type FirmKeys = {
    publicKey: string;
    privateKey: string;
};
/** What another holder sees after an answer: who answered, and whom to write to. The firm makes it when it sends the form. */
export type Notice = {
    answeredBy: string;
    writeTo: string;
};
/** One file of an answer. It travels inside the sealed answer, so the relay never sees the name, the type or the key. */
export type FileEntry = {
    id: Id;
    key: string;
    name: string;
    type: string;
    size: number;
};
/** `endsAt` is the end date as the firm wrote it. The end date that the relay gives is only the word of the relay. */
export type OpenedForm = {
    firmPublicKey: string;
    endsAt: string;
    content: FormContent;
};
export type Answer = {
    values: Record<string, unknown>;
    files: FileEntry[];
};
/** The part of one recipient. The firm keeps `secret` (it is in the address of the link) and posts the other fields to the relay. */
export type SealedLink = {
    id: Id;
    secret: string;
    key: Bytes;
    notice: Bytes;
};
/** A new random id of 128 bits, for a form or a file. */
export declare const newId: () => Id;
/** SHA-256 as base64url. */
export declare const digest: (bytes: Bytes) => Promise<string>;
export declare function newFirmKeys(): Promise<FirmKeys>;
/** The proof of a link for the relay. The relay stores only its digest, which is the id of the link. */
export declare const linkToken: (formId: Id, secret: string) => Promise<string>;
export declare const linkAddress: (relay: string, formId: Id, secret: string) => string;
export declare function readLinkAddress(address: string): {
    formId: Id;
    secret: string;
} | null;
/** Seal one form for its recipients. Each call makes new keys, so the firm stores the result before it posts it, and a retry posts the same. */
export declare function sealForm(input: {
    formId: Id;
    firmPublicKey: string;
    /** The same ISO time as in the post to the relay. */
    endsAt: string;
    content: FormContent;
    recipients: {
        notice: Notice;
    }[];
}): Promise<{
    form: Bytes;
    links: SealedLink[];
}>;
type OfLink = {
    formId: Id;
    secret: string;
    key: Bytes;
};
export declare function openForm(input: OfLink & {
    form: Bytes;
}): Promise<OpenedForm>;
export declare function openNotice(input: OfLink & {
    answeredLinkId: Id;
    notice: Bytes;
}): Promise<Notice>;
/** The bytes that the relay stores for a file of `size` bytes. */
export declare const sealedFileSize: (size: number) => number;
/**
 * Seal one file, chunk by chunk. The key is made here and used for one pass, so `bytes` can be read once: to send the file again, keep the
 * sealed bytes or seal it again, which gives a new id and a new key.
 */
export declare function sealFile(input: {
    formId: Id;
    linkId: Id;
    file: Blob & {
        name: string;
    };
}): Promise<{
    entry: FileEntry;
    bytes: AsyncGenerator<Bytes>;
}>;
/** Open a file, chunk by chunk. Each chunk is checked, but only the end of the loop proves the whole file: use no part of it before. */
export declare function openFile(input: {
    formId: Id;
    linkId: Id;
    entry: FileEntry;
    bytes: AsyncIterable<Uint8Array>;
}): AsyncGenerator<Bytes>;
/** Seal an answer for the firm. The caller cannot open the result again. An answer has at most 100 files. */
export declare function sealAnswer(input: {
    formId: Id;
    secret: string;
    firmPublicKey: string;
    answer: Answer;
}): Promise<Bytes>;
/**
 * Open an answer. Its form is checked: an id is safe in a path. The values, and the name and the type of a file, are the words of the sender:
 * check them against the questions, and never use a name as a path.
 */
export declare function openAnswer(input: {
    formId: Id;
    secret: string;
    keys: FirmKeys;
    sealed: Bytes;
}): Promise<Answer>;
