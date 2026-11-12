/**
 * TiffDecoder.ts
 * Pure-TypeScript Baseline & Deflate/PackBits TIFF IFD parser and RGBA-to-PNG encoder.
 * Works identically in browser and Node.js environments (uses pako for Deflate/Zlib).
 */

import pako from "pako";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export class TiffDecoder {
  public static isTiff(bytes: Uint8Array): boolean {
    if (bytes.length < 8) return false;
    const isLE = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00;
    const isBE = bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a;
    return isLE || isBE;
  }

  public static parseHeader(bytes: Uint8Array): { width: number; height: number } {
    const decoded = this.decodeToRgba(bytes, true);
    return { width: decoded.width, height: decoded.height };
  }

  public static decodeToRgba(
    bytes: Uint8Array,
    dimensionsOnly = false
  ): { width: number; height: number; rgba: Uint8Array } {
    if (!this.isTiff(bytes)) {
      throw new Error("MALFORMED_TIFF: Invalid TIFF byte-order or magic number.");
    }

    const le = bytes[0] === 0x49;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const ifdOffset = view.getUint32(4, le);
    if (ifdOffset + 2 > bytes.length) {
      throw new Error("MALFORMED_TIFF: IFD offset out of bounds.");
    }

    const numEntries = view.getUint16(ifdOffset, le);
    if (ifdOffset + 2 + numEntries * 12 > bytes.length) {
      throw new Error("MALFORMED_TIFF: IFD entries truncated.");
    }

    const typeSizes: Record<number, number> = {
      1: 1, // BYTE
      2: 1, // ASCII
      3: 2, // SHORT
      4: 4, // LONG
      5: 8, // RATIONAL
    };

    const readTagValues = (entryPos: number): number[] => {
      const type = view.getUint16(entryPos + 2, le);
      const count = view.getUint32(entryPos + 4, le);
      const unitSize = typeSizes[type] || 1;
      const totalBytes = count * unitSize;
      const valOffset = totalBytes <= 4 ? entryPos + 8 : view.getUint32(entryPos + 8, le);
      if (valOffset + totalBytes > bytes.length) return [];

      const vals: number[] = [];
      for (let i = 0; i < count; i++) {
        const pos = valOffset + i * unitSize;
        if (type === 1) vals.push(view.getUint8(pos));
        else if (type === 3) vals.push(view.getUint16(pos, le));
        else if (type === 4) vals.push(view.getUint32(pos, le));
        else if (type === 5) {
          const num = view.getUint32(pos, le);
          const den = view.getUint32(pos + 4, le) || 1;
          vals.push(num / den);
        }
      }
      return vals;
    };

    let width = 0;
    let height = 0;
    let compression = 1;
    let photometric = 2;
    let samplesPerPixel = 0;
    let rowsPerStrip = 0;
    let stripOffsets: number[] = [];
    let stripByteCounts: number[] = [];
    let bitsPerSample: number[] = [8];

    for (let i = 0; i < numEntries; i++) {
      const entryPos = ifdOffset + 2 + i * 12;
      const tag = view.getUint16(entryPos, le);
      const vals = readTagValues(entryPos);
      if (vals.length === 0) continue;

      switch (tag) {
        case 256:
          width = vals[0];
          break;
        case 257:
          height = vals[0];
          break;
        case 258:
          bitsPerSample = vals;
          break;
        case 259:
          compression = vals[0];
          break;
        case 262:
          photometric = vals[0];
          break;
        case 273:
          stripOffsets = vals;
          break;
        case 277:
          samplesPerPixel = vals[0];
          break;
        case 278:
          rowsPerStrip = vals[0];
          break;
        case 279:
          stripByteCounts = vals;
          break;
      }
    }

    if (width <= 0 || height <= 0 || width > 16384 || height > 16384) {
      throw new Error("MALFORMED_TIFF: Invalid or missing TIFF dimensions.");
    }

    if (dimensionsOnly) {
      return { width, height, rgba: new Uint8Array(0) };
    }

    if (samplesPerPixel === 0) {
      samplesPerPixel = bitsPerSample.length >= 3 ? bitsPerSample.length : photometric === 2 ? 3 : 1;
    }
    if (!rowsPerStrip || rowsPerStrip > height) {
      rowsPerStrip = height;
    }

    if (stripOffsets.length === 0) {
      throw new Error("MALFORMED_TIFF: Missing StripOffsets tag.");
    }

    const expectedRawBytes = width * height * samplesPerPixel;
    const rawPixels = new Uint8Array(expectedRawBytes);
    let writePos = 0;

    for (let s = 0; s < stripOffsets.length; s++) {
      const offset = stripOffsets[s];
      const byteCount = stripByteCounts[s] ?? bytes.length - offset;
      if (offset < 0 || offset + byteCount > bytes.length) {
        throw new Error("MALFORMED_TIFF: Strip data out of bounds.");
      }
      const stripSlice = bytes.subarray(offset, offset + byteCount);
      let decodedStrip: Uint8Array;

      if (compression === 1) {
        decodedStrip = stripSlice;
      } else if (compression === 8 || compression === 32946) {
        decodedStrip = pako.inflate(stripSlice);
      } else if (compression === 32773) {
        decodedStrip = this.unpackBits(stripSlice);
      } else {
        throw new Error(`UNSUPPORTED_TIFF_COMPRESSION: Compression scheme ${compression} is not supported.`);
      }

      const copyLen = Math.min(decodedStrip.length, expectedRawBytes - writePos);
      if (copyLen > 0) {
        rawPixels.set(decodedStrip.subarray(0, copyLen), writePos);
        writePos += copyLen;
      }
    }

    const rgba = new Uint8Array(width * height * 4);
    const numPixels = width * height;
    for (let p = 0; p < numPixels; p++) {
      const srcIdx = p * samplesPerPixel;
      const dstIdx = p * 4;
      if (samplesPerPixel >= 4) {
        rgba[dstIdx] = rawPixels[srcIdx];
        rgba[dstIdx + 1] = rawPixels[srcIdx + 1];
        rgba[dstIdx + 2] = rawPixels[srcIdx + 2];
        rgba[dstIdx + 3] = rawPixels[srcIdx + 3];
      } else if (samplesPerPixel === 3) {
        rgba[dstIdx] = rawPixels[srcIdx];
        rgba[dstIdx + 1] = rawPixels[srcIdx + 1];
        rgba[dstIdx + 2] = rawPixels[srcIdx + 2];
        rgba[dstIdx + 3] = 255;
      } else {
        const gray = photometric === 0 ? 255 - rawPixels[srcIdx] : rawPixels[srcIdx];
        rgba[dstIdx] = gray;
        rgba[dstIdx + 1] = gray;
        rgba[dstIdx + 2] = gray;
        rgba[dstIdx + 3] = samplesPerPixel === 2 ? rawPixels[srcIdx + 1] : 255;
      }
    }

    return { width, height, rgba };
  }

  private static unpackBits(src: Uint8Array): Uint8Array {
    const out: number[] = [];
    let i = 0;
    while (i < src.length) {
      const n = (src[i++] << 24) >> 24; // signed 8-bit
      if (n >= 0 && n <= 127) {
        const count = n + 1;
        for (let k = 0; k < count && i < src.length; k++) {
          out.push(src[i++]);
        }
      } else if (n >= -127 && n <= -1) {
        const count = 1 - n;
        const val = i < src.length ? src[i++] : 0;
        for (let k = 0; k < count; k++) {
          out.push(val);
        }
      }
    }
    return new Uint8Array(out);
  }

  public static encodeRgbaToPng(width: number, height: number, rgba: Uint8Array): Uint8Array {
    const rowStride = width * 4;
    const rawScanlines = new Uint8Array((rowStride + 1) * height);
    for (let y = 0; y < height; y++) {
      const dstRow = y * (rowStride + 1);
      rawScanlines[dstRow] = 0; // Filter type 0 (None)
      rawScanlines.set(rgba.subarray(y * rowStride, (y + 1) * rowStride), dstRow + 1);
    }

    const compressed = pako.deflate(rawScanlines);

    const makeChunk = (type: string, data: Uint8Array): Uint8Array => {
      const chunk = new Uint8Array(12 + data.length);
      const view = new DataView(chunk.buffer);
      view.setUint32(0, data.length, false);
      for (let i = 0; i < 4; i++) {
        chunk[4 + i] = type.charCodeAt(i);
      }
      chunk.set(data, 8);
      const crc = crc32(chunk.subarray(4, 8 + data.length));
      view.setUint32(8 + data.length, crc, false);
      return chunk;
    };

    const ihdr = new Uint8Array(13);
    const ihdrView = new DataView(ihdr.buffer);
    ihdrView.setUint32(0, width, false);
    ihdrView.setUint32(4, height, false);
    ihdr[8] = 8; // bit depth 8
    ihdr[9] = 6; // color type 6 (RGBA)
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdrChunk = makeChunk("IHDR", ihdr);
    const idatChunk = makeChunk("IDAT", compressed);
    const iendChunk = makeChunk("IEND", new Uint8Array(0));

    const out = new Uint8Array(sig.length + ihdrChunk.length + idatChunk.length + iendChunk.length);
    let pos = 0;
    for (const part of [sig, ihdrChunk, idatChunk, iendChunk]) {
      out.set(part, pos);
      pos += part.length;
    }
    return out;
  }

  public static decodeToPng(bytes: Uint8Array): { width: number; height: number; pngBytes: Uint8Array } {
    const { width, height, rgba } = this.decodeToRgba(bytes, false);
    const pngBytes = this.encodeRgbaToPng(width, height, rgba);
    return { width, height, pngBytes };
  }
}

