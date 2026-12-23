/**
 * Generate the Android launcher and splash assets from the rendered masters:
 *
 *   build/icon.png               full-bleed opaque 1024×1024 app icon
 *   build/icon.src.png           transparent mascot
 *   assets/icon-foreground.png   the app icon's cloud alone, inside the
 *                                adaptive icon's 66/108 safe circle
 *
 * Writes mipmap-* (ic_launcher, ic_launcher_round, ic_launcher_foreground),
 * values/ic_launcher_background.xml, drawable-*\/splash_logo.png (the
 * Android 12+ system splash icon), drawable-{port,land}-*\/splash.png and
 * drawable/splash.png, and the Capacitor sources assets/icon-only.png and
 * assets/icon-background.png (the icon's own edge colors as a gradient).
 * Needs `sharp`: `npm install --no-save sharp`.
 */
import fs from 'node:fs'
import path from 'node:path'

let sharp
try {
  sharp = (await import('sharp')).default
} catch {
  console.error('`sharp` not installed — run `npm install --no-save sharp` then re-run.')
  process.exit(2)
}

const RES = 'android/app/src/main/res'
const SPLASH_BG = '#FAFAFA'
const DENSITIES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 }
const PORTRAIT = { mdpi: [320, 480], hdpi: [480, 800], xhdpi: [720, 1280], xxhdpi: [960, 1600], xxxhdpi: [1280, 1920] }

const icon = sharp('build/icon.png').removeAlpha()
const src = await sharp('build/icon.src.png').ensureAlpha().trim({ threshold: 0 }).png().toBuffer()

/** The mascot `width` px wide, centered on a `w`×`h` canvas. */
async function placed(w, h, width, background = { r: 0, g: 0, b: 0, alpha: 0 }) {
  const mascot = await sharp(src).resize({ width: Math.round(width) }).png().toBuffer({ resolveWithObject: true })
  const png = await sharp({ create: { width: w, height: h, channels: 4, background } })
    .composite([{ input: mascot.data, left: Math.round((w - mascot.info.width) / 2), top: Math.round((h - mascot.info.height) / 2) }])
    .png().toBuffer()
  return sharp(png)
}

async function edgeColors() {
  const { data } = await icon.clone().resize(64, 64).raw().toBuffer({ resolveWithObject: true })
  const row = (y) => [0, 1, 2].map((c) => Math.round(Array.from({ length: 64 }, (_, x) => data[(y * 64 + x) * 3 + c]).reduce((a, b) => a + b) / 64))
  return [row(0), row(63)]
}
const hex = (rgb) => `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase()}`

const write = async (img, out) => {
  fs.mkdirSync(path.dirname(out), { recursive: true })
  await img.png().toFile(out)
  console.log(`  wrote ${out}`)
}

const [top, bottom] = await edgeColors()
const gradient = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><defs><linearGradient id="g" x2="0" y2="1"><stop offset="0" stop-color="${hex(top)}"/><stop offset="1" stop-color="${hex(bottom)}"/></linearGradient></defs><rect width="1024" height="1024" fill="url(#g)"/></svg>`)

await write(icon.clone(), 'assets/icon-only.png')
await write(sharp(gradient).removeAlpha(), 'assets/icon-background.png')
const mid = top.map((v, i) => Math.round((v + bottom[i]) / 2))
fs.writeFileSync(`${RES}/values/ic_launcher_background.xml`, `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">${hex(mid)}</color>\n</resources>`)
console.log(`  wrote ${RES}/values/ic_launcher_background.xml (${hex(mid)})`)

for (const [name, scale] of Object.entries(DENSITIES)) {
  const launcher = Math.round(48 * scale)
  const adaptive = Math.round(108 * scale)
  const splashIcon = Math.round(288 * scale)
  const circle = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${launcher}" height="${launcher}"><circle cx="${launcher / 2}" cy="${launcher / 2}" r="${launcher / 2}"/></svg>`)
  await write(icon.clone().resize(launcher, launcher), `${RES}/mipmap-${name}/ic_launcher.png`)
  await write(sharp(await icon.clone().resize(launcher, launcher).png().toBuffer()).ensureAlpha().composite([{ input: circle, blend: 'dest-in' }]), `${RES}/mipmap-${name}/ic_launcher_round.png`)
  await write(sharp('assets/icon-foreground.png').resize(adaptive, adaptive), `${RES}/mipmap-${name}/ic_launcher_foreground.png`)
  await write(await placed(splashIcon, splashIcon, splashIcon * 0.5), `${RES}/drawable-${name}/splash_logo.png`)
  const [w, h] = PORTRAIT[name]
  for (const [dir, cw, ch] of [['port', w, h], ['land', h, w]]) {
    await write((await placed(cw, ch, w * 0.33, SPLASH_BG)).removeAlpha(), `${RES}/drawable-${dir}-${name}/splash.png`)
  }
}
fs.copyFileSync(`${RES}/drawable-land-mdpi/splash.png`, `${RES}/drawable/splash.png`)
console.log(`  wrote ${RES}/drawable/splash.png`)
