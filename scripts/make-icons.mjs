// 앱 아이콘 PNG를 외부 도구 없이 생성한다. (남색 배경 + 흰 문서 + 줄)
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

const BG = [79, 70, 229];
const FG = [255, 255, 255];

function crc32(buf) {
  let crc = 0xffffffff;
  for (const byte of buf) {
    let c = (crc ^ byte) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function inRoundRect(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}
// 0~1 좌표에서 전경(흰색)인지
function isFg(x, y) {
  const page = inRoundRect(x, y, 0.3, 0.22, 0.7, 0.78, 0.04);
  if (!page) return false;
  const lines = [
    [0.36, 0.64, 0.34],
    [0.36, 0.64, 0.44],
    [0.36, 0.64, 0.54],
    [0.36, 0.54, 0.64],
  ];
  for (const [lx0, lx1, ly] of lines) {
    if (inRoundRect(x, y, lx0, ly, lx1, ly + 0.035, 0.0175)) return false;
  }
  return true;
}
function png(size) {
  const SS = 4;
  const row = size * 4 + 1;
  const raw = Buffer.alloc(row * size);
  for (let y = 0; y < size; y++) {
    raw[y * row] = 0;
    for (let x = 0; x < size; x++) {
      let hit = 0;
      for (let sy = 0; sy < SS; sy++)
        for (let sx = 0; sx < SS; sx++)
          if (isFg((x + (sx + 0.5) / SS) / size, (y + (sy + 0.5) / SS) / size)) hit++;
      const t = hit / (SS * SS);
      const o = y * row + 1 + x * 4;
      for (let i = 0; i < 3; i++) raw[o + i] = Math.round(BG[i] * (1 - t) + FG[i] * t);
      raw[o + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

writeFileSync('public/pwa-192.png', png(192));
writeFileSync('public/pwa-512.png', png(512));
writeFileSync('public/apple-touch-icon.png', png(180));
writeFileSync(
  'public/icon.svg',
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
<rect width="100" height="100" rx="22" fill="#4f46e5"/>
<rect x="30" y="22" width="40" height="56" rx="4" fill="#fff"/>
<g fill="#4f46e5"><rect x="36" y="34" width="28" height="3.5" rx="1.75"/><rect x="36" y="44" width="28" height="3.5" rx="1.75"/><rect x="36" y="54" width="28" height="3.5" rx="1.75"/><rect x="36" y="64" width="18" height="3.5" rx="1.75"/></g>
</svg>
`,
);
console.log('icons written');
