import { type Bytes } from "./bytes.ts";
/** The first byte of each sealed value. A new format gets a new number, and also a new label. */
export declare const VERSION = 1;
/**
 * The associated data of a sealed value: the protocol, the purpose and the ids. An id has only base64url letters, so no id can hold the
 * line break, and two different places never give the same label.
 */
export declare const label: (purpose: string, ...ids: (string | number)[]) => Bytes;
/** A key of 32 bytes for one purpose and one form (HKDF-SHA256). */
export declare function derive(secret: Bytes, purpose: string, formId: string): Promise<Bytes>;
export declare function sealBox(key: Bytes, place: Bytes, plaintext: Bytes): Promise<Bytes>;
export declare function openBox(key: Bytes, place: Bytes, sealed: Bytes): Promise<Bytes>;
export declare function checkVersion(sealed: Bytes): void;
/** JSON with its length before it and zeros after it, up to a multiple of `block`, so that the relay sees only the block count. */
export declare function pack(value: unknown, block: number): Bytes;
export declare function unpack(packed: Bytes): unknown;
