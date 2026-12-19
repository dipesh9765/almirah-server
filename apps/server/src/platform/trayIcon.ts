import type { TrayTone } from '../runtime/trayView.js';

type Rgb = readonly [number, number, number];

/** Same green as the phone app's accent, so both ends look like one product. */
const INK: Rgb = [31, 95, 58];
/** Pale body: readable on both the light and the dark Windows taskbar. */
const BODY: Rgb = [246, 240, 228];

const TONE_RGB: Record<TrayTone, Rgb> = {
  running: [46, 160, 67],
  paused: [140, 140, 140],
  busy: [214, 150, 20],
  error: [200, 50, 50],
};

/** Windows picks the nearest size per display scaling (100% → 16, 125% → 20, 150% → 24, 200% → 32). */
const SIZES = [16, 20, 24, 32] as const;
const SUPERSAMPLE = 4;

/**
 * The tray icon as a base64 ICO: a two-door almirah with a status dot in the
 * corner. Drawn in code so there is no icon file to ship or keep in sync.
 */
export function trayIcon(tone: TrayTone): string {
  return encodeIco(SIZES.map((size) => render(size, TONE_RGB[tone]))).toString('base64');
}

/** Colour at a point in the unit square, or null for transparent. Shapes are listed top layer first. */
function paint(x: number, y: number, status: Rgb): Rgb | null {
  const badge = Math.hypot(x - 0.75, y - 0.75);
  if (badge <= 0.2) return status;
  if (badge <= 0.27) return null; // gap so the dot reads as separate from the cupboard
  const feet = inRect(x, y, 0.17, 0.84, 0.29, 0.96) || inRect(x, y, 0.55, 0.84, 0.67, 0.96);
  if (feet) return INK;
  const d = roundRect(x, y, 0.1, 0.04, 0.74, 0.87, 0.09);
  if (d > 0) return null;
  if (d > -0.075) return INK; // outline
  const divider = inRect(x, y, 0.395, 0.04, 0.445, 0.87);
  const handles = inRect(x, y, 0.3, 0.36, 0.36, 0.56) || inRect(x, y, 0.48, 0.36, 0.54, 0.56);
  return divider || handles ? INK : BODY;
}

function inRect(x: number, y: number, x0: number, y0: number, x1: number, y1: number): boolean {
  return x >= x0 && x <= x1 && y >= y0 && y <= y1;
}

/** Signed distance to a rounded rectangle: negative inside. */
function roundRect(x: number, y: number, x0: number, y0: number, x1: number, y1: number, r: number): number {
  const qx = Math.abs(x - (x0 + x1) / 2) - (x1 - x0) / 2 + r;
  const qy = Math.abs(y - (y0 + y1) / 2) - (y1 - y0) / 2 + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

interface Image {
  size: number;
  /** RGBA, top row first. */
  rgba: Uint8Array;
}

/** Averages SUPERSAMPLE² samples per pixel for smooth edges at tray sizes. */
function render(size: number, status: Rgb): Image {
  const rgba = new Uint8Array(size * size * 4);
  const n = SUPERSAMPLE * SUPERSAMPLE;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let covered = 0;
      for (let sy = 0; sy < SUPERSAMPLE; sy++) {
        for (let sx = 0; sx < SUPERSAMPLE; sx++) {
          const c = paint(
            (px + (sx + 0.5) / SUPERSAMPLE) / size,
            (py + (sy + 0.5) / SUPERSAMPLE) / size,
            status,
          );
          if (!c) continue;
          r += c[0];
          g += c[1];
          b += c[2];
          covered++;
        }
      }
      if (covered === 0) continue;
      // Straight (not premultiplied) alpha, as ICO expects.
      rgba.set(
        [r / covered, g / covered, b / covered, (255 * covered) / n].map(Math.round),
        (py * size + px) * 4,
      );
    }
  }
  return { size, rgba };
}

/** 32-bit ICO with one BMP image per size. */
function encodeIco(images: Image[]): Buffer {
  const dataSizes = images.map(({ size }) => 40 + size * size * 4 + maskRowBytes(size) * size);
  const headerBytes = 6 + 16 * images.length;
  const buf = Buffer.alloc(headerBytes + dataSizes.reduce((a, b) => a + b, 0));
  buf.writeUInt16LE(1, 2); // type: icon
  buf.writeUInt16LE(images.length, 4);
  let offset = headerBytes;
  images.forEach(({ size, rgba }, i) => {
    const entry = 6 + 16 * i;
    buf.writeUInt8(size % 256, entry); // 256 is stored as 0
    buf.writeUInt8(size % 256, entry + 1);
    buf.writeUInt16LE(1, entry + 4); // planes
    buf.writeUInt16LE(32, entry + 6); // bpp
    buf.writeUInt32LE(dataSizes[i] ?? 0, entry + 8);
    buf.writeUInt32LE(offset, entry + 12);
    buf.writeUInt32LE(40, offset); // BITMAPINFOHEADER
    buf.writeInt32LE(size, offset + 4);
    buf.writeInt32LE(size * 2, offset + 8); // height covers colour + AND mask
    buf.writeUInt16LE(1, offset + 12);
    buf.writeUInt16LE(32, offset + 14);
    const pixels = offset + 40;
    for (let y = 0; y < size; y++) {
      const row = (size - 1 - y) * size * 4; // BMP rows are stored bottom-up
      for (let x = 0; x < size; x++) {
        const s = (y * size + x) * 4;
        buf.set([rgba[s + 2] ?? 0, rgba[s + 1] ?? 0, rgba[s] ?? 0, rgba[s + 3] ?? 0], pixels + row + x * 4);
      }
    }
    // The AND mask stays all zero: transparency comes from the alpha channel.
    offset += dataSizes[i] ?? 0;
  });
  return buf;
}

/** 1 bit per pixel, rows padded to 4 bytes. */
function maskRowBytes(size: number): number {
  return Math.ceil(size / 32) * 4;
}
