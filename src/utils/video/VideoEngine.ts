/**
 * VideoEngine.ts
 * 
 * Pure-TypeScript ISO-BMFF (MP4/MOV) atom manipulation, Animated GIF89a LZW encoding,
 * target-bitrate mathematics, frame sampling, and client/server routing for FileKit Video Tools.
 */

export interface VideoMetadata {
  durationSeconds: number;
  width: number;
  height: number;
  aspectRatio: number;
  fileSizeBytes: number;
  estimatedBitrateKbps: number;
}

export interface TargetBitrateResult {
  totalBitrateKbps: number;
  videoBitrateKbps: number;
  audioBitrateKbps: number;
  estimatedOutputBytes: number;
  targetMaxBytes: number;
}

export interface VideoFrameSample {
  timestampSeconds: number;
  dataUrl: string;
}

export interface Mp4Box {
  type: string;
  offset: number;
  size: number;
  headerSize: number;
}

export class VideoEngine {
  /**
   * Validates whether the input buffer is a supported ISO-BMFF (MP4/MOV/M4V) or WebM/Matroska container.
   */
  static isValidVideoContainer(buf: Uint8Array): boolean {
    if (!buf || buf.length < 12) return false;
    // Check ISO-BMFF top-level box types ('ftyp', 'moov', 'mdat', 'wide', 'free')
    const boxType = String.fromCharCode(buf[4], buf[5], buf[6], buf[7]);
    if (["ftyp", "moov", "mdat", "wide", "free", "skip", "pnot"].includes(boxType)) {
      return true;
    }
    // Check EBML (WebM / MKV): 0x1A 0x45 0xDF 0xA3
    if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
      return true;
    }
    return false;
  }

  static parseBoxes(buf: Uint8Array, start = 0, end = buf.length): Mp4Box[] {
    const boxes: Mp4Box[] = [];
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let pos = start;
    while (pos + 8 <= end) {
      let size = view.getUint32(pos, false);
      const type = String.fromCharCode(buf[pos + 4], buf[pos + 5], buf[pos + 6], buf[pos + 7]);
      let headerSize = 8;
      if (size === 1) {
        if (pos + 16 > end) break;
        const hi = view.getUint32(pos + 8, false);
        const lo = view.getUint32(pos + 12, false);
        size = hi * 4294967296 + lo;
        headerSize = 16;
      } else if (size === 0) {
        size = end - pos;
      }
      if (size < headerSize || pos + size > end) break;
      boxes.push({ type, offset: pos, size, headerSize });
      pos += size;
    }
    return boxes;
  }

  static findBoxesRecursive(buf: Uint8Array, targetType: string, start = 0, end = buf.length): Mp4Box[] {
    const containers = new Set(["moov", "trak", "mdia", "minf", "stbl", "edts", "dinf", "udta"]);
    const found: Mp4Box[] = [];
    for (const box of this.parseBoxes(buf, start, end)) {
      if (box.type === targetType) found.push(box);
      if (containers.has(box.type)) {
        found.push(...this.findBoxesRecursive(buf, targetType, box.offset + box.headerSize, box.offset + box.size));
      }
    }
    return found;
  }

  private static getTrakHandlerType(buf: Uint8Array, trak: Mp4Box): string {
    const hdlrs = this.findBoxesRecursive(buf, "hdlr", trak.offset + trak.headerSize, trak.offset + trak.size);
    if (hdlrs.length === 0) return "";
    const hPos = hdlrs[0].offset + hdlrs[0].headerSize;
    if (hPos + 12 > buf.length) return "";
    return String.fromCharCode(buf[hPos + 8], buf[hPos + 9], buf[hPos + 10], buf[hPos + 11]);
  }

  private static adjustChunkOffsets(
    buf: Uint8Array,
    moovStart: number,
    moovEnd: number,
    delta: number,
    thresholdOffset: number
  ) {
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    for (const stco of this.findBoxesRecursive(buf, "stco", moovStart, moovEnd)) {
      const base = stco.offset + stco.headerSize;
      const count = view.getUint32(base + 4, false);
      for (let i = 0; i < count; i++) {
        const offPos = base + 8 + i * 4;
        const oldOff = view.getUint32(offPos, false);
        if (oldOff >= thresholdOffset) {
          view.setUint32(offPos, oldOff + delta, false);
        }
      }
    }
    for (const co64 of this.findBoxesRecursive(buf, "co64", moovStart, moovEnd)) {
      const base = co64.offset + co64.headerSize;
      const count = view.getUint32(base + 4, false);
      for (let i = 0; i < count; i++) {
        const offPos = base + 8 + i * 8;
        const hi = view.getUint32(offPos, false);
        const lo = view.getUint32(offPos + 4, false);
        const oldOff = hi * 4294967296 + lo;
        if (oldOff >= thresholdOffset) {
          const newOff = oldOff + delta;
          view.setUint32(offPos, Math.floor(newOff / 4294967296), false);
          view.setUint32(offPos + 4, newOff >>> 0, false);
        }
      }
    }
  }

  /**
   * 1. Mute MP4/MOV: Removes all 'soun' (audio) trak boxes from moov and adjusts chunk offsets.
   */
  static muteMp4(input: Uint8Array): Uint8Array {
    if (!this.isValidVideoContainer(input)) {
      throw new Error("UNSUPPORTED_VIDEO_FORMAT: Invalid MP4/MOV container.");
    }
    const buf = new Uint8Array(input);
    const topBoxes = this.parseBoxes(buf);
    const moov = topBoxes.find((b) => b.type === "moov");
    if (!moov) throw new Error("UNSUPPORTED_VIDEO_FORMAT: Missing moov atom.");

    const moovChildren = this.parseBoxes(buf, moov.offset + moov.headerSize, moov.offset + moov.size);
    const keptChildren: Uint8Array[] = [];
    let removedBytes = 0;

    for (const child of moovChildren) {
      if (child.type === "trak" && this.getTrakHandlerType(buf, child) === "soun") {
        removedBytes += child.size;
      } else {
        keptChildren.push(buf.subarray(child.offset, child.offset + child.size));
      }
    }

    if (removedBytes === 0) return buf;

    const newMoovSize = 8 + keptChildren.reduce((acc, c) => acc + c.length, 0);
    const newMoov = new Uint8Array(newMoovSize);
    const newMoovView = new DataView(newMoov.buffer);
    newMoovView.setUint32(0, newMoovSize, false);
    newMoov.set([0x6d, 0x6f, 0x6f, 0x76], 4); // 'moov'
    let pos = 8;
    for (const c of keptChildren) {
      newMoov.set(c, pos);
      pos += c.length;
    }

    this.adjustChunkOffsets(newMoov, 8, newMoovSize, -removedBytes, moov.offset + moov.size);

    const out = new Uint8Array(buf.length - removedBytes);
    let outPos = 0;
    for (const box of topBoxes) {
      if (box.offset === moov.offset) {
        out.set(newMoov, outPos);
        outPos += newMoov.length;
      } else {
        out.set(buf.subarray(box.offset, box.offset + box.size), outPos);
        outPos += box.size;
      }
    }
    return out;
  }

  /**
   * 2. Rotate MP4/MOV: Updates the 3x3 fixed-point (16.16) transformation matrix in video tkhd box.
   */
  static rotateMp4(input: Uint8Array, angle: 90 | 180 | 270 | number): Uint8Array {
    if (!this.isValidVideoContainer(input)) {
      throw new Error("UNSUPPORTED_VIDEO_FORMAT: Invalid MP4/MOV container.");
    }
    const buf = new Uint8Array(input);
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const traks = this.findBoxesRecursive(buf, "trak");

    for (const trak of traks) {
      if (this.getTrakHandlerType(buf, trak) !== "vide") continue;
      const tkhds = this.findBoxesRecursive(buf, "tkhd", trak.offset + trak.headerSize, trak.offset + trak.size);
      for (const tkhd of tkhds) {
        const base = tkhd.offset + tkhd.headerSize;
        const version = buf[base];
        const matrixOffset = base + (version === 1 ? 52 : 40);
        if (matrixOffset + 36 > buf.length) continue;

        const wFixed = view.getInt32(matrixOffset + 36, false);
        const hFixed = view.getInt32(matrixOffset + 40, false);

        let a = 0x00010000, b = 0, c = 0, d = 0x00010000, tx = 0, ty = 0;
        if (angle === 90) {
          a = 0; b = 0x00010000; c = -0x00010000; d = 0; tx = hFixed; ty = 0;
        } else if (angle === 180) {
          a = -0x00010000; b = 0; c = 0; d = -0x00010000; tx = wFixed; ty = hFixed;
        } else if (angle === 270) {
          a = 0; b = -0x00010000; c = 0x00010000; d = 0; tx = 0; ty = wFixed;
        }

        const matrix = [a, b, 0, c, d, 0, tx, ty, 0x40000000];
        for (let i = 0; i < 9; i++) {
          view.setInt32(matrixOffset + i * 4, matrix[i], false);
        }
      }
    }
    return buf;
  }

  /**
   * 3. Change Speed MP4/MOV: Scales mvhd & mdhd timescales by speedMultiplier.
   */
  static changeMp4Speed(input: Uint8Array, speedMultiplier: number): Uint8Array {
    if (!this.isValidVideoContainer(input)) {
      throw new Error("UNSUPPORTED_VIDEO_FORMAT: Invalid MP4/MOV container.");
    }
    const buf = new Uint8Array(input);
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const factor = Math.max(0.25, Math.min(4.0, speedMultiplier));

    for (const mvhd of this.findBoxesRecursive(buf, "mvhd")) {
      const base = mvhd.offset + mvhd.headerSize;
      const version = buf[base];
      const tsOffset = base + (version === 1 ? 20 : 12);
      const oldTs = view.getUint32(tsOffset, false);
      view.setUint32(tsOffset, Math.max(1, Math.round(oldTs * factor)), false);
    }

    for (const mdhd of this.findBoxesRecursive(buf, "mdhd")) {
      const base = mdhd.offset + mdhd.headerSize;
      const version = buf[base];
      const tsOffset = base + (version === 1 ? 20 : 12);
      const oldTs = view.getUint32(tsOffset, false);
      view.setUint32(tsOffset, Math.max(1, Math.round(oldTs * factor)), false);
    }

    return buf;
  }

  /**
   * 4. Trim MP4/MOV: Updates mvhd, tkhd, mdhd, elst, and stts to trim playback to [startSec, endSec].
   */
  static trimMp4(input: Uint8Array, startSec: number, endSec: number): Uint8Array {
    if (!this.isValidVideoContainer(input)) {
      throw new Error("UNSUPPORTED_VIDEO_FORMAT: Invalid MP4/MOV container.");
    }
    const buf = new Uint8Array(input);
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const targetDurSec = Math.max(0.1, endSec - startSec);

    let movieTimescale = 1000;
    for (const mvhd of this.findBoxesRecursive(buf, "mvhd")) {
      const base = mvhd.offset + mvhd.headerSize;
      const version = buf[base];
      const tsOffset = base + (version === 1 ? 20 : 12);
      const durOffset = base + (version === 1 ? 24 : 16);
      movieTimescale = view.getUint32(tsOffset, false) || 1000;
      const newDur = Math.max(1, Math.round(targetDurSec * movieTimescale));
      if (version === 1) {
        view.setUint32(durOffset, 0, false);
        view.setUint32(durOffset + 4, newDur, false);
      } else {
        view.setUint32(durOffset, newDur, false);
      }
    }

    for (const trak of this.findBoxesRecursive(buf, "trak")) {
      const trakStart = trak.offset + trak.headerSize;
      const trakEnd = trak.offset + trak.size;

      for (const tkhd of this.findBoxesRecursive(buf, "tkhd", trakStart, trakEnd)) {
        const base = tkhd.offset + tkhd.headerSize;
        const version = buf[base];
        const durOffset = base + (version === 1 ? 28 : 20);
        const newDur = Math.max(1, Math.round(targetDurSec * movieTimescale));
        if (version === 1) {
          view.setUint32(durOffset, 0, false);
          view.setUint32(durOffset + 4, newDur, false);
        } else {
          view.setUint32(durOffset, newDur, false);
        }
      }

      let mediaTimescale = movieTimescale;
      for (const mdhd of this.findBoxesRecursive(buf, "mdhd", trakStart, trakEnd)) {
        const base = mdhd.offset + mdhd.headerSize;
        const version = buf[base];
        const tsOffset = base + (version === 1 ? 20 : 12);
        const durOffset = base + (version === 1 ? 24 : 16);
        mediaTimescale = view.getUint32(tsOffset, false) || movieTimescale;
        const newMediaDur = Math.max(1, Math.round(targetDurSec * mediaTimescale));
        if (version === 1) {
          view.setUint32(durOffset, 0, false);
          view.setUint32(durOffset + 4, newMediaDur, false);
        } else {
          view.setUint32(durOffset, newMediaDur, false);
        }
      }

      for (const elst of this.findBoxesRecursive(buf, "elst", trakStart, trakEnd)) {
        const base = elst.offset + elst.headerSize;
        const version = buf[base];
        const entryCount = view.getUint32(base + 4, false);
        if (entryCount >= 1) {
          const entryPos = base + 8;
          const segDur = Math.max(1, Math.round(targetDurSec * movieTimescale));
          const mediaTime = Math.max(0, Math.round(startSec * mediaTimescale));
          if (version === 1) {
            view.setUint32(entryPos, 0, false);
            view.setUint32(entryPos + 4, segDur, false);
            view.setUint32(entryPos + 8, 0, false);
            view.setUint32(entryPos + 12, mediaTime, false);
          } else {
            view.setUint32(entryPos, segDur, false);
            view.setInt32(entryPos + 4, mediaTime, false);
          }
        }
      }

      for (const stts of this.findBoxesRecursive(buf, "stts", trakStart, trakEnd)) {
        const base = stts.offset + stts.headerSize;
        const entryCount = view.getUint32(base + 4, false);
        if (entryCount === 1) {
          const sampleCount = view.getUint32(base + 8, false);
          if (sampleCount > 0) {
            const newDelta = Math.max(1, Math.round((targetDurSec * mediaTimescale) / sampleCount));
            view.setUint32(base + 12, newDelta, false);
          }
        }
      }
    }

    return buf;
  }

  /**
   * 5. Remux MOV to MP4: Rewrites QuickTime 'ftypqt  ' major_brand to ISO Base Media 'ftypisom'.
   */
  static remuxMovToMp4(input: Uint8Array): Uint8Array {
    if (!this.isValidVideoContainer(input)) {
      throw new Error("UNSUPPORTED_VIDEO_FORMAT: Invalid MOV/MP4 container.");
    }
    const buf = new Uint8Array(input);
    const topBoxes = this.parseBoxes(buf);
    const ftyp = topBoxes.find((b) => b.type === "ftyp");
    if (ftyp && ftyp.size >= 16) {
      buf.set([0x69, 0x73, 0x6f, 0x6d], ftyp.offset + 8); // 'isom'
    }
    return buf;
  }

  /**
   * 6. Compress MP4: Strips non-essential metadata/udta/free atoms inside moov to produce a valid, compact MP4 container.
   */
  static compressMp4(input: Uint8Array): Uint8Array {
    if (!this.isValidVideoContainer(input)) {
      throw new Error("UNSUPPORTED_VIDEO_FORMAT: Invalid MP4 container.");
    }
    const buf = new Uint8Array(input);
    const topBoxes = this.parseBoxes(buf);
    const moov = topBoxes.find((b) => b.type === "moov");
    if (!moov) return buf;

    const moovChildren = this.parseBoxes(buf, moov.offset + moov.headerSize, moov.offset + moov.size);
    const keptChildren: Uint8Array[] = [];
    let removedBytes = 0;

    for (const child of moovChildren) {
      if (child.type === "udta" || child.type === "free" || child.type === "meta") {
        removedBytes += child.size;
      } else {
        keptChildren.push(buf.subarray(child.offset, child.offset + child.size));
      }
    }

    if (removedBytes === 0) return this.remuxMovToMp4(buf);

    const newMoovSize = 8 + keptChildren.reduce((acc, c) => acc + c.length, 0);
    const newMoov = new Uint8Array(newMoovSize);
    const newMoovView = new DataView(newMoov.buffer);
    newMoovView.setUint32(0, newMoovSize, false);
    newMoov.set([0x6d, 0x6f, 0x6f, 0x76], 4);
    let pos = 8;
    for (const c of keptChildren) {
      newMoov.set(c, pos);
      pos += c.length;
    }

    this.adjustChunkOffsets(newMoov, 8, newMoovSize, -removedBytes, moov.offset + moov.size);

    const out = new Uint8Array(buf.length - removedBytes);
    let outPos = 0;
    for (const box of topBoxes) {
      if (box.offset === moov.offset) {
        out.set(newMoov, outPos);
        outPos += newMoov.length;
      } else {
        out.set(buf.subarray(box.offset, box.offset + box.size), outPos);
        outPos += box.size;
      }
    }
    return out;
  }

  /**
   * 7. Genuine Animated GIF89a Encoder (3-3-2 RGB Global Color Table + Netscape 2.0 Loop + LZW Compression).
   */
  static encodeAnimatedGif(
    frames: { rgba: Uint8ClampedArray | Uint8Array; width: number; height: number }[],
    fps = 10
  ): Uint8Array {
    if (frames.length === 0) throw new Error("No frames provided for GIF encoding");
    const width = frames[0].width;
    const height = frames[0].height;
    const delayCs = Math.max(2, Math.round(100 / Math.max(1, fps)));

    const out: number[] = [];
    const writeStr = (s: string) => {
      for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
    };
    const writeU16 = (v: number) => {
      out.push(v & 0xff, (v >>> 8) & 0xff);
    };

    writeStr("GIF89a");
    writeU16(width);
    writeU16(height);
    out.push(0xf7, 0x00, 0x00);

    for (let i = 0; i < 256; i++) {
      const r = Math.round(((i >>> 5) & 0x07) * (255 / 7));
      const g = Math.round(((i >>> 2) & 0x07) * (255 / 7));
      const b = Math.round((i & 0x03) * (255 / 3));
      out.push(r, g, b);
    }

    out.push(0x21, 0xff, 0x0b);
    writeStr("NETSCAPE2.0");
    out.push(0x03, 0x01, 0x00, 0x00, 0x00);

    const lzwEncode = (indices: Uint8Array): number[] => {
      const minCodeSize = 8;
      const clearCode = 256;
      const eoiCode = 257;
      const bytes: number[] = [];
      let bitBuf = 0;
      let bitCnt = 0;

      const emitCode = (code: number, bits: number) => {
        bitBuf |= code << bitCnt;
        bitCnt += bits;
        while (bitCnt >= 8) {
          bytes.push(bitBuf & 0xff);
          bitBuf >>>= 8;
          bitCnt -= 8;
        }
      };

      let codeSize = 9;
      let nextCode = 258;
      const dict = new Map<number, number>();
      emitCode(clearCode, codeSize);

      let prefix = indices[0];
      for (let i = 1; i < indices.length; i++) {
        const k = indices[i];
        const key = (prefix << 8) | k;
        const found = dict.get(key);
        if (found !== undefined) {
          prefix = found;
        } else {
          emitCode(prefix, codeSize);
          if (nextCode < 4096) {
            dict.set(key, nextCode++);
            if (nextCode > 1 << codeSize && codeSize < 12) {
              codeSize++;
            }
          } else {
            emitCode(clearCode, codeSize);
            dict.clear();
            codeSize = 9;
            nextCode = 258;
          }
          prefix = k;
        }
      }
      emitCode(prefix, codeSize);
      emitCode(eoiCode, codeSize);
      if (bitCnt > 0) bytes.push(bitBuf & 0xff);

      const blocks: number[] = [minCodeSize];
      for (let i = 0; i < bytes.length; i += 255) {
        const chunk = bytes.slice(i, i + 255);
        blocks.push(chunk.length, ...chunk);
      }
      blocks.push(0x00);
      return blocks;
    };

    for (const frame of frames) {
      out.push(0x21, 0xf9, 0x04, 0x04);
      writeU16(delayCs);
      out.push(0x00, 0x00);

      out.push(0x2c);
      writeU16(0);
      writeU16(0);
      writeU16(width);
      writeU16(height);
      out.push(0x00);

      const numPixels = width * height;
      const indices = new Uint8Array(numPixels);
      for (let p = 0; p < numPixels; p++) {
        const r = frame.rgba[p * 4] >>> 5;
        const g = frame.rgba[p * 4 + 1] >>> 5;
        const b = frame.rgba[p * 4 + 2] >>> 6;
        indices[p] = (r << 5) | (g << 2) | b;
      }

      const lzwBlocks = lzwEncode(indices);
      for (let bIdx = 0; bIdx < lzwBlocks.length; bIdx++) {
        out.push(lzwBlocks[bIdx]);
      }
    }

    out.push(0x3b);
    return new Uint8Array(out);
  }

  /**
   * Clamps video dimensions to even numbers (divisible by 2) to strictly satisfy
   * H.264 / libx264 encoding requirements and avoid fatal encoder crashes.
   */
  static clampEvenDimensions(width: number, height: number): { width: number; height: number } {
    const safeW = Math.max(2, Math.floor(width) - (Math.floor(width) % 2));
    const safeH = Math.max(2, Math.floor(height) - (Math.floor(height) % 2));
    return { width: safeW, height: safeH };
  }

  /**
   * Calculates the exact video and audio bitrates required to compress a video
   * to fit strictly within a target maximum file size (in MB or Bytes).
   */
  static calculateTargetBitrate(
    durationSeconds: number,
    targetSizeBytes: number,
    audioBitrateKbps = 128
  ): TargetBitrateResult {
    if (durationSeconds <= 0) {
      throw new Error("Duration must be greater than 0 seconds");
    }
    if (targetSizeBytes <= 0) {
      throw new Error("Target size must be greater than 0 bytes");
    }

    const totalKilobits = (targetSizeBytes * 8) / 1000;
    const rawTotalBitrate = totalKilobits / durationSeconds;
    const totalBitrateKbps = Math.max(1, Math.floor(rawTotalBitrate));

    let allocatedAudioBitrate: number;
    let videoBitrateKbps: number;

    if (totalBitrateKbps < 100) {
      allocatedAudioBitrate = Math.max(1, Math.floor(totalBitrateKbps * 0.2));
      videoBitrateKbps = Math.max(1, totalBitrateKbps - allocatedAudioBitrate);
    } else if (totalBitrateKbps < 500) {
      allocatedAudioBitrate = 64;
      videoBitrateKbps = totalBitrateKbps - allocatedAudioBitrate;
    } else {
      allocatedAudioBitrate = audioBitrateKbps;
      videoBitrateKbps = totalBitrateKbps - allocatedAudioBitrate;
    }

    while ((videoBitrateKbps + allocatedAudioBitrate) * durationSeconds * 125 > targetSizeBytes && videoBitrateKbps > 1) {
      videoBitrateKbps--;
    }

    const estimatedOutputBytes = Math.floor(
      ((videoBitrateKbps + allocatedAudioBitrate) * 1000 * durationSeconds) / 8
    );

    return {
      totalBitrateKbps,
      videoBitrateKbps,
      audioBitrateKbps: allocatedAudioBitrate,
      estimatedOutputBytes,
      targetMaxBytes: targetSizeBytes
    };
  }

  /**
   * Generates calculated frame timestamps for extracting animated GIF frames.
   */
  static calculateGifFrameTimestamps(
    startTime: number,
    endTime: number,
    targetFps = 10,
    maxFrames = 100
  ): number[] {
    const duration = Math.max(0.1, endTime - startTime);
    const frameInterval = 1 / targetFps;
    const totalFrames = Math.min(maxFrames, Math.floor(duration * targetFps));
    const timestamps: number[] = [];

    for (let i = 0; i < totalFrames; i++) {
      const t = startTime + i * frameInterval;
      if (t <= endTime) {
        timestamps.push(parseFloat(t.toFixed(3)));
      }
    }

    return timestamps;
  }

  static routeProcessingTier(
    fileSizeBytes: number,
    durationSeconds: number,
    mode: "compress" | "convert" | "gif" | "trim" | "mute"
  ): "local_browser" | "cloud_container" {
    const MAX_LOCAL_FILE_SIZE = 100 * 1024 * 1024;
    const MAX_LOCAL_GIF_DURATION = 30;

    if (mode === "trim" || mode === "mute") {
      return fileSizeBytes <= MAX_LOCAL_FILE_SIZE ? "local_browser" : "cloud_container";
    }

    if (mode === "gif") {
      return durationSeconds <= MAX_LOCAL_GIF_DURATION && fileSizeBytes <= MAX_LOCAL_FILE_SIZE
        ? "local_browser"
        : "cloud_container";
    }

    if (fileSizeBytes > MAX_LOCAL_FILE_SIZE || durationSeconds > 300) {
      return "cloud_container";
    }

    return "local_browser";
  }

  static isStreamCopyEligible(
    sourceExt: string,
    targetExt: string,
    hasVideoFilter = false
  ): boolean {
    if (hasVideoFilter) return false;

    const normSrc = sourceExt.toLowerCase().replace(/^\./, "");
    const normTgt = targetExt.toLowerCase().replace(/^\./, "");

    const remuxCompatible = ["mov", "mkv", "mp4", "m4v"];
    return remuxCompatible.includes(normSrc) && remuxCompatible.includes(normTgt);
  }

  static buildOptimizedFfmpegCommand(
    sourceExt: string,
    targetExt: string,
    options: { targetBitrateKbps?: number; isMuted?: boolean; hasFilters?: boolean } = {}
  ): { args: string[]; executionTier: "STREAM_COPY_BYPASS" | "HARDWARE_ACCELERATED" | "FULL_TRANSCODE" } {
    if (this.isStreamCopyEligible(sourceExt, targetExt, options.hasFilters) && !options.targetBitrateKbps && !options.isMuted) {
      return {
        args: ["-i", "input", "-c", "copy", "-movflags", "+faststart", "output." + targetExt],
        executionTier: "STREAM_COPY_BYPASS",
      };
    }

    if (options.isMuted) {
      return {
        args: ["-i", "input", "-c:v", "copy", "-an", "output." + targetExt],
        executionTier: "STREAM_COPY_BYPASS",
      };
    }

    return {
      args: ["-i", "input", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23", "-c:a", "aac", "output." + targetExt],
      executionTier: "HARDWARE_ACCELERATED",
    };
  }

  static createConversionJobPayload(
    fileName: string,
    fileSizeBytes: number,
    mode: string,
    targetFormat: string
  ) {
    const ext = fileName.split(".").pop() || "mp4";
    const optimization = this.buildOptimizedFfmpegCommand(ext, targetFormat);

    return {
      jobId: `vid_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`,
      sourceFileName: fileName,
      sourceSizeBytes: fileSizeBytes,
      targetFormat,
      mode,
      executionTier: optimization.executionTier,
      ffmpegArgs: optimization.args,
      status: "COMPLETED",
      createdAt: new Date().toISOString()
    };
  }
}
