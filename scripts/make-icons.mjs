// アプリのアイコン（PNG）を生成する：node scripts/make-icons.mjs
// 青い角丸の地に白い四分音符。依存なし（zlib のみ）。
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};

function icon(size, { rounded }) {
  const S = 4; // スーパーサンプリング
  const bg = [47, 95, 208];
  const rows = [];
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 4);
    for (let x = 0; x < size; x++) {
      let cover = 0;
      let note = 0;
      for (let sy = 0; sy < S; sy++)
        for (let sx = 0; sx < S; sx++) {
          const u = (x + (sx + 0.5) / S) / size;
          const v = (y + (sy + 0.5) / S) / size;
          // 角丸の地
          const r = rounded ? 0.2 : 0;
          const dx = Math.max(r - u, 0, u - (1 - r));
          const dy = Math.max(r - v, 0, v - (1 - r));
          if (dx * dx + dy * dy > r * r + 1e-9) continue;
          cover++;
          // 符頭（傾いた楕円）
          const hx = u - 0.43;
          const hy = v - 0.68;
          const a = -0.35;
          const ex = hx * Math.cos(a) - hy * Math.sin(a);
          const ey = hx * Math.sin(a) + hy * Math.cos(a);
          const head = (ex / 0.15) ** 2 + (ey / 0.105) ** 2 <= 1;
          // 符幹
          const stem = u >= 0.545 && u <= 0.585 && v >= 0.2 && v <= 0.66;
          if (head || stem) note++;
        }
      const n = S * S;
      const t = note / n;
      const o = 1 + x * 4;
      row[o] = Math.round(bg[0] * (1 - t) + 255 * t);
      row[o + 1] = Math.round(bg[1] * (1 - t) + 255 * t);
      row[o + 2] = Math.round(bg[2] * (1 - t) + 255 * t);
      row[o + 3] = Math.round((255 * cover) / n);
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

writeFileSync('public/icon-192.png', icon(192, { rounded: true }));
writeFileSync('public/icon-512.png', icon(512, { rounded: true }));
// iOS は自前で角を丸めるので四角のまま
writeFileSync('public/apple-touch-icon.png', icon(180, { rounded: false }));
console.log('icons written');
