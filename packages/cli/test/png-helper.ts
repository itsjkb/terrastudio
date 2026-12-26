import fs from "node:fs";
import zlib from "node:zlib";

export interface DecodedPng {
  width: number;
  height: number;
  rgba: Uint8Array; // width * height * 4 (straight RGBA)
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Minimal spec-compliant 8-bit RGB / RGBA PNG decoder using Node built-in zlib.
 */
export function decodePngFile(filePath: string): DecodedPng {
  const buf = fs.readFileSync(filePath);
  if (buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) {
    throw new Error(`Not a PNG file: ${filePath}`);
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks: Buffer[] = [];

  let offset = 8;
  while (offset < buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    const data = buf.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;

    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === "IDAT") {
      idatChunks.push(data);
    } else if (type === "IEND") {
      break;
    }
  }

  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(
      `Unsupported PNG format in ${filePath}: bitDepth=${bitDepth}, colorType=${colorType}`,
    );
  }

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const recon = new Uint8Array(height * stride);

  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart];
    const outStart = y * stride;
    const prevStart = (y - 1) * stride;

    for (let x = 0; x < stride; x++) {
      const val = raw[rowStart + 1 + x];
      const a = x >= bpp ? recon[outStart + x - bpp] : 0;
      const b = y > 0 ? recon[prevStart + x] : 0;
      const c = y > 0 && x >= bpp ? recon[prevStart + x - bpp] : 0;

      let out: number;
      if (filter === 0) out = val;
      else if (filter === 1) out = (val + a) & 0xff;
      else if (filter === 2) out = (val + b) & 0xff;
      else if (filter === 3) out = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) out = (val + paethPredictor(a, b, c)) & 0xff;
      else throw new Error(`Unknown PNG filter type ${filter}`);

      recon[outStart + x] = out;
    }
  }

  if (bpp === 4) {
    return { width, height, rgba: recon };
  }

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < recon.length; i += 3, j += 4) {
    rgba[j] = recon[i];
    rgba[j + 1] = recon[i + 1];
    rgba[j + 2] = recon[i + 2];
    rgba[j + 3] = 255;
  }
  return { width, height, rgba };
}

export function getPixelRgba(
  img: DecodedPng,
  x: number,
  y: number,
): [number, number, number, number] {
  const idx = (y * img.width + x) * 4;
  return [img.rgba[idx], img.rgba[idx + 1], img.rgba[idx + 2], img.rgba[idx + 3]];
}

export function countMatchingPixels(
  img: DecodedPng,
  targetRgb: [number, number, number],
  tolerance = 6,
  bounds?: { x0: number; y0: number; x1: number; y1: number },
): number {
  const x0 = bounds?.x0 ?? 0;
  const y0 = bounds?.y0 ?? 0;
  const x1 = bounds?.x1 ?? img.width;
  const y1 = bounds?.y1 ?? img.height;
  const [tr, tg, tb] = targetRgb;
  let count = 0;

  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * img.width + x) * 4;
      if (
        img.rgba[idx + 3] > 200 &&
        Math.abs(img.rgba[idx] - tr) <= tolerance &&
        Math.abs(img.rgba[idx + 1] - tg) <= tolerance &&
        Math.abs(img.rgba[idx + 2] - tb) <= tolerance
      ) {
        count++;
      }
    }
  }
  return count;
}
