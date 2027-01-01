/**
 * 63-tap Hamming-windowed sinc polyphase FIR resampler for browser microphone capture.
 * - Downsamples >16 kHz inputs (e.g. 48 kHz, 44.1 kHz) with anti-aliasing low-pass at 7.2 kHz.
 * - Upsamples <16 kHz inputs (e.g. 8 kHz Bluetooth HFP) via linear interpolation.
 * - Reuses an internal scratch buffer for zero per-quantum heap allocations on AudioWorklet.
 */

export const TARGET_RATE = 16_000;
export const FIR_TAPS = 63;
export const HISTORY_SIZE = 64;
const HISTORY_MASK = HISTORY_SIZE - 1;
export const PHASES = 64;

const clamp = (sample: number): number => (!Number.isFinite(sample) ? 0 : sample < -1 ? -1 : sample > 1 ? 1 : sample);

export class PcmResampler {
  private readonly phases: Float32Array;
  private readonly history: Float32Array;
  private scratch = new Float32Array(256);
  private position = 0;
  private phase = 0;
  private previous = 0;
  private readonly ratio: number;
  private readonly passthrough: boolean;

  constructor(sampleRate: number) {
    if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
      throw new Error('Invalid microphone sample rate.');
    }
    this.ratio = sampleRate / TARGET_RATE;
    this.passthrough = sampleRate === TARGET_RATE;
    if (this.ratio < 1) {
      this.phase = 1;
    }

    const downsampling = sampleRate > TARGET_RATE;
    this.history = new Float32Array(downsampling ? HISTORY_SIZE : 1);
    this.phases = new Float32Array(downsampling ? (PHASES + 1) * HISTORY_SIZE : 0);
    if (!downsampling) return;

    const middle = (FIR_TAPS - 1) / 2;
    const cutoff = 7_200 / sampleRate;
    for (let phase = 0; phase <= PHASES; phase += 1) {
      const row = phase * HISTORY_SIZE;
      let sum = 0;
      for (let tap = 0; tap < HISTORY_SIZE; tap += 1) {
        const x = tap - middle - phase / PHASES;
        if (Math.abs(x) > middle) continue;
        const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
        const hamming = 0.54 + 0.46 * Math.cos((Math.PI * x) / middle);
        const coeff = sinc * hamming;
        this.phases[row + tap] = coeff;
        sum += coeff;
      }
      if (sum !== 0) {
        for (let tap = 0; tap < HISTORY_SIZE; tap += 1) {
          this.phases[row + tap] = (this.phases[row + tap] ?? 0) / sum;
        }
      }
    }
  }

  /**
   * Resamples `samples` into the reusable internal scratch buffer and passes `(output, count)`
   * to `emit` with zero per-quantum heap allocation once warmed up.
   */
  pushInto(samples: Float32Array, emit: (output: Float32Array, count: number) => void): void {
    const sampleCount = samples.length;
    if (sampleCount === 0) return;

    const maxOutput = this.ratio < 1 ? Math.ceil(sampleCount / this.ratio) + 2 : sampleCount;
    if (this.scratch.length < maxOutput) {
      this.scratch = new Float32Array(maxOutput);
    }
    const out = this.scratch;
    let written = 0;

    if (this.passthrough) {
      for (let i = 0; i < sampleCount; i += 1) {
        out[written++] = clamp(samples[i] ?? 0);
      }
      emit(out, written);
      return;
    }

    if (this.ratio < 1) {
      for (let i = 0; i < sampleCount; i += 1) {
        const sample = samples[i] ?? 0;
        const delta = sample - this.previous;
        for (; this.phase <= 1; this.phase += this.ratio) {
          out[written++] = clamp(this.previous + delta * this.phase);
        }
        this.phase -= 1;
        this.previous = sample;
      }
      if (written > 0) emit(out, written);
      return;
    }

    const phases = this.phases;
    const history = this.history;
    for (let i = 0; i < sampleCount; i += 1) {
      history[this.position] = samples[i] ?? 0;
      this.phase += 1;
      if (this.phase >= this.ratio) {
        this.phase -= this.ratio;
        const offset = this.phase * PHASES;
        const lower = Math.floor(offset);
        const blend = offset - lower;
        const row = lower * HISTORY_SIZE;
        let value = 0;
        for (let tap = 0; tap < HISTORY_SIZE; tap += 1) {
          const low = phases[row + tap] ?? 0;
          const high = phases[row + HISTORY_SIZE + tap] ?? low;
          const coefficient = low + (high - low) * blend;
          value += (history[(this.position - tap) & HISTORY_MASK] ?? 0) * coefficient;
        }
        out[written++] = clamp(value);
      }
      this.position = (this.position + 1) & HISTORY_MASK;
    }
    if (written > 0) emit(out, written);
  }

  push(samples: Float32Array): Float32Array {
    let result: Float32Array = new Float32Array(0);
    this.pushInto(samples, (out, count) => {
      result = out.slice(0, count);
    });
    return result;
  }

  flush(): Float32Array {
    return this.phases.length === 0
      ? new Float32Array(0)
      : this.push(new Float32Array(HISTORY_SIZE - 1));
  }
}

/** Converts clamped normalized Float32 PCM (`[-1, 1]`) into signed 16-bit LE PCM (`pcm_s16le`). */
export function float32ToInt16Pcm(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    const s = clamp(samples[i] ?? 0);
    out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }
  return out;
}
