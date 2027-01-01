import { execFile } from 'node:child_process';
import path from 'node:path';
import { SPEECH_SAMPLE_RATE } from './types';

/**
 * Decodes PCM16 signed little-endian bytes into normalized Float32Array [-1, 1].
 */
export function pcm16BytesToFloat32(bytes: Uint8Array): Float32Array {
  const usableBytes = bytes.byteLength - (bytes.byteLength % 2);
  const sampleCount = usableBytes / 2;
  const out = new Float32Array(sampleCount);
  const view = new DataView(bytes.buffer, bytes.byteOffset, usableBytes);
  for (let i = 0; i < sampleCount; i += 1) {
    out[i] = view.getInt16(i * 2, true) / 32768;
  }
  return out;
}

/**
 * Linearly resamples mono Float32 audio to 16 kHz if sample rates differ.
 */
export function resampleMonoFloat32(
  samples: Float32Array,
  fromRate: number,
  toRate: number = SPEECH_SAMPLE_RATE,
): Float32Array {
  if (fromRate === toRate || samples.length === 0) return samples;
  const ratio = fromRate / toRate;
  const outLength = Math.max(1, Math.round(samples.length / ratio));
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i += 1) {
    const srcIdx = i * ratio;
    const i0 = Math.floor(srcIdx);
    const i1 = Math.min(samples.length - 1, i0 + 1);
    const frac = srcIdx - i0;
    out[i] = samples[i0]! * (1 - frac) + samples[i1]! * frac;
  }
  return out;
}

/**
 * Parses a standard RIFF/WAVE PCM16/PCM32/IEEE-float buffer into 16 kHz mono Float32Array.
 * Returns null if the WAV uses a compressed codec that requires ffmpeg.
 */
export function parseUncompressedWavToFloat32(bytes: Uint8Array): Float32Array | null {
  if (bytes.byteLength < 44) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // 'RIFF' & 'WAVE'
  if (view.getUint32(0, false) !== 0x52494646 || view.getUint32(8, false) !== 0x57415645) {
    return null;
  }

  let audioFormat = 0;
  let numChannels = 1;
  let sampleRate = SPEECH_SAMPLE_RATE;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataSize = 0;

  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const chunkId = view.getUint32(offset, false);
    const chunkSize = view.getUint32(offset + 4, true);
    const bodyStart = offset + 8;
    if (bodyStart + chunkSize > bytes.byteLength) {
      // Truncated chunk — clamp for data chunk, otherwise bail
      if (chunkId === 0x64617461) {
        dataOffset = bodyStart;
        dataSize = bytes.byteLength - bodyStart;
        break;
      }
      return null;
    }
    if (chunkId === 0x666d7420 && chunkSize >= 16) {
      // 'fmt '
      audioFormat = view.getUint16(bodyStart, true);
      numChannels = view.getUint16(bodyStart + 2, true);
      sampleRate = view.getUint32(bodyStart + 4, true);
      bitsPerSample = view.getUint16(bodyStart + 14, true);
    } else if (chunkId === 0x64617461) {
      // 'data'
      dataOffset = bodyStart;
      dataSize = chunkSize;
      break;
    }
    offset = bodyStart + chunkSize + (chunkSize % 2);
  }

  if (
    dataOffset < 0 ||
    dataSize <= 0 ||
    numChannels < 1 ||
    numChannels > 16 ||
    sampleRate < 8000 ||
    sampleRate > 192000
  ) {
    return null;
  }

  // Only handle PCM (1) 16-bit or IEEE float (3) 32-bit in pure JS; others go to ffmpeg.
  if (audioFormat === 1 && bitsPerSample === 16) {
    const frameBytes = numChannels * 2;
    const frameCount = Math.floor(dataSize / frameBytes);
    const mono = new Float32Array(frameCount);
    for (let f = 0; f < frameCount; f += 1) {
      let sum = 0;
      const base = dataOffset + f * frameBytes;
      for (let ch = 0; ch < numChannels; ch += 1) {
        sum += view.getInt16(base + ch * 2, true) / 32768;
      }
      mono[f] = sum / numChannels;
    }
    return resampleMonoFloat32(mono, sampleRate, SPEECH_SAMPLE_RATE);
  }

  if (audioFormat === 3 && bitsPerSample === 32) {
    const frameBytes = numChannels * 4;
    const frameCount = Math.floor(dataSize / frameBytes);
    const mono = new Float32Array(frameCount);
    for (let f = 0; f < frameCount; f += 1) {
      let sum = 0;
      const base = dataOffset + f * frameBytes;
      for (let ch = 0; ch < numChannels; ch += 1) {
        sum += view.getFloat32(base + ch * 4, true);
      }
      mono[f] = Math.max(-1, Math.min(1, sum / numChannels));
    }
    return resampleMonoFloat32(mono, sampleRate, SPEECH_SAMPLE_RATE);
  }

  return null;
}

/**
 * Decodes any audio file on disk (mp3, wav, m4a, ogg, webm, flac, mp4) into 16 kHz mono
 * PCM16 bytes using ffmpeg with a strict argument array (`shell: false`).
 */
export function decodeAudioFileToPcm16WithFfmpeg(
  filePath: string,
  options?: { readonly maxOutputBytes?: number; readonly signal?: AbortSignal },
): Promise<Uint8Array<ArrayBuffer>> {
  const maxBuffer = options?.maxOutputBytes ?? 64 * 1024 * 1024; // ~33 minutes @ 16kHz PCM16
  const resolvedPath = path.resolve(filePath);
  return new Promise((resolve, reject) => {
    const child = execFile(
      'ffmpeg',
      [
        '-v',
        'error',
        '-nostdin',
        '-protocol_whitelist',
        'file,pipe',
        '-i',
        resolvedPath,
        '-vn',
        '-ac',
        '1',
        '-ar',
        String(SPEECH_SAMPLE_RATE),
        '-f',
        's16le',
        '-acodec',
        'pcm_s16le',
        'pipe:1',
      ],
      {
        encoding: 'buffer',
        maxBuffer,
        shell: false,
        windowsHide: true,
        timeout: 60_000,
        signal: options?.signal,
      },
      (err, stdout, stderr) => {
        if (err) {
          const detail = stderr ? stderr.toString('utf8').trim() : err.message;
          reject(new Error(`Unable to decode audio file: ${detail || 'ffmpeg failed'}`));
          return;
        }
        const buf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout);
        const copy = new ArrayBuffer(buf.byteLength);
        new Uint8Array(copy).set(buf);
        resolve(new Uint8Array(copy));
      },
    );
    child.stdin?.end();
  });
}

/**
 * Converts a SpeechTranscribeRequest audio payload (pcm_s16le, float32, or wav) to 16 kHz mono Float32Array.
 */
export function toFloat32Pcm16k(
  audio: Uint8Array,
  encoding: 'pcm_s16le' | 'wav' | 'float32' = 'pcm_s16le',
  sampleRate: number = SPEECH_SAMPLE_RATE,
): Float32Array {
  if (!Number.isFinite(sampleRate) || sampleRate < 8_000 || sampleRate > 192_000) {
    throw new Error(`Unsupported audio sampleRate (${sampleRate}); expected 8000..192000 Hz.`);
  }
  if (encoding === 'wav') {
    const parsed = parseUncompressedWavToFloat32(audio);
    if (!parsed) {
      throw new Error('Unsupported or malformed WAV audio payload.');
    }
    return parsed;
  }
  if (encoding === 'float32') {
    if (audio.byteLength === 0 || audio.byteLength % 4 !== 0) {
      throw new Error('Invalid float32 PCM payload.');
    }
    const copy = new ArrayBuffer(audio.byteLength);
    new Uint8Array(copy).set(audio);
    return resampleMonoFloat32(new Float32Array(copy), sampleRate, SPEECH_SAMPLE_RATE);
  }
  if (audio.byteLength === 0 || audio.byteLength % 2 !== 0) {
    throw new Error('Invalid PCM16 payload.');
  }
  return resampleMonoFloat32(pcm16BytesToFloat32(audio), sampleRate, SPEECH_SAMPLE_RATE);
}
