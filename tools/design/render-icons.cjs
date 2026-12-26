// Optional design tool. Run with Node and sharp to regenerate the committed PNGs.
const fs = require("node:fs");
const path = require("node:path");
const sharp = require("sharp");
const svg = fs.readFileSync(path.join(__dirname, "chrono.svg"), "utf8");
// Keep the foreground within the circular safe zone of maskable launchers.
const masked = svg.replace('id="calendar"', 'id="calendar" transform="translate(51.2 51.2) scale(.8)"');

async function render(size, file, source = svg) {
  await sharp(Buffer.from(source), { density: 288 })
    .resize(size, size)
    .removeAlpha()
    .png({ compressionLevel: 9 })
    .toFile(path.join(__dirname, "../../frontend", file));
}

(async () => {
  await render(180, "apple-touch-icon.png");
  await render(192, "icons/chrono-192.png");
  await render(512, "icons/chrono-512.png", masked);
})().catch(error => { console.error(error); process.exitCode = 1; });
