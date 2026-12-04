import path from 'node:path'
import { readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import sharp from 'sharp'

/**
 * Image optimization for the build output.
 *
 * Images are re-encoded in place, in the same format and under the same file name, so
 * every reference (HTML, the .md copies of posts, RSS, links from other sites) stays
 * valid. Source files in the project are never touched.
 */

/** Wider than any article column at 2x density; larger images are scaled down. */
export const MAX_IMAGE_WIDTH = 1600
/** Keep a re-encoded file only when it saves at least this share of the original. */
const MIN_SAVING_RATIO = 0.1
/**
 * At or below this many bytes per pixel an image is already well compressed: on real
 * blog images re-encoding it saved under 10% in nearly every case, so it is skipped
 * without spending time on encoding.
 */
export const COMPACT_BYTES_PER_PIXEL = 0.1
/** `citepo image optimize` leaves smaller source files alone by default (`--min-size`). */
export const SOURCE_MIN_BYTES = 300 * 1024
const CONCURRENCY = 4
const OPTIMIZABLE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp'])

export interface ImageOptimizeResult {
  before: number
  after: number
  /** False when the file was left as is (already small, animated, or not smaller). */
  changed: boolean
}

export interface OutputImagesSummary {
  scanned: number
  optimized: number
  bytesBefore: number
  bytesAfter: number
}

export function isOptimizableImage(filePath: string): boolean {
  return OPTIMIZABLE_EXTENSIONS.has(path.extname(filePath).toLowerCase())
}

/**
 * How aggressively to re-encode:
 * - "output": the published copy in the build output; lossy re-encoding is fine
 * - "source": the user's own files; PNGs stay lossless, so only their width counts
 * - "new": an image being added to a post; always encoded
 */
export type OptimizeMode = 'output' | 'source' | 'new'

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** True for animated PNG (APNG): sharp reads only the first frame. */
export function isAnimatedPng(input: Buffer): boolean {
  if (!input.subarray(0, 8).equals(PNG_SIGNATURE)) return false
  const idat = input.indexOf('IDAT')
  const actl = input.indexOf('acTL')
  return actl !== -1 && (idat === -1 || actl < idat)
}

interface ImageFacts {
  width?: number
  height?: number
  orientation?: number
  pages?: number
}

/**
 * Whether an image is worth re-encoding: it is wider than MAX_IMAGE_WIDTH, or not yet
 * compact. In "source" mode PNGs stay lossless, so only their width counts. Animated
 * images never are (they would lose frames).
 */
export function needsOptimizing(
  meta: ImageFacts,
  bytes: number,
  ext: string,
  mode: OptimizeMode,
): boolean {
  if ((meta.pages ?? 1) > 1 || !meta.width || !meta.height) return false
  if (mode === 'new') return true
  // EXIF orientations 5-8 swap width and height once the image is rotated upright
  const displayWidth = (meta.orientation ?? 1) >= 5 ? meta.height : meta.width
  if (displayWidth > MAX_IMAGE_WIDTH) return true
  if (mode === 'source' && ext.toLowerCase() === '.png') return false
  return bytes > COMPACT_BYTES_PER_PIXEL * meta.width * meta.height
}

/** Re-encode one image: scale down to MAX_IMAGE_WIDTH and compress in its own format. */
export async function optimizeImageBuffer(
  input: Buffer,
  ext: string,
  mode: OptimizeMode = 'output',
): Promise<Buffer | null> {
  const meta = await sharp(input, { animated: true }).metadata()
  if (!needsOptimizing(meta, input.length, ext, mode) || isAnimatedPng(input)) return null

  const displayWidth = (meta.orientation ?? 1) >= 5 ? meta.height! : meta.width!
  const tooWide = displayWidth > MAX_IMAGE_WIDTH

  const pipeline = sharp(input).rotate()
  if (tooWide) pipeline.resize({ width: MAX_IMAGE_WIDTH, withoutEnlargement: true })

  switch (ext.toLowerCase()) {
    case '.webp':
      // Effort 2 in builds: about 40% faster than 4 for 4% larger files
      return pipeline.webp({ quality: 82, effort: mode === 'output' ? 2 : 4 }).toBuffer()
    case '.jpg':
    case '.jpeg':
      return pipeline.jpeg({ quality: 82, mozjpeg: true }).toBuffer()
    case '.png':
      return mode === 'output'
        ? // Palette PNG (like pngquant): large savings on screenshots
          pipeline.png({ palette: true, quality: 90, effort: 8, compressionLevel: 9 }).toBuffer()
        : pipeline.png({ compressionLevel: 9, effort: 8 }).toBuffer()
    default:
      return null
  }
}

/** Optimize one file in place (written through a temp file). Never throws. */
export async function optimizeImageFile(
  filePath: string,
  options: { dryRun?: boolean; mode?: OptimizeMode } = {},
): Promise<ImageOptimizeResult> {
  const input = await readFile(filePath)
  const before = input.length
  try {
    const output = await optimizeImageBuffer(input, path.extname(filePath), options.mode)
    if (output && output.length <= before * (1 - MIN_SAVING_RATIO)) {
      if (!options.dryRun) {
        // Write through a temp file next to the real file, so a symlink keeps pointing at it
        const target = await realpath(filePath)
        const temp = `${target}.citepo-tmp`
        try {
          await writeFile(temp, output)
          await rename(temp, target)
        } catch (err) {
          await rm(temp, { force: true })
          throw err
        }
      }
      return { before, after: output.length, changed: true }
    }
  } catch {
    // Unsupported or corrupt image: keep the original bytes
  }
  return { before, after: before, changed: false }
}

/**
 * Optimize every raster image in the build output, except the directories listed in
 * `skipDirs` (relative to outDir, e.g. generated share images that are already small).
 */
export async function optimizeOutputImages(
  outDir: string,
  skipDirs: string[] = [],
): Promise<OutputImagesSummary> {
  const entries = await readdir(outDir, { recursive: true })
  const skip = skipDirs.map((dir) => dir.replace(/\/+$/, '') + path.sep)
  const files = entries
    .map(String)
    .filter((entry) => isOptimizableImage(entry) && !skip.some((dir) => entry.startsWith(dir)))
    .map((entry) => path.join(outDir, entry))

  const summary: OutputImagesSummary = {
    scanned: files.length,
    optimized: 0,
    bytesBefore: 0,
    bytesAfter: 0,
  }
  let next = 0
  const worker = async () => {
    while (next < files.length) {
      const result = await optimizeImageFile(files[next++]!)
      summary.bytesBefore += result.before
      summary.bytesAfter += result.after
      if (result.changed) summary.optimized++
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, files.length) }, worker))
  return summary
}

/**
 * Encode a new image for a post as WebP, scaled down to MAX_IMAGE_WIDTH. Returns null
 * for formats that should be copied as they are (SVG, GIF, animations).
 */
export async function encodeAsWebp(input: Buffer, ext: string): Promise<Buffer | null> {
  if (!isOptimizableImage(`x${ext}`)) return null
  try {
    return await optimizeImageBuffer(input, '.webp', 'new')
  } catch {
    return null
  }
}

/** Whether `citepo image optimize` would shrink this source image (reads only the header). */
/** Width divided by height as displayed (EXIF rotation applied); undefined if unreadable. */
export async function imageAspectRatio(filePath: string): Promise<number | undefined> {
  try {
    const meta = await sharp(filePath).metadata()
    if (!meta.width || !meta.height) return undefined
    const rotated = (meta.orientation ?? 1) >= 5
    return rotated ? meta.height / meta.width : meta.width / meta.height
  } catch {
    return undefined
  }
}

export async function canShrinkSourceImage(filePath: string, bytes: number): Promise<boolean> {
  if (!isOptimizableImage(filePath) || bytes < SOURCE_MIN_BYTES) return false
  try {
    const meta = await sharp(filePath, { animated: true }).metadata()
    return needsOptimizing(meta, bytes, path.extname(filePath), 'source')
  } catch {
    return false
  }
}
