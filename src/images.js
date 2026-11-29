// Every upload is decoded and re-encoded. That removes hidden data (such as the GPS position in phone
// photos) and anything disguised as a picture.
import sharp from 'sharp';
import { HttpError } from './security/validate.js';

sharp.cache(false);
sharp.concurrency(1);

// Decoding big pictures uses a lot of memory, so they are processed one at a time with a short queue.
let tail = Promise.resolve();
let waiting = 0;
function queued(work) {
  if (waiting >= 12) return Promise.reject(new HttpError(503, 'Busy with other uploads. Try again shortly.'));
  waiting += 1;
  const run = tail.then(work).finally(() => { waiting -= 1; });
  tail = run.catch(() => {});
  return run;
}
const open = (buf) => sharp(buf, { limitInputPixels: 40_000_000, failOn: 'error' }).rotate();

async function check(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) throw new HttpError(400, 'Choose a picture');
  const meta = await sharp(buf, { limitInputPixels: 40_000_000 }).metadata().catch(() => null);
  if (!meta || !['jpeg', 'png', 'webp'].includes(meta.format)) throw new HttpError(400, 'Use a JPG, PNG or WebP picture');
}
const guard = (p) => p.catch(() => { throw new HttpError(400, 'That picture could not be read'); });

export const productImages = (buf) => queued(async () => {
  await check(buf);
  const full = await guard(open(buf).resize(1400, 1400, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 80 }).toBuffer());
  const thumb = await guard(sharp(full).resize(480, 480, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 72 }).toBuffer());
  const tiny = await guard(sharp(full).resize(40, 40, { fit: 'inside' }).toBuffer());
  // The "sold" version is made from a 40-pixel copy, so the detail is truly gone, not just hidden.
  const blur = await guard(sharp(tiny).resize(480, 480, { fit: 'inside' }).blur(8).webp({ quality: 50 }).toBuffer());
  return { full, thumb, blur };
});
export const avatarImage = (buf) => queued(async () => {
  await check(buf);
  const meta = await sharp(buf).metadata();
  if (meta.width * meta.height > 16_000_000) throw new HttpError(400, 'Use a smaller picture (under 16 megapixels)');
  return guard(open(buf).resize(256, 256, { fit: 'cover' }).webp({ quality: 80 }).toBuffer());
});
