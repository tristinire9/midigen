// A plain, uncompressed .zip: enough to hand over several MIDI files at once.
const crc = (bytes) => {
  let c = ~0;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
};
const le = (n, size) => Array.from({ length: size }, (_, i) => (n >>> (8 * i)) & 255);

export function zip(files) {
  const body = [];
  const index = [];
  for (const { name, data } of files) {
    const id = [...new TextEncoder().encode(name)];
    // Version, UTF-8 names, stored, no time, 1 Jan 1980
    const meta = [...le(20, 2), ...le(0x800, 2), ...le(0, 2), ...le(0, 2), ...le(33, 2), ...le(crc(data), 4), ...le(data.length, 4), ...le(data.length, 4), ...le(id.length, 2), ...le(0, 2)];
    index.push(...le(0x02014b50, 4), ...le(20, 2), ...meta, ...le(0, 2), ...le(0, 2), ...le(0, 2), ...le(0, 4), ...le(body.length, 4), ...id);
    body.push(...le(0x04034b50, 4), ...meta, ...id);
    for (const b of data) body.push(b);
  }
  const count = le(files.length, 2);
  return Uint8Array.from([...body, ...index, ...le(0x06054b50, 4), ...le(0, 4), ...count, ...count, ...le(index.length, 4), ...le(body.length, 4), ...le(0, 2)]);
}
