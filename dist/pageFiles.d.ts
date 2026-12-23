export type PageFile = {
    type: string;
    body: Buffer;
    gzip: Buffer;
};
/** The headers of each reply of the relay. */
export declare const HEADERS: {
    "cache-control": string;
    "content-security-policy": string;
    "referrer-policy": string;
    "x-content-type-options": string;
};
/**
 * The rules of the page: only its own files, no script or style in the page, no other origin, no frame, and no text that becomes code. The
 * logo comes from the opened form, so the page makes an address "blob:" for it.
 */
export declare const PAGE_HEADERS: {
    "cache-control": string;
    "referrer-policy": string;
    "x-content-type-options": string;
    "content-security-policy": string;
    "cross-origin-opener-policy": string;
    "cross-origin-resource-policy": string;
    "permissions-policy": string;
    "x-frame-options": string;
    "x-robots-tag": string;
};
export declare const PAGE = "src/page/index.html";
/** The page and each file that it names, under their paths in this repository. The page names all its modules, so a phone loads them at once. */
export declare function pageFiles(): Map<string, PageFile>;
