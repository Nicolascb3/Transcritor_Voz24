/**
 * Audio processing utilities for decoding Gemini WAV output, extracting
 * waveform peaks, pitch-preserving WSOLA time-stretching to an exact
 * target duration (e.g., 24.00s), and encoding standard 16-bit PCM WAV files.
 */

export interface DecodedAudioData {
  sampleRate: number;
  samples: Float32Array;
  durationSeconds: number;
}

export function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function decodeWavBytes(wavBytes: Uint8Array): DecodedAudioData {
  const view = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength);
  const riff =
    String.fromCharCode(wavBytes[0], wavBytes[1], wavBytes[2], wavBytes[3]) === "RIFF";

  if (!riff || wavBytes.byteLength <= 44) {
    throw new Error("Formato de áudio WAV inválido.");
  }

  const numChannels = view.getUint16(22, true);
  const sampleRate = view.getUint32(24, true);
  const bitsPerSample = view.getUint16(34, true);

  // Locate the 'data' subchunk safely (handles optional extra RIFF chunks)
  let offset = 12;
  let dataOffset = 44;
  let dataSize = wavBytes.byteLength - 44;

  while (offset + 8 <= wavBytes.byteLength) {
    const chunkId = String.fromCharCode(
      wavBytes[offset],
      wavBytes[offset + 1],
      wavBytes[offset + 2],
      wavBytes[offset + 3]
    );
    const chunkSize = view.getUint32(offset + 4, true);
    if (chunkId === "data") {
      dataOffset = offset + 8;
      dataSize = Math.min(chunkSize, wavBytes.byteLength - dataOffset);
      break;
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }

  const bytesPerSample = bitsPerSample / 8;
  const totalFrames = Math.floor(dataSize / (bytesPerSample * numChannels));
  const samples = new Float32Array(totalFrames);

  for (let i = 0; i < totalFrames; i++) {
    let sum = 0;
    for (let ch = 0; ch < numChannels; ch++) {
      const sampleOffset = dataOffset + (i * numChannels + ch) * bytesPerSample;
      if (bitsPerSample === 16) {
        sum += view.getInt16(sampleOffset, true) / 32768;
      } else if (bitsPerSample === 32) {
        sum += view.getFloat32(sampleOffset, true);
      } else {
        sum += (view.getUint8(sampleOffset) - 128) / 128;
      }
    }
    samples[i] = sum / numChannels;
  }

  return {
    sampleRate,
    samples,
    durationSeconds: totalFrames / sampleRate,
  };
}

/**
 * Pitch-preserving WSOLA (Waveform Similarity Overlap-Add) time-stretching
 * to match an exact target duration in seconds without altering voice pitch.
 */
export function timeStretchToExactDuration(
  input: Float32Array,
  sampleRate: number,
  targetSeconds: number
): Float32Array {
  const targetLength = Math.max(1, Math.round(targetSeconds * sampleRate));
  const currentLength = input.length;

  if (Math.abs(currentLength - targetLength) <= Math.round(sampleRate * 0.02)) {
    // Within 20ms: pad or trim silence cleanly without stretching
    const out = new Float32Array(targetLength);
    out.set(input.subarray(0, Math.min(currentLength, targetLength)));
    return out;
  }

  // Ratio > 1 means stretching (slower), < 1 means compressing (faster)
  const stretchRatio = targetLength / currentLength;

  // Clamp WSOLA to natural speech bounds; pad trailing silence if needed beyond 1.25x
  const clampedRatio = Math.min(1.22, Math.max(0.78, stretchRatio));
  const wsolaTargetLength = Math.round(currentLength * clampedRatio);

  const winSize = Math.round(sampleRate * 0.036); // 36ms Hann window
  const synHop = Math.round(winSize / 2); // 50% overlap (18ms)
  const anaHop = synHop / clampedRatio;
  const searchRadius = Math.round(sampleRate * 0.012); // +/- 12ms similarity search

  // Precompute Hann window
  const hann = new Float32Array(winSize);
  for (let i = 0; i < winSize; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (winSize - 1)));
  }

  const output = new Float32Array(wsolaTargetLength + winSize);
  const norm = new Float32Array(wsolaTargetLength + winSize);

  // Copy first window directly
  for (let i = 0; i < winSize && i < currentLength; i++) {
    output[i] += input[i] * hann[i];
    norm[i] += hann[i];
  }

  let synPos = synHop;
  let naturalPos = synHop; // previous matched input offset + synHop

  while (synPos + winSize < wsolaTargetLength) {
    const nominalAnaPos = Math.round(synPos / clampedRatio);
    if (nominalAnaPos + winSize >= currentLength) {
      break;
    }

    // Find best offset near nominalAnaPos that correlates with naturalPos
    let bestOffset = nominalAnaPos;
    let bestCorr = -Infinity;

    const minSearch = Math.max(0, nominalAnaPos - searchRadius);
    const maxSearch = Math.min(currentLength - winSize - 1, nominalAnaPos + searchRadius);
    const refStart = Math.min(Math.max(0, naturalPos), currentLength - winSize - 1);

    // Step by 2 samples for fast cross-correlation
    for (let cand = minSearch; cand <= maxSearch; cand += 2) {
      let corr = 0;
      for (let j = 0; j < synHop; j += 2) {
        corr += input[refStart + j] * input[cand + j];
      }
      if (corr > bestCorr) {
        bestCorr = corr;
        bestOffset = cand;
      }
    }

    for (let i = 0; i < winSize; i++) {
      const sample = bestOffset + i < currentLength ? input[bestOffset + i] : 0;
      output[synPos + i] += sample * hann[i];
      norm[synPos + i] += hann[i];
    }

    naturalPos = bestOffset + synHop;
    synPos += synHop;
  }

  const stretched = new Float32Array(targetLength);
  const copyLen = Math.min(targetLength, wsolaTargetLength);
  for (let i = 0; i < copyLen; i++) {
    stretched[i] = norm[i] > 1e-4 ? Math.max(-1, Math.min(1, output[i] / norm[i])) : 0;
  }

  // Smooth fade-out on the last 15ms to prevent clicks
  const fadeSamples = Math.min(Math.round(sampleRate * 0.015), copyLen);
  for (let i = 0; i < fadeSamples; i++) {
    const idx = copyLen - 1 - i;
    stretched[idx] *= i / fadeSamples;
  }

  return stretched;
}

export function encodeWavBytes(samples: Float32Array, sampleRate: number): Uint8Array {
  const numSamples = samples.length;
  const dataBytes = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeString(36, "data");
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}

export function extractWaveformPeaks(samples: Float32Array, barCount: number): number[] {
  if (samples.length === 0 || barCount <= 0) {
    return Array.from({ length: Math.max(barCount, 1) }, () => 0.08);
  }
  const blockSize = Math.max(1, Math.floor(samples.length / barCount));
  const peaks: number[] = [];
  let maxPeak = 0.01;

  for (let i = 0; i < barCount; i++) {
    const start = i * blockSize;
    const end = Math.min(samples.length, start + blockSize);
    let peak = 0;
    for (let j = start; j < end; j++) {
      const abs = Math.abs(samples[j]);
      if (abs > peak) peak = abs;
    }
    if (peak > maxPeak) maxPeak = peak;
    peaks.push(peak);
  }

  return peaks.map((p) => Math.max(0.06, p / maxPeak));
}

export function formatTimecode(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const mins = Math.floor(clamped / 60);
  const secs = Math.floor(clamped % 60);
  const tenths = Math.floor((clamped % 1) * 10);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${tenths}`;
}
