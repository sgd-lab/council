/**
 * AudioWorklet processor emitting transferable 1,600-sample (100 ms @ 16 kHz) mono PCM chunks
 * plus 20 Hz RMS energy level telemetry, supporting `meterOnly` mode.
 */

import { PcmResampler } from './pcmResampler';

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

export const PCM_WORKLET_PROCESSOR_NAME = 'council-pcm-capture';
export const PCM_CHUNK_SAMPLES = 1_600; // 100 ms @ 16 kHz

class PcmCaptureProcessor extends AudioWorkletProcessor {
  private readonly resampler = new PcmResampler(sampleRate);
  private chunk = new Float32Array(PCM_CHUNK_SAMPLES);
  private monoScratch = new Float32Array(128);
  private length = 0;
  private recording = false;
  private flushed = false;
  private levelSamples = 0;
  private levelEnergy = 0;
  private level = 0;
  private readonly meterOnly: boolean;
  private readonly levelInterval = sampleRate / 20;
  private readonly emitChunk = (pcm: Float32Array, count: number) => {
    this.append(pcm, count);
  };

  constructor(options?: { readonly processorOptions?: { readonly meterOnly?: boolean } }) {
    super();
    this.meterOnly = options?.processorOptions?.meterOnly === true;
    this.port.onmessage = ({ data }) => {
      if (data === 'start') this.recording = true;
      if (data === 'stop') {
        this.recording = false;
        if (!this.meterOnly && !this.flushed) {
          const tail = this.resampler.flush();
          if (tail.length > 0) this.append(tail, tail.length);
        }
        this.flushed = true;
        if (this.length > 0) this.publish();
        this.port.postMessage('stopped');
      }
    };
  }

  private publish(): void {
    const pcm = this.chunk.slice(0, this.length);
    this.port.postMessage(pcm, [pcm.buffer]);
    this.length = 0;
  }

  private append(pcm: Float32Array, count: number): void {
    let offset = 0;
    while (offset < count) {
      const space = this.chunk.length - this.length;
      const take = Math.min(space, count - offset);
      this.chunk.set(pcm.subarray(offset, offset + take), this.length);
      this.length += take;
      offset += take;
      if (this.length === this.chunk.length) {
        this.publish();
      }
    }
  }

  process(inputs: Float32Array[][]): boolean {
    if (!this.recording) return true;
    const channels = inputs[0];
    const firstChannel = channels?.[0];
    if (!firstChannel) return true;
    const frames = firstChannel.length;

    let mono: Float32Array;
    if (channels.length === 1) {
      mono = firstChannel;
    } else {
      if (this.monoScratch.length < frames) {
        this.monoScratch = new Float32Array(frames);
      }
      mono = this.monoScratch.subarray(0, frames);
      mono.fill(0);
      const scale = 1 / channels.length;
      for (let ch = 0; ch < channels.length; ch += 1) {
        const channel = channels[ch]!;
        for (let i = 0; i < frames; i += 1) {
          mono[i] = (mono[i] ?? 0) + (channel[i] ?? 0) * scale;
        }
      }
    }

    for (let i = 0; i < frames; i += 1) {
      const sample = mono[i] ?? 0;
      this.levelEnergy += sample * sample;
      this.levelSamples += 1;
      if (this.levelSamples >= this.levelInterval) {
        const target = Math.min(1, Math.sqrt(this.levelEnergy / this.levelSamples) * 4);
        const timeConstant = target > this.level ? 0.075 : 0.2;
        const decay = Math.exp(-this.levelSamples / sampleRate / timeConstant);
        this.level = target + (this.level - target) * decay;
        this.port.postMessage(this.level, []);
        this.levelEnergy = 0;
        this.levelSamples = 0;
      }
    }

    if (!this.meterOnly) {
      this.resampler.pushInto(mono, this.emitChunk);
    }
    return true;
  }
}

registerProcessor(PCM_WORKLET_PROCESSOR_NAME, PcmCaptureProcessor);
