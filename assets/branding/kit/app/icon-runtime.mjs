// Final LUDYN C artwork, pre-rendered from the SVG masters. No runtime image dependency.
import { readFileSync } from 'node:fs'
const asset = name => new URL(`./brand/final/${name}`, import.meta.url)
export const iconSvg = readFileSync(asset('icon.svg'), 'utf8')
const supported = new Set([16, 24, 32, 48, 64, 128, 180, 192, 256, 512, 1024])
const pngCache = new Map()
export const iconPng = (size = 192) => {
  if (!supported.has(size)) throw new RangeError(`Unsupported icon size: ${size}`)
  if (!pngCache.has(size)) pngCache.set(size, readFileSync(asset(`icon-${size}.png`)))
  return pngCache.get(size)
}
export const iconIco = (sizes = [16, 32, 48, 256]) => {
  const pngs = sizes.map(iconPng)
  const head = Buffer.alloc(6 + 16 * sizes.length)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(sizes.length, 4)
  let offset = head.length
  sizes.forEach((s, i) => {
    const e = 6 + i * 16
    head[e] = s >= 256 ? 0 : s
    head[e + 1] = s >= 256 ? 0 : s
    head.writeUInt16LE(1, e + 4)
    head.writeUInt16LE(32, e + 6)
    head.writeUInt32LE(pngs[i].length, e + 8)
    head.writeUInt32LE(offset, e + 12)
    offset += pngs[i].length
  })
  return Buffer.concat([head, ...pngs])
}
