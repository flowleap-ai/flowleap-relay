type Bytes = Uint8Array<ArrayBuffer>

export function changed(bytes: Bytes, at: number): Bytes {
  const copy = new Uint8Array(bytes)
  copy[at] = copy[at]! ^ 1
  return copy
}

export async function collect(parts: AsyncIterable<Uint8Array>): Promise<Bytes> {
  return new Uint8Array(Buffer.concat(await Array.fromAsync(parts)))
}

export async function* inParts(bytes: Bytes, size: number): AsyncGenerator<Bytes> {
  for (let at = 0; at < bytes.length; at += size) yield bytes.slice(at, at + size)
}
