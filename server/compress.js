// Makes stored photos small: a phone photo of a receipt is 3–5 MB, after this about 200–400 KB, still sharp enough
// to read every number. PDFs and HEIC (which this server cannot decode) are kept as they are.
import fs from 'node:fs';
import sharp from 'sharp';

export const MAX_EDGE = Number(process.env.IMAGE_MAX_EDGE || 2000);
export const JPEG_QUALITY = Number(process.env.IMAGE_JPEG_QUALITY || 80);
const MIN_BYTES = 350 * 1024;

sharp.cache(false);
sharp.concurrency(1);

/**
 * Re-encodes the image at `file` in place when that makes it smaller.
 * Returns { size } of the new file, or null when the file was left unchanged.
 */
export async function compressStoredImage(file, mime) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime)) return null;
  try {
    const before = fs.statSync(file).size;
    const img = sharp(file, { failOn: 'none', limitInputPixels: 80_000_000 });
    const meta = await img.metadata();
    const longEdge = Math.max(meta.width || 0, meta.height || 0);
    if (before < MIN_BYTES && longEdge <= MAX_EDGE && mime === 'image/jpeg') return null;
    const buf = await img
      .rotate() // apply the camera's orientation, then drop the EXIF data (it can hold the GPS position)
      .resize({ width: MAX_EDGE, height: MAX_EDGE, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: JPEG_QUALITY, mozjpeg: true })
      .toBuffer();
    if (buf.length >= before && mime === 'image/jpeg') return null;
    fs.writeFileSync(file, buf);
    return { size: buf.length, before };
  } catch (e) {
    console.error('[compress]', e.message);
    return null;
  }
}

/** For AI requests: a JPEG of the image no larger than the model needs (long edge 1600 px). */
export async function imageForAi(buffer) {
  return sharp(buffer, { failOn: 'none' })
    .rotate()
    .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 82 })
    .toBuffer();
}
