/**
 * A photo the designer brings themselves — the only path to a picture that costs zero Figma API reads.
 *
 * Figma bills Tier-1 for every `/v1/images` call, and a free plan or a View/Collab seat gets roughly **20 per
 * month** (https://developers.figma.com/docs/rest-api/rate-limits/). Once that allowance is gone the app can
 * explain the wait, cache what it already paid for, and stop making it worse — but it cannot invent the pixels.
 * Someone holding the JPG in their Downloads folder never needed a metered endpoint at all, so the inspector
 * lets them attach it directly.
 *
 * Where those bytes are allowed to go is deliberate, and it is the whole reason this module is separate:
 *
 * - the **local deck** (IndexedDB) keeps them, so reload shows the photo forever, online or off;
 * - the **project export** (`.devready.json`, the ZIP's `assets/`) keeps them, because a file may be a megabyte;
 * - the **share code / clipboard** never does — `leanShareBundle` drops `data:` image urls and keeps the
 *   `{type:'IMAGE'}` marker, because ~350 kB of base64 in a chat-window paste is precisely the failure the lean
 *   transfer exists to prevent.
 *
 * The pure parts (`photoSteps`, `choosePhotoStep`, `photoBytes`) are separated from the DOM work so the budget
 * arithmetic is testable without a browser, and so the resize ladder is a fact about the numbers rather than a
 * side effect of canvas timing.
 */
import { usableImageUrl } from './imageFill';

/**
 * `usableImageUrl` refuses a data URL past 400k, and a url it refuses is a photo that never paints. The budget
 * is deliberately below that ceiling, so an accepted upload cannot be re-rejected by the gate that paints it.
 */
export const LOCAL_PHOTO_BUDGET_CHARS = 360_000;
/** Longest edge kept. Screens are inspected around 1400px; beyond that is bytes nobody sees. */
export const LOCAL_PHOTO_MAX_DIM = 1400;
/** A 60 MB TIFF is not a photo slot filler; it is a download that will not decode in a tab. */
export const LOCAL_PHOTO_MAX_SOURCE_BYTES = 12 * 1024 * 1024;
const PHOTO_SCALES = [1, 0.72, 0.5, 0.34];
const PHOTO_QUALITIES = [0.82, 0.68, 0.54, 0.4];

export interface PhotoStep {
  scale: number;
  quality: number;
  width: number;
  height: number;
}

export interface PhotoCandidate extends PhotoStep {
  /** Encoded length in characters, as it would sit inside the deck. */
  length: number;
}

/** An upload is flattened to JPEG, so a source's own size only has to be decodable. */
export function isDecodableImageType(type: string): boolean {
  return /^image\/(png|jpe?g|webp|gif|avif)$/i.test(type || '');
}

/**
 * The ladder, sharpest first. It stops as soon as a step is already small enough that the first try will fit:
 * a 48px icon that needs no resample should not be re-compressed at all.
 */
export function photoSteps(width: number, height: number): PhotoStep[] {
  const w = Math.max(1, Math.round(Math.abs(width) || 1));
  const h = Math.max(1, Math.round(Math.abs(height) || 1));
  // A photo bigger than the inspection width loses nothing by arriving at it, and a small one is left alone:
  // `fit` is 1 whenever the source already fits, so the first rung is the source itself.
  const fit = Math.min(1, LOCAL_PHOTO_MAX_DIM / Math.max(w, h));
  const steps: PhotoStep[] = [];
  for (const scale of PHOTO_SCALES) {
    const effective = Math.max(0.05, scale * fit);
    const stepWidth = Math.max(1, Math.round(w * effective));
    const stepHeight = Math.max(1, Math.round(h * effective));
    for (const quality of PHOTO_QUALITIES) steps.push({ scale: effective, quality, width: stepWidth, height: stepHeight });
    // Below this, another rung of resolution buys less than the compression it needs.
    if (steps.length >= PHOTO_SCALES.length * 2) break;
  }
  return steps;
}

/**
 * The sharpest candidate that still fits. Not the smallest: an upload that lands at 40 kB when 340 kB was
 * available is a blurry photo the user will blame the app for.
 */
export function choosePhotoStep(candidates: PhotoCandidate[]): PhotoCandidate | null {
  let best: PhotoCandidate | null = null;
  for (const candidate of candidates) {
    if (candidate.length > LOCAL_PHOTO_BUDGET_CHARS) continue;
    if (!best || candidate.length > best.length) best = candidate;
  }
  return best;
}

/** Bytes a data URL actually holds (base64 carries 3 for every 4 characters, minus the header). */
export function photoBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  return Math.max(0, Math.floor((dataUrl.length - comma - 1) * 0.75));
}

export const isLocalPhoto = (url: string | undefined): boolean => /^data:image\//i.test(url || '');

/** A Figma-rendered link: paintable here, and cheap enough to be worth shipping inside a share code. */
export const isSharedPhotoPointer = (url: string | undefined): boolean => /^https?:\/\//i.test(url || '') && !!usableImageUrl(url);

/** A local upload plus the marker it fills in: what the deck keeps and what the clipboard must not. */
export function hasImageFill(layer: { fills?: { type?: string }[] } | undefined): boolean {
  return !!layer?.fills?.some(f => f && f.type === 'IMAGE');
}

export interface IngestedPhoto {
  dataUrl: string;
  width: number;
  height: number;
  bytes: number;
  resampled: boolean;
}

export class PhotoUploadError extends Error {}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject(new PhotoUploadError('The file could not be read.')));
    reader.onerror = () => reject(new PhotoUploadError('The file could not be read.'));
    reader.readAsDataURL(file);
  });
}

function loadDecoded(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new PhotoUploadError('That file is not an image a browser can decode.'));
    img.src = src;
  });
}

/** A PNG logo under budget arrives untouched — re-encoding it would throw away its alpha for nothing. */
function fitsBudget(dataUrl: string): boolean {
  return dataUrl.length <= LOCAL_PHOTO_BUDGET_CHARS && !!usableImageUrl(dataUrl);
}

/**
 * Read, decode, and resample until the result is small enough to live in a deck and still paint.
 *
 * Every step is tried in order and the sharpest one that fits wins. If the browser has no 2d canvas (a stripped
 * embed), the original is kept only when it already fits — an upload that would be rejected by `usableImageUrl`
 * is refused here, with the reason, rather than silently becoming a striped box again.
 */
export async function ingestPhotoFile(file: File): Promise<IngestedPhoto> {
  if (!file) throw new PhotoUploadError('Pick a file first.');
  if (!isDecodableImageType(file.type)) {
    throw new PhotoUploadError(`"${file.type || 'that type'}" is not a web image. Use PNG, JPG, WebP, GIF or AVIF.`);
  }
  if (file.size > LOCAL_PHOTO_MAX_SOURCE_BYTES) {
    throw new PhotoUploadError(`That file is ${(file.size / 1024 / 1024).toFixed(1)} MB. Export it around ${LOCAL_PHOTO_MAX_DIM}px and try again.`);
  }
  const raw = await readAsDataUrl(file);
  if (fitsBudget(raw) && file.type === 'image/png') {
    return { dataUrl: raw, width: 0, height: 0, bytes: photoBytes(raw), resampled: false };
  }
  const image = await loadDecoded(raw);
  const width = image.naturalWidth || image.width || 0;
  const height = image.naturalHeight || image.height || 0;
  if (!width || !height) throw new PhotoUploadError('The image reported no size, so it cannot be resized.');
  let lastLength = raw.length;
  for (const step of photoSteps(width, height)) {
    const encoded = encodeJpeg(image, step);
    if (!encoded) break; // no canvas in this browser: only a pass-through can work, and the budget check below says so
    lastLength = encoded.length;
    const candidate = choosePhotoStep([stepCandidate(step, encoded.length)]);
    if (candidate) {
      return {
        dataUrl: encoded,
        width: step.width,
        height: step.height,
        bytes: photoBytes(encoded),
        resampled: step.scale < 1 || step.quality < PHOTO_QUALITIES[0]
      };
    }
  }
  throw new PhotoUploadError(
    `Even at its smallest this image is ${(lastLength / 1000).toFixed(0)}k characters — above the ${Math.round(LOCAL_PHOTO_BUDGET_CHARS / 1000)}k a deck can carry. Export it at or below ${LOCAL_PHOTO_MAX_DIM}px wide.`
  );
}

function stepCandidate(step: PhotoStep, length: number): PhotoCandidate {
  return { ...step, length };
}

/** The same decoded element is drawn at every rung, so it is decoded exactly once. */
function encodeJpeg(image: HTMLImageElement, step: PhotoStep): string | null {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = step.width;
    canvas.height = step.height;
    const ctx = canvas.getContext('2d');
    if (!ctx || typeof canvas.toDataURL !== 'function') return null;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, step.width, step.height);
    return canvas.toDataURL('image/jpeg', step.quality);
  } catch {
    return null;
  }
}

/** One sentence, ready for a toast. The reason is always actionable: what to change, not that it failed. */
export function photoUploadMessage(err: unknown): string {
  if (err instanceof PhotoUploadError) return err.message;
  return err instanceof Error && err.message ? err.message : 'That photo could not be read.';
}
