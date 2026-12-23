// The check of a logo by its bytes. This file is not public: use index.ts.

/** As large as a logo of the letterhead in PatLeap. */
const LOGO_BYTES = 512 * 1024
/** A small file can unpack to a picture that fills the memory of a phone. */
const LOGO_PIXELS = 4000 * 4000
const LOGO_SIDE = 10_000
const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

export type LogoType = "image/png" | "image/jpeg"

/** The segments that can stand before the frame of a JPEG: tables (C4, CC, DB), the restart interval (DD), a comment (FE) and data of programs. */
const isTable = (marker: number) => [0xc4, 0xcc, 0xdb, 0xdd, 0xfe].includes(marker) || (marker >= 0xe0 && marker <= 0xef)

/** The page also asks this for the size that the browser found in the picture. */
export const fitsLogo = (width: number, height: number): boolean =>
  width > 0 && height > 0 && width <= LOGO_SIDE && height <= LOGO_SIDE && width * height <= LOGO_PIXELS

export function isLogo(type: unknown, bytes: Uint8Array): type is LogoType {
  if (bytes.length > LOGO_BYTES) return false
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const size = type === "image/png" ? pngSize(view) : type === "image/jpeg" ? jpegSize(view) : null
  return size !== null && fitsLogo(...size)
}

type Size = [width: number, height: number]

/** The first chunk of a PNG is its head, "IHDR". */
function pngSize(view: DataView): Size | null {
  if (view.byteLength < 24 || PNG_HEAD.some((byte, at) => view.getUint8(at) !== byte) || view.getUint32(12) !== 0x49484452) return null
  return [view.getUint32(16), view.getUint32(20)]
}

/**
 * The size is in the frame of a JPEG, after some other segments. A marker that has no length, or that cannot stand there, ends the search:
 * a browser could go on in another way than this function, and find another frame.
 */
function jpegSize(view: DataView): Size | null {
  if (view.byteLength < 2 || view.getUint16(0) !== 0xffd8) return null
  let at = 2
  while (at + 9 <= view.byteLength && view.getUint8(at) === 0xff) {
    const marker = view.getUint8(at + 1)
    if (marker === 0xff) at++
    else if (isTable(marker) && view.getUint16(at + 2) >= 2) at += 2 + view.getUint16(at + 2)
    // SOF0 to SOF15. C8 is kept for later.
    else if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return [view.getUint16(at + 7), view.getUint16(at + 5)]
    else return null
  }
  return null
}
