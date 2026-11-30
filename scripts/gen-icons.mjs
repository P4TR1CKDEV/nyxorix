// Generates simple valid PNG/ICO icons (green circle with dark play-triangle) without dependencies.
import zlib from "node:zlib";
import fs from "node:fs";
import path from "node:path";

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const cx = size / 2, r = size * 0.47;
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const i = y * (size * 4 + 1) + 1 + x * 4;
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cx);
      let rgba = [0, 0, 0, 0];
      if (d <= r) {
        rgba = [29, 185, 84, 255];
        // play triangle
        const nx = (x + 0.5) / size, ny = (y + 0.5) / size;
        if (nx > 0.38 && nx < 0.7 && Math.abs(ny - 0.5) < (0.7 - nx) * 0.95 * (0.5 / 0.32) * 0.5 + 0.0) rgba = [18, 18, 18, 255];
      }
      raw.set(rgba, i);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const dir = path.resolve("src-tauri/icons");
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, "32x32.png"), png(32));
fs.writeFileSync(path.join(dir, "128x128.png"), png(128));
fs.writeFileSync(path.join(dir, "128x128@2x.png"), png(256));
fs.writeFileSync(path.join(dir, "icon.png"), png(512));
const p256 = png(256);
const hdr = Buffer.alloc(22);
hdr.writeUInt16LE(0, 0); hdr.writeUInt16LE(1, 2); hdr.writeUInt16LE(1, 4);
hdr[6] = 0; hdr[7] = 0; hdr[8] = 0; hdr[9] = 0;
hdr.writeUInt16LE(1, 10); hdr.writeUInt16LE(32, 12);
hdr.writeUInt32LE(p256.length, 14); hdr.writeUInt32LE(22, 18);
fs.writeFileSync(path.join(dir, "icon.ico"), Buffer.concat([hdr, p256]));
console.log("icons generated");
