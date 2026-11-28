/**
 * AudioEngine.ts
 * 
 * Pure TypeScript & Web Audio API engine for decoding, encoding (16-bit PCM RIFF/WAVE),
 * trimming, concatenating, downmixing, and extracting visual waveforms entirely in-browser.
 */

export interface AudioMetadata {
  durationSeconds: number;
  sampleRate: number;
  numberOfChannels: number;
  formatName: string;
  bitDepth: number;
}

export interface WaveformPeaks {
  peaks: number[]; // Normalized [0.0, 1.0]
  durationSeconds: number;
}

export class AudioEngine {
  private static createMemoryAudioBuffer(
    channels: number,
    length: number,
    sampleRate: number,
    audioContext?: AudioContext | OfflineAudioContext
  ): AudioBuffer {
    if (audioContext) {
      return audioContext.createBuffer(channels, length, sampleRate);
    }
    if (typeof window !== "undefined") {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        const buf = ctx.createBuffer(channels, length, sampleRate);
        ctx.close().catch(() => {});
        return buf;
      }
    }
    const chArrays = Array.from({ length: channels }, () => new Float32Array(length));
    return {
      numberOfChannels: channels,
      length,
      sampleRate,
      duration: length / sampleRate,
      getChannelData: (c: number) => chArrays[c],
      copyFromChannel: (dest: Float32Array, ch: number, start = 0) => {
        dest.set(chArrays[ch].subarray(start, start + dest.length));
      },
      copyToChannel: (src: Float32Array, ch: number, start = 0) => {
        chArrays[ch].set(src, start);
      },
    } as unknown as AudioBuffer;
  }

  /**
   * Decodes an ArrayBuffer (from File or Blob) into an AudioBuffer using OfflineAudioContext or AudioContext,
   * with a pure-TypeScript RIFF WAVE fallback for headless/Node verification environments.
   */
  static async decodeAudioData(
    arrayBuffer: ArrayBuffer,
    audioContext?: AudioContext | OfflineAudioContext
  ): Promise<AudioBuffer> {
    if (!arrayBuffer || arrayBuffer.byteLength < 12) {
      throw new Error("UNSUPPORTED_AUDIO_FORMAT: Audio file is empty or corrupted.");
    }

    if (typeof window !== "undefined") {
      const ctx =
        audioContext ||
        new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
      const bufferCopy = arrayBuffer.slice(0);
      return await ctx.decodeAudioData(bufferCopy);
    }

    // Pure-TypeScript RIFF WAV decoder for headless / Node.js verification
    return this.decodeWavPcm(arrayBuffer);
  }

  /**
   * Pure-TypeScript RIFF WAV PCM decoder (supports 8-bit, 16-bit, 24-bit, 32-bit PCM).
   */
  static decodeWavPcm(arrayBuffer: ArrayBuffer): AudioBuffer {
    const bytes = new Uint8Array(arrayBuffer);
    if (bytes.length < 44) {
      throw new Error("UNSUPPORTED_AUDIO_FORMAT: Buffer too small for WAV header.");
    }
    const view = new DataView(arrayBuffer);
    const riff = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
    const wave = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    if (riff !== "RIFF" || wave !== "WAVE") {
      throw new Error("UNSUPPORTED_AUDIO_FORMAT: Missing RIFF/WAVE signature.");
    }

    let numChannels = 1;
    let sampleRate = 44100;
    let bitsPerSample = 16;
    let dataOffset = -1;
    let dataLength = 0;

    let pos = 12;
    while (pos + 8 <= bytes.length) {
      const chunkId = String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
      const chunkSize = view.getUint32(pos + 4, true);
      if (chunkId === "fmt " && pos + 8 + 16 <= bytes.length) {
        numChannels = view.getUint16(pos + 10, true) || 1;
        sampleRate = view.getUint32(pos + 12, true) || 44100;
        bitsPerSample = view.getUint16(pos + 22, true) || 16;
      } else if (chunkId === "data") {
        dataOffset = pos + 8;
        dataLength = Math.min(chunkSize, bytes.length - dataOffset);
        break;
      }
      pos += 8 + chunkSize + (chunkSize & 1);
    }

    if (dataOffset < 0 || dataLength <= 0) {
      throw new Error("UNSUPPORTED_AUDIO_FORMAT: WAV missing data chunk.");
    }

    const bytesPerSample = Math.max(1, bitsPerSample >>> 3);
    const blockAlign = numChannels * bytesPerSample;
    const totalSamples = Math.floor(dataLength / blockAlign);
    const buf = this.createMemoryAudioBuffer(numChannels, totalSamples, sampleRate);

    for (let i = 0; i < totalSamples; i++) {
      for (let c = 0; c < numChannels; c++) {
        const samplePos = dataOffset + i * blockAlign + c * bytesPerSample;
        let floatVal = 0;
        if (bitsPerSample === 8) {
          floatVal = (bytes[samplePos] - 128) / 128;
        } else if (bitsPerSample === 16) {
          floatVal = view.getInt16(samplePos, true) / 32768;
        } else if (bitsPerSample === 24) {
          const b0 = bytes[samplePos];
          const b1 = bytes[samplePos + 1];
          const b2 = bytes[samplePos + 2];
          const i24 = ((b2 << 24) | (b1 << 16) | (b0 << 8)) >> 8;
          floatVal = i24 / 8388608;
        } else if (bitsPerSample === 32) {
          floatVal = view.getInt32(samplePos, true) / 2147483648;
        }
        buf.getChannelData(c)[i] = floatVal;
      }
    }

    return buf;
  }

  /**
   * Extracts downsampled peak amplitudes for rendering 60fps canvas waveforms.
   * Returns an array of normalized values between 0.0 and 1.0.
   */
  static extractWaveformPeaks(
    audioBuffer: AudioBuffer,
    targetPeaksCount = 200
  ): WaveformPeaks {
    const channels = audioBuffer.numberOfChannels;
    const totalSamples = audioBuffer.length;
    const blockSize = Math.max(1, Math.floor(totalSamples / targetPeaksCount));
    const peaks: number[] = [];

    const channelDataList: Float32Array[] = [];
    for (let c = 0; c < channels; c++) {
      channelDataList.push(audioBuffer.getChannelData(c));
    }

    for (let i = 0; i < targetPeaksCount; i++) {
      const start = i * blockSize;
      const end = Math.min(start + blockSize, totalSamples);
      let maxPeak = 0;

      for (let c = 0; c < channels; c++) {
        const channel = channelDataList[c];
        for (let j = start; j < end; j++) {
          const val = Math.abs(channel[j]);
          if (val > maxPeak) {
            maxPeak = val;
          }
        }
      }

      peaks.push(Math.min(1.0, Math.max(0.0, maxPeak)));
    }

    return {
      peaks,
      durationSeconds: audioBuffer.duration
    };
  }

  /**
   * Downmixes a multi-channel AudioBuffer to a single-channel (Mono) AudioBuffer.
   */
  static downmixToMono(
    audioBuffer: AudioBuffer,
    audioContext?: AudioContext | OfflineAudioContext
  ): AudioBuffer {
    if (audioBuffer.numberOfChannels <= 1) return audioBuffer;
    const length = audioBuffer.length;
    const numChannels = audioBuffer.numberOfChannels;
    const monoBuf = this.createMemoryAudioBuffer(1, length, audioBuffer.sampleRate, audioContext);
    const dst = monoBuf.getChannelData(0);

    for (let c = 0; c < numChannels; c++) {
      const src = audioBuffer.getChannelData(c);
      for (let i = 0; i < length; i++) {
        dst[i] += src[i] / numChannels;
      }
    }
    return monoBuf;
  }

  /**
   * Slices an AudioBuffer from startTime to endTime (in seconds).
   */
  static sliceAudioBuffer(
    audioBuffer: AudioBuffer,
    startTime: number,
    endTime: number,
    audioContext?: AudioContext | OfflineAudioContext
  ): AudioBuffer {
    const sampleRate = audioBuffer.sampleRate;
    const totalLength = audioBuffer.length;
    const channels = audioBuffer.numberOfChannels;

    const startSample = Math.max(0, Math.floor(startTime * sampleRate));
    const endSample = Math.min(totalLength, Math.floor(endTime * sampleRate));
    const newLength = Math.max(1, endSample - startSample);

    const newBuffer = this.createMemoryAudioBuffer(channels, newLength, sampleRate, audioContext);

    for (let c = 0; c < channels; c++) {
      const srcChannel = audioBuffer.getChannelData(c);
      const destChannel = newBuffer.getChannelData(c);
      const sliced = srcChannel.subarray(startSample, endSample);
      destChannel.set(sliced);
    }

    return newBuffer;
  }

  /**
   * Concatenates multiple AudioBuffers sequentially into a single continuous AudioBuffer.
   */
  static concatenateAudioBuffers(
    buffers: AudioBuffer[],
    audioContext?: AudioContext | OfflineAudioContext
  ): AudioBuffer {
    if (buffers.length === 0) {
      throw new Error("Cannot concatenate empty list of audio buffers");
    }

    if (buffers.length === 1) {
      return buffers[0];
    }

    const targetSampleRate = buffers[0].sampleRate;
    const targetChannels = Math.max(...buffers.map((b) => b.numberOfChannels));
    const totalLength = buffers.reduce((acc, b) => acc + b.length, 0);

    const resultBuffer = this.createMemoryAudioBuffer(targetChannels, totalLength, targetSampleRate, audioContext);

    for (let c = 0; c < targetChannels; c++) {
      const destChannel = resultBuffer.getChannelData(c);
      let offset = 0;

      for (const buf of buffers) {
        const srcChannelIdx = Math.min(c, buf.numberOfChannels - 1);
        const srcChannel = buf.getChannelData(srcChannelIdx);
        destChannel.set(srcChannel, offset);
        offset += buf.length;
      }
    }

    return resultBuffer;
  }

  /**
   * Encodes an AudioBuffer into standard RIFF / WAVE (16-bit PCM uncompressed) binary format.
   */
  static encodeWav(audioBuffer: AudioBuffer): Uint8Array {
    const numChannels = audioBuffer.numberOfChannels;
    const sampleRate = audioBuffer.sampleRate;
    const format = 1; // PCM
    const bitDepth = 16;
    const bytesPerSample = bitDepth / 8;
    const blockAlign = numChannels * bytesPerSample;
    const numSamples = audioBuffer.length;
    const dataByteLength = numSamples * blockAlign;
    const bufferByteLength = 44 + dataByteLength;

    const arrayBuffer = new ArrayBuffer(bufferByteLength);
    const view = new DataView(arrayBuffer);

    // 1. RIFF Chunk Descriptor
    this.writeString(view, 0, "RIFF");
    view.setUint32(4, 36 + dataByteLength, true);
    this.writeString(view, 8, "WAVE");

    // 2. fmt Sub-chunk
    this.writeString(view, 12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, format, true);
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * blockAlign, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, bitDepth, true);

    // 3. data Sub-chunk
    this.writeString(view, 36, "data");
    view.setUint32(40, dataByteLength, true);

    let offset = 44;
    const channelData: Float32Array[] = [];
    for (let c = 0; c < numChannels; c++) {
      channelData.push(audioBuffer.getChannelData(c));
    }

    for (let i = 0; i < numSamples; i++) {
      for (let c = 0; c < numChannels; c++) {
        let sample = channelData[c][i];
        sample = Math.max(-1.0, Math.min(1.0, sample));
        const intSample = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
        view.setInt16(offset, intSample, true);
        offset += 2;
      }
    }

    return new Uint8Array(arrayBuffer);
  }

  /**
   * Boosts audio buffer amplitude by gainFactor (e.g. 1.5 for 150%, 2.0 for 200%)
   * with hyperbolic tangent soft-knee saturation to prevent harsh clipping distortion.
   */
  static boostVolume(
    sourceBuffer: AudioBuffer,
    gainFactor: number,
    audioContext?: AudioContext | OfflineAudioContext
  ): AudioBuffer {
    const numChannels = sourceBuffer.numberOfChannels;
    const length = sourceBuffer.length;
    const sampleRate = sourceBuffer.sampleRate;

    const outputBuffer = this.createMemoryAudioBuffer(numChannels, length, sampleRate, audioContext);

    for (let c = 0; c < numChannels; c++) {
      const inputData = sourceBuffer.getChannelData(c);
      const outputData = outputBuffer.getChannelData(c);

      for (let i = 0; i < length; i++) {
        const boosted = inputData[i] * gainFactor;
        outputData[i] = Math.abs(boosted) > 0.85 ? Math.tanh(boosted) : boosted;
      }
    }

    return outputBuffer;
  }

  private static writeString(view: DataView, offset: number, str: string): void {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  }
}
