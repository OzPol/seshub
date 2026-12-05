import type { AudioClip, Recording, Samples, StudioConfig } from './types.ts';

interface ActiveAudio {
  source: AudioBufferSourceNode;
  gain: GainNode;
  buffer: AudioBuffer;
  offset: number;
  began: number;
}

interface PlaybackOptions {
  loop: boolean;
  offset?: number;
  volume?: number;
  fadeSeconds?: number;
  onEnd?: () => void;
}

interface CaptureHandle {
  promise: Promise<AudioClip>;
  stop(): void;
}

const modules = new WeakMap<AudioContext, Promise<void>>();

export class Transport {
  context: AudioContext | null = null;
  playing: ActiveAudio | null = null;

  async unlock() {
    const Context = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context) throw new Error('This browser has no Web Audio support.');
    this.context ??= new Context();
    if (this.context.state !== 'running') await this.context.resume();
    return this.context;
  }

  position() {
    if (!this.playing || !this.context) return 0;
    const { began, offset, buffer, source } = this.playing;
    const elapsed = this.context.currentTime - began + offset;
    return source.loop ? elapsed % buffer.duration : Math.min(elapsed, buffer.duration);
  }

  play({ samples, sampleRate, stereo }: AudioClip, { loop, offset = 0, volume = 0.8, fadeSeconds = 0.015, onEnd }: PlaybackOptions) {
    this.stop(Math.max(0.025, fadeSeconds));
    const context = this.context;
    if (!context) throw new Error('Open the audio context before playing.');
    const channels = stereo ?? [samples];
    const buffer = context.createBuffer(channels.length, samples.length, sampleRate);
    channels.forEach((channel, index) => buffer.copyToChannel(channel, index));
    const source = context.createBufferSource();
    const gain = context.createGain();
    source.buffer = buffer;
    source.loop = loop;
    source.connect(gain).connect(context.destination);
    gain.gain.setValueAtTime(0, context.currentTime);
    gain.gain.linearRampToValueAtTime(volume, context.currentTime + fadeSeconds);
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
      if (source === this.playing?.source) {
        this.playing = null;
        onEnd?.();
      }
    };
    const begin = Math.max(0, Math.min(offset, buffer.duration - 1 / sampleRate));
    source.start(context.currentTime, begin);
    this.playing = { source, gain, buffer, offset: begin, began: context.currentTime };
  }

  stop(fadeSeconds = 0.025) {
    if (!this.playing || !this.context) return;
    const { source, gain } = this.playing;
    this.playing = null;
    const now = this.context.currentTime;
    if (typeof gain.gain.cancelAndHoldAtTime === 'function') gain.gain.cancelAndHoldAtTime(now);
    else gain.gain.cancelScheduledValues(now);
    gain.gain.setTargetAtTime(0, now, fadeSeconds / 5);
    source.stop(now + fadeSeconds);
  }
}

function downmix(buffer: AudioBuffer, maxSeconds: number): AudioClip {
  const frames = Math.min(buffer.length, Math.round(maxSeconds * buffer.sampleRate));
  const samples = new Float32Array(frames);
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const pcm = buffer.getChannelData(channel);
    for (let i = 0; i < frames; i++) samples[i] += pcm[i] / buffer.numberOfChannels;
  }
  return { samples, sampleRate: buffer.sampleRate, originalSeconds: buffer.duration };
}

async function captureSource(context: AudioContext, source: AudioNode, maxSeconds: number): Promise<CaptureHandle> {
  if (!context.audioWorklet) throw new Error('Audio capture requires HTTPS or localhost.');
  if (!modules.has(context)) {
    const module = context.audioWorklet.addModule(new URL('./pcm-worklet.js', import.meta.url));
    modules.set(context, module);
    module.catch(() => modules.delete(context));
  }
  await modules.get(context);
  const recorder = new AudioWorkletNode(context, 'clip-recorder', {
    processorOptions: { frames: Math.round(context.sampleRate * maxSeconds) }
  });
  const mute = context.createGain();
  mute.gain.value = 0;
  const promise = new Promise<AudioClip>((resolve, reject) => {
    recorder.port.onmessage = (event: MessageEvent<Samples>) => resolve({ samples: event.data, sampleRate: context.sampleRate });
    recorder.onprocessorerror = () => reject(new Error('Audio capture stopped unexpectedly.'));
  }).finally(() => {
    source.disconnect();
    recorder.disconnect();
    mute.disconnect();
    recorder.port.close();
  });

  source.connect(recorder).connect(mute).connect(context.destination);
  const stop = () => recorder.port.postMessage('stop');
  return { promise, stop };
}

export async function startMicrophone(context: AudioContext, seconds: number): Promise<Recording> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('Microphone recording requires HTTPS or localhost.');
  }

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
  });
  const release = () => stream.getTracks().forEach(track => track.stop());
  try {
    const source = context.createMediaStreamSource(stream);
    const { promise, stop } = await captureSource(context, source, seconds);
    for (const track of stream.getAudioTracks()) track.addEventListener('ended', stop, { once: true });
    return { stop, result: promise.finally(release) };
  } catch (error) {
    release();
    throw error;
  }
}

async function decodeThroughMedia(file: File, context: AudioContext, seconds: number, onStatus: (message: string) => void): Promise<AudioClip> {
  const media = document.createElement('video');
  media.playsInline = true;
  media.preload = 'auto';
  const url = URL.createObjectURL(file);
  let capture: CaptureHandle | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const ready = new Promise<Event>((resolve, reject) => {
      media.addEventListener('loadedmetadata', resolve, { once: true });
      media.addEventListener('error', () => reject(new Error('Media decoding is unavailable.')), { once: true });
      timer = setTimeout(() => reject(new Error('Media loading timed out.')), 6000);
    });
    media.src = url;
    await ready;
    clearTimeout(timer);
    const length = Number.isFinite(media.duration) ? Math.min(seconds, media.duration) : seconds;
    if (length <= 0) throw new Error('This media has no playable audio.');
    capture = await captureSource(context, context.createMediaElementSource(media), length);
    media.addEventListener('ended', capture.stop, { once: true });
    media.addEventListener('error', capture.stop, { once: true });
    onStatus('Reading the audio track in real time…');
    timer = setTimeout(capture.stop, (length + 4) * 1000);
    await media.play();
    return { ...await capture.promise, originalSeconds: Number.isFinite(media.duration) ? media.duration : length };
  } finally {
    clearTimeout(timer);
    capture?.stop();
    media.pause();
    media.removeAttribute('src');
    media.load();
    URL.revokeObjectURL(url);
  }
}

export async function decodeClip(file: File, context: AudioContext, { maxSeconds, maxBytes }: StudioConfig['capture'], onStatus: (message: string) => void): Promise<AudioClip> {
  if (file.size > maxBytes) throw new Error(`Choose a clip under ${Math.floor(maxBytes / 1048576)} MB.`);
  if (!file.size) throw new Error('This file is empty.');
  let result: AudioClip;
  try {
    result = downmix(await context.decodeAudioData(await file.arrayBuffer()), maxSeconds);
  } catch {
    try {
      result = await decodeThroughMedia(file, context, maxSeconds, onStatus);
    } catch {
      throw new Error('This codec could not be decoded. Try WAV, MP3, or a browser-playable MP4.');
    }
  }
  if (!result.samples.length) throw new Error('This clip has no audio frames.');
  return result;
}
