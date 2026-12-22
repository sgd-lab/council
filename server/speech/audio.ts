import { SPEECH_SAMPLE_RATE } from './types';

const WAV_TAG_RIFF = 0x52494646;
const WAV_TAG_WAVE = 0x57415645;
const WAV_TAG_FMT = 0x666d7420;
const WAV_TAG_DATA = 0x64617461;

export const CLOUD_SPEECH_LANGUAGES = {
  supportsLanguageDetection: true,
  languages:
    'ar bg ca cs da de el en es fa fi fr hi hr hu id it ja ko mk ms nl pl pt ro ru sk sv th tr uk ur vi zh'.split(
      ' ',
    ),
};

export function effectiveSpeechLanguage(intent?: string): string {
  const clean = intent?.trim().toLowerCase();
  if (!clean || clean === 'auto') return 'auto';
  const base = clean.split(/[-_]/, 1)[0]!;
  if (CLOUD_SPEECH_LANGUAGES.languages.includes(base)) return base;
  return 'auto';
}

/** Rounds Float32 samples to signed 16-bit LE PCM bytes. */
export function encodeSpeechPcm16(pcm: Float32Array): Uint8Array<ArrayBuffer> {
  const samples = new Int16Array(pcm.length);
  for (let i = 0; i < pcm.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, pcm[i]!));
    samples[i] = Math.round(sample < 0 ? sample * 32_768 : sample * 32_767);
  }
  return new Uint8Array(samples.buffer);
}

/** Encodes 16 kHz mono samples as a standard 44-byte RIFF/WAVE PCM16 buffer. */
export function encodeSpeechWav(
  samples: Float32Array | { readonly s16le: Uint8Array },
  sampleRate: number = SPEECH_SAMPLE_RATE,
): Uint8Array<ArrayBuffer> {
  const pcm = samples instanceof Float32Array ? encodeSpeechPcm16(samples) : samples.s16le;
  const buffer = new ArrayBuffer(44 + pcm.byteLength);
  const view = new DataView(buffer);
  view.setUint32(0, WAV_TAG_RIFF, false);
  view.setUint32(4, buffer.byteLength - 8, true);
  view.setUint32(8, WAV_TAG_WAVE, false);
  view.setUint32(12, WAV_TAG_FMT, false);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  view.setUint32(36, WAV_TAG_DATA, false);
  view.setUint32(40, buffer.byteLength - 44, true);
  new Uint8Array(buffer, 44).set(pcm);
  return new Uint8Array(buffer);
}

export function isWavBuffer(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 12) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getUint32(0, false) === WAV_TAG_RIFF && view.getUint32(8, false) === WAV_TAG_WAVE;
}

export function decodeFloat32Pcm(bytes: Uint8Array): Float32Array {
  if (bytes.byteLength === 0 || bytes.byteLength % Float32Array.BYTES_PER_ELEMENT !== 0) {
    throw new Error('Invalid float32 PCM audio payload.');
  }
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return new Float32Array(copy);
}

export function toWavBytes(
  audio: Uint8Array,
  encoding: 'pcm_s16le' | 'wav' | 'float32' = 'pcm_s16le',
  sampleRate: number = SPEECH_SAMPLE_RATE,
): Uint8Array<ArrayBuffer> {
  if (encoding === 'wav' || isWavBuffer(audio)) {
    if (audio.byteLength <= 44) {
      throw new Error('WAV audio payload is empty.');
    }
    const copy = new ArrayBuffer(audio.byteLength);
    const out = new Uint8Array(copy);
    out.set(audio);
    return out;
  }
  if (encoding === 'float32') {
    return encodeSpeechWav(decodeFloat32Pcm(audio), sampleRate);
  }
  if (audio.byteLength === 0 || audio.byteLength % Int16Array.BYTES_PER_ELEMENT !== 0) {
    throw new Error('Invalid PCM16 audio payload.');
  }
  return encodeSpeechWav({ s16le: audio }, sampleRate);
}

/** Faithful Council port of T3's chunking/VAD frame buffer (`createSpeechAudio`). */
export function createSpeechAudio(config: {
  frameSamples: number;
  filterSilence: boolean;
  nativeStreaming: boolean;
  longForm: boolean;
  maxAudioMs: number;
}) {
  const rate = SPEECH_SAMPLE_RATE;
  const frame = config.frameSamples;
  const prefill = Math.ceil((450 * rate) / 1000 / frame);
  const onset = Math.ceil((60 * rate) / 1000 / frame);
  const tail = Math.ceil(((config.nativeStreaming ? 1650 : 450) * rate) / 1000 / frame);
  const eligible = !config.nativeStreaming && !config.longForm;
  const maximum = Math.min(
    40 * rate,
    config.maxAudioMs > 0 ? Math.max(1, Math.floor((config.maxAudioMs * rate) / 2000)) : 40 * rate,
  );
  const minimum = Math.min(5 * rate, Math.floor(maximum / 4));
  const target = Math.min(30 * rate, maximum * 0.75);
  const blocks: { start: number; pcm: Float32Array }[] = [];
  const probs: number[] = [];
  const keep: boolean[] = [];
  let length = 0;
  let start = 0;
  let streamAt = 0;
  let inSpeech = false;
  let onsetCount = 0;
  let hangover = 0;

  const emptyPcm = new Float32Array(0);
  const raw = (from: number, to: number) => {
    const output = new Float32Array(to - from);
    let lo = 0;
    let hi = blocks.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const block = blocks[mid]!;
      if (block.start + block.pcm.length <= from) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < blocks.length; i += 1) {
      const block = blocks[i]!;
      if (block.start >= to) break;
      const left = Math.max(from, block.start);
      const right = Math.min(to, block.start + block.pcm.length);
      if (left < right) {
        output.set(block.pcm.subarray(left - block.start, right - block.start), left - from);
      }
    }
    return output;
  };
  const read = (from: number, to: number) => {
    if (from >= to) return emptyPcm;
    if (!config.filterSilence) return raw(from, to);
    const firstFrame = Math.floor(from / frame);
    const lastFrame = Math.floor((to - 1) / frame);
    let hasKept = false;
    for (let f = firstFrame; f <= lastFrame; f += 1) {
      if (keep[f]) {
        hasKept = true;
        break;
      }
    }
    if (!hasKept) return emptyPcm;
    const pcm = raw(from, to);
    let count = 0;
    for (let at = from; at < to;) {
      const frameIndex = Math.floor(at / frame);
      const end = Math.min(to, (frameIndex + 1) * frame);
      if (keep[frameIndex]) {
        if (count !== at - from) pcm.copyWithin(count, at - from, end - from);
        count += end - at;
      }
      at = end;
    }
    return pcm.subarray(0, count);
  };
  const pauses = (samples: number, final: boolean) => {
    const segments: { start: number; end: number }[] = [];
    let speechStart: number | undefined;
    let silenceStart: number | undefined;
    for (let i = 0; i < probs.length; i += 1) {
      const at = i * frame;
      if (probs[i]! >= 0.5) {
        silenceStart = undefined;
        speechStart ??= at;
      } else if (probs[i]! < 0.35 && speechStart !== undefined) {
        silenceStart ??= at;
        if (at - silenceStart >= 0.1 * rate) {
          if (silenceStart - speechStart > 0.25 * rate) {
            segments.push({ start: speechStart, end: silenceStart });
          }
          speechStart = silenceStart = undefined;
        }
      }
    }
    if (speechStart !== undefined && samples - speechStart > 0.25 * rate) {
      segments.push({ start: speechStart, end: samples });
    }
    const candidates: { cut: number; gap: number }[] = [];
    let end = 0;
    for (const segment of segments) {
      if (segment.start > end) {
        candidates.push({
          cut: Math.floor((end + segment.start) / 2),
          gap: (segment.start - end) / rate,
        });
      }
      end = segment.end;
    }
    if (final && samples > end) {
      candidates.push({ cut: Math.floor((end + samples) / 2), gap: (samples - end) / rate });
    }
    return candidates;
  };

  return {
    append(pcm: Float32Array) {
      blocks.push({ start: length, pcm });
      length += pcm.length;
    },
    score(firstFrame: number, scores: readonly number[]) {
      if (firstFrame !== probs.length || scores.some((p) => !Number.isFinite(p) || p < 0 || p > 1)) {
        throw new Error('Invalid VAD frame sequence.');
      }
      for (const probability of scores) {
        const i = probs.length;
        probs.push(probability);
        keep.push(false);
        const voiced = probability > 0.3;
        if (!inSpeech && voiced) {
          if (++onsetCount >= onset) {
            inSpeech = true;
            hangover = tail;
            onsetCount = 0;
            for (let j = Math.max(0, i - prefill); j <= i; j += 1) keep[j] = true;
          }
        } else if (inSpeech && voiced) {
          hangover = tail;
          keep[i] = true;
        } else if (inSpeech && hangover > 0) {
          hangover -= 1;
          keep[i] = true;
        } else {
          inSpeech = false;
          onsetCount = 0;
        }
      }
    },
    audio: () => raw(0, length),
    samples: () => length,
    take(final = false): Float32Array[] {
      const samples = Math.min(length, probs.length * frame);
      if (final && onsetCount > 0) {
        for (let i = Math.max(0, probs.length - 1 - prefill); i < probs.length; i += 1) {
          keep[i] = true;
        }
      }
      if (config.nativeStreaming) {
        const output = read(streamAt, samples);
        let lastKept = streamAt;
        for (let i = Math.floor(streamAt / frame); i < probs.length; i += 1) {
          if (!config.filterSilence || keep[i]) lastKept = Math.min(samples, (i + 1) * frame);
        }
        streamAt = Math.max(lastKept, Math.max(0, samples - prefill * frame));
        return output.length ? [output] : [];
      }
      const chunks: Float32Array[] = [];
      const lookahead = Math.max(minimum, (prefill + onset) * frame);
      if (eligible && samples - start > maximum + (final ? 0 : lookahead)) {
        const candidates = pauses(samples, final);
        while (samples - start > maximum + (final ? 0 : lookahead)) {
          let best: { cut: number; score: number } | undefined;
          let fallback: typeof best;
          for (const candidate of candidates) {
            const position = candidate.cut - start;
            if (position < minimum || position > maximum) continue;
            const offTarget = (position - target) / rate;
            const score =
              Math.min(candidate.gap, 1) - Math.abs(offTarget) * (offTarget > 0 ? 0.1 : 0.05);
            if (!fallback || score > fallback.score) fallback = { cut: candidate.cut, score };
            if (samples - candidate.cut >= minimum && (!best || score > best.score)) {
              best = { cut: candidate.cut, score };
            }
          }
          const hard =
            start +
            (samples - start < maximum + minimum ? Math.floor((samples - start) / 2) : maximum);
          const cut = (best ?? fallback)?.cut ?? hard;
          const chunk = read(start, cut);
          if (chunk.length) chunks.push(chunk);
          start = cut;
        }
      }
      if (final && samples > start) {
        const chunk = read(start, samples);
        if (chunk.length) chunks.push(chunk);
        start = samples;
      }
      return chunks;
    },
  };
}
