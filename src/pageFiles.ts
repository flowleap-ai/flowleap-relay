// The files of the page of the person, as the relay serves them. There is no build: each file is a file of this repository, and only the
// types are taken out. Node puts spaces in their place, so each line and each column is the same as in the source.
import { readFileSync } from "node:fs"
import { stripTypeScriptTypes } from "node:module"
import { gzipSync } from "node:zlib"

export type PageFile = { type: string; body: Buffer; gzip: Buffer }

/** The headers of each reply of the relay. */
export const HEADERS = {
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
}

/**
 * The rules of the page: only its own files, no script or style in the page, no other origin, no frame, and no text that becomes code. The
 * logo comes from the opened form, so the page makes an address "blob:" for it.
 */
export const PAGE_HEADERS = {
  ...HEADERS,
  "content-security-policy": [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "connect-src 'self'",
    "img-src blob:",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "require-trusted-types-for 'script'",
    "trusted-types 'none'",
  ].join("; "),
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "permissions-policy": "camera=(), display-capture=(), geolocation=(), microphone=()",
  "x-frame-options": "DENY",
  "x-robots-tag": "noindex",
}

const ROOT = new URL("../", import.meta.url)
export const PAGE = "src/page/index.html"

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
}

function served(name: string): PageFile {
  const source = readFileSync(new URL(name.replace(/\.js$/, ".ts"), ROOT), "utf8")
  // A browser loads the name in the import, and some networks take a name with .ts for a video.
  const body = Buffer.from(name.endsWith(".js") ? stripTypeScriptTypes(source).replace(/(from "\.[^"]*)\.ts"/g, '$1.js"') : source)
  return { type: TYPES[name.split(".").at(-1)!]!, body, gzip: gzipSync(body) }
}

/** The page and each file that it names, under their paths in this repository. The page names all its modules, so a phone loads them at once. */
export function pageFiles(): Map<string, PageFile> {
  const page = served(PAGE)
  const names = [...page.body.toString().matchAll(/(?:href|src)="\/([^"]+)"/g)].map((found) => found[1]!)
  return new Map([[PAGE, page], ...names.map((name): [string, PageFile] => [name, served(name)])])
}
