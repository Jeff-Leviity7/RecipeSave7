/** A crop as fractions (0 to 1) of the upright photo: left, top, width, height. */
export interface Crop {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Extra room kept around Gemini's box, so the card's edge isn't clipped. */
const MARGIN = 0.015;
/** Boxes smaller than this share of the photo are taken as a misread, and the photo is kept whole. */
const MIN_AREA = 0.04;
/** A box this close to the whole photo isn't worth cropping. */
const NEARLY_WHOLE = 0.96;

/**
 * Turns Gemini's photoCrops ({ photo: 1-based index, box: [ymin, xmin, ymax, xmax] on a 0–1000 scale })
 * into one Crop or null per photo. Anything odd becomes null, which means "keep the whole photo".
 * Forgiving about what models do in practice: photo numbers from 0, a missing photo number,
 * and boxes given as fractions (0–1) instead of 0–1000.
 */
export function cropsFromReader(raw: unknown, photoCount: number): (Crop | null)[] {
  const crops: (Crop | null)[] = Array.from({ length: photoCount }, () => null);
  if (!Array.isArray(raw)) return crops;
  const entries = raw.filter((e) => e && typeof e === 'object') as { photo?: unknown; box?: unknown }[];
  const zeroBased = entries.some((e) => Number(e.photo) === 0);
  entries.forEach((entry, order) => {
    const n = Number(entry.photo);
    const index = Number.isInteger(n) ? (zeroBased ? n : n - 1) : order;
    const box = entry.box;
    if (index < 0 || index >= photoCount || crops[index]) return;
    if (!Array.isArray(box) || box.length !== 4 || !box.every((v) => typeof v === 'number' && isFinite(v))) return;
    const scale = (box as number[]).every((v) => v <= 1) ? 1 : 1000;
    const [ymin, xmin, ymax, xmax] = (box as number[]).map((v) => Math.min(1, Math.max(0, v / scale)));
    if (xmax <= xmin || ymax <= ymin) return;
    crops[index] = tidyCrop({ x: xmin - MARGIN, y: ymin - MARGIN, width: xmax - xmin + 2 * MARGIN, height: ymax - ymin + 2 * MARGIN });
  });
  return crops;
}

/** Keeps a crop inside the photo; null when it is too small to trust or nearly the whole photo. */
export function tidyCrop(c: Crop): Crop | null {
  const x = Math.max(0, c.x);
  const y = Math.max(0, c.y);
  const width = Math.min(1, c.x + c.width) - x;
  const height = Math.min(1, c.y + c.height) - y;
  if (width <= 0 || height <= 0 || width * height < MIN_AREA) return null;
  if (width >= NEARLY_WHOLE && height >= NEARLY_WHOLE) return null;
  return { x, y, width, height };
}

/**
 * Cuts the crop out of the full-size photo, turned upright, as JPEG.
 * `maxSide` shrinks the result too (for previews); leave it out to keep full resolution.
 */
export async function cropImage(photo: Blob, crop: Crop | null | undefined, maxSide = Infinity): Promise<Blob> {
  if (!crop && maxSide === Infinity) return photo;
  const bmp = await createImageBitmap(photo, { imageOrientation: 'from-image' });
  const c = crop ?? { x: 0, y: 0, width: 1, height: 1 };
  const sx = Math.round(c.x * bmp.width);
  const sy = Math.round(c.y * bmp.height);
  const sw = Math.max(1, Math.round(c.width * bmp.width));
  const sh = Math.max(1, Math.round(c.height * bmp.height));
  const scale = Math.min(1, maxSide / Math.max(sw, sh));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(sw * scale);
  canvas.height = Math.round(sh * scale);
  canvas.getContext('2d')!.drawImage(bmp, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  bmp.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not crop the photo.'))), 'image/jpeg', 0.92),
  );
}

export const sameCrop = (a: Crop | null | undefined, b: Crop | null | undefined) =>
  (!a && !b) || (!!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);
