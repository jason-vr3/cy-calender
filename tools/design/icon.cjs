// Package the existing iOS artwork as PNG frames in a Windows icon.
const fs = require("node:fs");
const sharp = require("sharp");

(async () => {
  const sizes = process.argv.includes("--web") ? [16, 32, 48] :
    [16, 20, 24, 32, 40, 48, 64, 96, 128, 180, 256];
  const head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(sizes.length, 4);
  const frames = [];
  let offset = head.length;
  for (const size of sizes) {
    const png = await sharp(process.argv[2]).resize(size,size).ensureAlpha().png().toBuffer();
    const p = 6 + frames.length * 16;
    head[p] = head[p+1] = size % 256;
    head.writeUInt16LE(1,p+4);
    head.writeUInt16LE(32,p+6);
    head.writeUInt32LE(png.length,p+8);
    head.writeUInt32LE(offset,p+12);
    frames.push(png);
    offset += png.length;
  }
  fs.writeFileSync(process.argv[3], Buffer.concat([head,...frames]));
})().catch(e=>{ console.error(e); process.exitCode=1; });
