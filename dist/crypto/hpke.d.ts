import { type Bytes } from "./bytes.ts";
/** The bytes of a public key of P-256: 0x04, x and y. */
export declare const PUBLIC_KEY_BYTES = 65;
type Shared = {
    info: Bytes;
    psk: Bytes;
    pskId: Bytes;
    aad: Bytes;
};
type Key = Awaited<ReturnType<typeof importPublic>>;
export type Recipient = {
    privateKey: Key;
    publicKey: Bytes;
};
declare const importPublic: (raw: Bytes) => Promise<CryptoKey>;
export declare function seal(input: Shared & {
    publicKey: Bytes;
    plaintext: Bytes;
}): Promise<{
    enc: Bytes;
    ciphertext: Bytes;
}>;
export declare function open(input: Shared & {
    recipient: Recipient;
    enc: Bytes;
    ciphertext: Bytes;
}): Promise<Bytes>;
export {};
