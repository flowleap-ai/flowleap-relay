export type Bytes = Uint8Array<ArrayBuffer>;
export declare const utf8: (text: string) => Bytes;
export declare function concat(...parts: Uint8Array[]): Bytes;
export declare function toBase64url(bytes: Uint8Array): string;
export declare function fromBase64url(text: string): Bytes;
