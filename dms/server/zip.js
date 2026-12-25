// A minimal ZIP writer and reader for the backup: "stored" entries (no
// compression: photos and PDFs do not shrink), UTF-8 names, no ZIP64. Entries
// are written and read one at a time, so a large archive never sits in memory.

const fs = require("node:fs/promises");
const crypto = require("node:crypto");

const MAX_U32 = 0xffffffff;
const MAX_ENTRIES = 0xffff;

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

function dosDateTime(d) {
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
    date: ((Math.max(1980, d.getUTCFullYear()) - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  };
}

async function createZip(file, when = new Date()) {
  const fh = await fs.open(file, "w", 0o600);
  const entries = [];
  const names = new Set();
  let offset = 0;
  let queue = Promise.resolve(); // one write at a time, in call order
  const { time, date } = dosDateTime(when);

  async function write(buf) {
    let done = 0;
    while (done < buf.length) {
      const { bytesWritten } = await fh.write(buf, done, buf.length - done, offset + done);
      done += bytesWritten;
    }
    offset += buf.length;
  }

  function add(name, data) {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8");
    const nameBuf = Buffer.from(name, "utf8");
    if (names.has(name)) return Promise.reject(new Error(`The same file name is used twice: ${name}`));
    names.add(name);
    const job = queue.then(async () => {
      if (entries.length >= MAX_ENTRIES || offset + buf.length + nameBuf.length + 1024 * 1024 >= MAX_U32) {
        throw new Error("The backup is too large for one ZIP file (4 GB or 65,535 files).");
      }
      const crc = crc32(buf);
      const head = Buffer.alloc(30);
      head.writeUInt32LE(0x04034b50, 0);
      head.writeUInt16LE(20, 4);
      head.writeUInt16LE(0x0800, 6); // UTF-8 names
      head.writeUInt16LE(time, 10);
      head.writeUInt16LE(date, 12);
      head.writeUInt32LE(crc, 14);
      head.writeUInt32LE(buf.length, 18);
      head.writeUInt32LE(buf.length, 22);
      head.writeUInt16LE(nameBuf.length, 26);
      entries.push({ nameBuf, crc, size: buf.length, offset });
      await write(head);
      await write(nameBuf);
      await write(buf);
    });
    queue = job.catch(() => {});
    return job.then(() => ({ size: buf.length, sha256: sha256(buf) }));
  }

  async function close() {
    await queue;
    const start = offset;
    for (const e of entries) {
      const h = Buffer.alloc(46);
      h.writeUInt32LE(0x02014b50, 0);
      h.writeUInt16LE(20, 4);
      h.writeUInt16LE(20, 6);
      h.writeUInt16LE(0x0800, 8);
      h.writeUInt16LE(time, 12);
      h.writeUInt16LE(date, 14);
      h.writeUInt32LE(e.crc, 16);
      h.writeUInt32LE(e.size, 20);
      h.writeUInt32LE(e.size, 24);
      h.writeUInt16LE(e.nameBuf.length, 28);
      h.writeUInt32LE(e.offset, 42);
      await write(h);
      await write(e.nameBuf);
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(offset - start, 12);
    end.writeUInt32LE(start, 16);
    await write(end);
    await fh.close();
    return offset;
  }

  return { add, close, abort: () => fh.close().catch(() => {}) };
}

// Opens a ZIP made by createZip. read(name) checks the CRC.
async function openZip(file) {
  const fh = await fs.open(file, "r");
  const fail = async (msg) => {
    await fh.close();
    throw new Error(msg);
  };
  const { size } = await fh.stat();
  const at = async (pos, len) => {
    const b = Buffer.alloc(len);
    let done = 0;
    while (done < len) {
      const { bytesRead } = await fh.read(b, done, len - done, pos + done);
      if (!bytesRead) throw new Error("The ZIP file is cut short.");
      done += bytesRead;
    }
    return b;
  };
  if (size < 22) return fail("Not a complete ZIP file.");
  const end = await at(size - 22, 22);
  if (end.readUInt32LE(0) !== 0x06054b50) return fail("Not a complete ZIP file (the end is missing).");
  const count = end.readUInt16LE(10);
  const dirSize = end.readUInt32LE(12);
  const dirStart = end.readUInt32LE(16);
  if (dirStart + dirSize !== size - 22) return fail("The ZIP file is damaged.");
  const dir = await at(dirStart, dirSize);
  const entries = new Map();
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > dir.length || dir.readUInt32LE(p) !== 0x02014b50) return fail("The ZIP file list is damaged.");
    const nameLen = dir.readUInt16LE(p + 28);
    const name = dir.toString("utf8", p + 46, p + 46 + nameLen);
    entries.set(name, { crc: dir.readUInt32LE(p + 16), size: dir.readUInt32LE(p + 24), offset: dir.readUInt32LE(p + 42) });
    p += 46 + nameLen + dir.readUInt16LE(p + 30) + dir.readUInt16LE(p + 32);
  }
  async function read(name) {
    const e = entries.get(name);
    if (!e) throw new Error(`Missing from the ZIP: ${name}`);
    const head = await at(e.offset, 30);
    const data = await at(e.offset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28), e.size);
    if (crc32(data) !== e.crc) throw new Error(`Damaged file in the ZIP: ${name}`);
    return data;
  }
  return { names: [...entries.keys()], read, close: () => fh.close() };
}

module.exports = { createZip, openZip, crc32, sha256 };
