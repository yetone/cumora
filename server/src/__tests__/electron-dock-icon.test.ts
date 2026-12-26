/**
 * In the Dock, Cumora has the shape, the size and the margin of other Mac apps.
 *
 * macOS shows an image given to `app.dock.setIcon` exactly as it is, and before
 * macOS 26 the icon of an app bundle too, so both files have to bring the shape.
 *
 * This runs electron/main.cjs with a stand-in for Electron, sends the unread
 * state the way the renderer does, and looks at the pixels the Dock receives.
 *
 * Run: node --import tsx --test server/src/__tests__/electron-dock-icon.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateSync } from 'node:zlib'

const require = createRequire(import.meta.url)
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const { build } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
  build: { files: string[]; mac: { icon: string } }
}

interface Bitmap { width: number; height: number; bgra: Buffer }

/** Decodes an 8-bit RGB or RGBA PNG that is not interlaced. */
function decodePng(png: Buffer): Bitmap {
  const width = png.readUInt32BE(16)
  const height = png.readUInt32BE(20)
  const channels = png[25] === 6 ? 4 : 3
  const idat: Buffer[] = []
  for (let at = 8; at < png.length; at += png.readUInt32BE(at) + 12) {
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT') idat.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)))
  }
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * channels
  const px = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < stride; x++) {
      const at = y * stride + x
      const left = x >= channels ? px[at - channels] : 0
      const up = y ? px[at - stride] : 0
      const upLeft = x >= channels && y ? px[at - stride - channels] : 0
      const [dLeft, dUp, dUpLeft] = [left, up, upLeft].map((v) => Math.abs(left + up - upLeft - v))
      const paeth = dLeft <= dUp && dLeft <= dUpLeft ? left : dUp <= dUpLeft ? up : upLeft
      px[at] = raw[at + y + 1] + [0, left, up, (left + up) >> 1, paeth][raw[y * (stride + 1)]]
    }
  }
  const bgra = Buffer.alloc(width * height * 4, 255)
  for (let i = 0; i < width * height; i++) {
    for (let c = 0; c < channels; c++) bgra[i * 4 + [2, 1, 0, 3][c]] = px[i * channels + c]
  }
  return { width, height, bgra }
}

/** The 1024px picture inside an .icns file. */
function largestInIcns(icns: Buffer): Bitmap {
  for (let at = 8; at < icns.length; at += icns.readUInt32BE(at + 4)) {
    if (icns.toString('latin1', at, at + 4) === 'ic10') return decodePng(icns.subarray(at + 8))
  }
  throw new Error('no 1024px picture')
}

/** macOS draws an app's icon on an 824px tile in the middle of a 1024px canvas.
 *  Walking to the center, the tile starts 100px from each side and, because its
 *  corners are round, 162px along the diagonal from each corner. */
function assertMacShape({ width, height, bgra }: Bitmap) {
  assert.deepEqual([width, height], [1024, 1024])
  const starts = (x: (t: number) => number, y: (t: number) => number) => {
    let t = 0
    while (t < 512 && bgra[(y(t) * 1024 + x(t)) * 4 + 3] < 128) t++
    return t
  }
  const near = (t: number) => t
  const far = (t: number) => 1023 - t
  const middle = () => 512
  const sides = [starts(near, middle), starts(far, middle), starts(middle, near), starts(middle, far)]
  const corners = [starts(near, near), starts(far, near), starts(near, far), starts(far, far)]
  assert.deepEqual(sides, [100, 100, 100, 100], 'the margin of the tile')
  assert.ok(corners.every((t) => Math.abs(t - 162) <= 2), `the round corners of the tile start at ${corners}`)
}

/** Runs electron/main.cjs as an installed Mac app does. The returned function
 *  sets the unread state and gives the image the Dock then shows, or null for
 *  the icon of the app bundle. */
function runMacApp(): (unread: boolean) => Bitmap | null {
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  // Stands in for everything in Electron that the Dock icon does not use.
  const anything: unknown = new Proxy(() => {}, { get: () => anything, apply: () => anything })
  const only = (known: object) => new Proxy(known, { get: (_, key) => Reflect.get(known, key) ?? anything })
  const image = (bitmap: Bitmap | null) => ({
    bitmap,
    isEmpty: () => !bitmap,
    getSize: () => ({ width: bitmap?.width ?? 0, height: bitmap?.height ?? 0 }),
    toBitmap: () => Buffer.from(bitmap?.bgra ?? []),
  })
  const handlers = new Map<string, (event: unknown, value: unknown) => void>()
  let dockIcon: Bitmap | null = null
  const electron = only({
    app: only({
      isPackaged: true,
      getAppPath: () => ROOT,
      dock: only({ setIcon: (icon: ReturnType<typeof image> | null) => { dockIcon = icon && icon.bitmap } }),
    }),
    ipcMain: only({ on: (channel: string, handler: (event: unknown, value: unknown) => void) => handlers.set(channel, handler) }),
    nativeImage: {
      // Like Electron, gives an empty image for a file that is not in the package.
      createFromPath: (file: string) =>
        image(build.files.includes(relative(ROOT, file).replaceAll('\\', '/')) ? decodePng(readFileSync(file)) : null),
      createFromBitmap: (bgra: Buffer, size: { width: number; height: number }) => image({ ...size, bgra }),
    },
  })
  require.cache[require.resolve('electron')] = { exports: electron, loaded: true } as NodeJS.Module
  require('../../../electron/main.cjs')
  return (unread) => {
    handlers.get('dock:set-unread-dot')?.({}, unread)
    return dockIcon
  }
}

test('the icon of the app bundle has the shape of other Mac apps', () => {
  assertMacShape(largestInIcns(readFileSync(join(ROOT, build.mac.icon))))
})

test('the running app keeps that shape, with and without the unread dot', () => {
  const dockIcon = runMacApp()

  const unread = dockIcon(true)
  assert.ok(unread, 'the Dock shows an image of the app')
  assert.ok(unread.bgra.includes(Buffer.from([0x30, 0x3b, 0xff, 0xff])), 'the image has the red dot')
  assertMacShape(unread)

  assert.ok(dockIcon(false) === null, 'the Dock is back to the icon of the app bundle')
})
