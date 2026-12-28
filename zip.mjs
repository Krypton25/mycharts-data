import { inflateRawSync } from 'node:zlib'

// One file of a zip archive (the first one when no name is given), from the list at the end of the archive
const ENTRY = 0x02014b50
const END = Buffer.from([0x50, 0x4b, 5, 6])
export function unzipped(zip, name) {
  const end = zip.lastIndexOf(END)
  if (end < 0) throw new Error('Not a zip archive')
  for (let at = zip.readUInt32LE(end + 16); zip.readUInt32LE(at) === ENTRY;) {
    const [nameLength, extra, comment] = [28, 30, 32].map((i) => zip.readUInt16LE(at + i))
    if (!name || zip.toString('utf8', at + 46, at + 46 + nameLength) === name) {
      const local = zip.readUInt32LE(at + 42)
      const from = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
      const body = zip.subarray(from, from + zip.readUInt32LE(at + 20))
      return (zip.readUInt16LE(at + 10) === 0 ? body : inflateRawSync(body)).toString('utf8')
    }
    at += 46 + nameLength + extra + comment
  }
  throw new Error(`${name} is not in the archive`)
}
