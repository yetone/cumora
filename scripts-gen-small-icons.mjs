/**
 * Render the small icons and the invite link's card from their hand-drawn SVG
 * sources, never from the rendered app-icon master, so they stay crisp at the
 * size they are drawn for:
 *
 *   build/mark.svg                  → public/favicon-32.png (32×32)
 *   build/tray-template.svg         → build/tray-template{,@2x,@3x}.png (22, 44, 66)
 *   build/tray-template-unread.svg  → build/tray-template-unread{,@2x,@3x}.png
 *   build/invite-card.svg           → public/invite-card.png (1200×630)
 *
 * public/favicon.svg is served as it is. Electron decodes no SVG into a tray
 * image, so the menu-bar templates ship as PNGs (see loadTrayTemplate in
 * electron/main.cjs). Needs `sharp`: `npm install --no-save sharp`.
 */
let sharp
try {
  sharp = (await import('sharp')).default
} catch {
  console.error('`sharp` not installed — run `npm install --no-save sharp` then re-run.')
  process.exit(2)
}

const SOURCE_SIZE = 32
const jobs = [['build/mark.svg', 'public/favicon-32.png', 32]]
for (const variant of ['', '-unread']) {
  for (const [scale, px] of [['', 22], ['@2x', 44], ['@3x', 66]]) {
    jobs.push([`build/tray-template${variant}.svg`, `build/tray-template${variant}${scale}.png`, px])
  }
}

for (const [src, out, px] of jobs) {
  await sharp(src, { density: (72 * px) / SOURCE_SIZE }).resize(px, px).png().toFile(out)
  console.log(`  wrote ${out} (${px}×${px}) from ${src}`)
}

await sharp('build/invite-card.svg').png({ palette: true }).toFile('public/invite-card.png')
console.log('  wrote public/invite-card.png (1200×630) from build/invite-card.svg')
