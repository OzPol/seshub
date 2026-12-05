const modules = new WeakMap();

export class Transport {
  context = null;
  playing = null;

  async unlock() {
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) throw new Error('This browser has no Web Audio support.');
    this.context ??= new Context();
    if (this.context.state !== 'running') await this.context.resume();
    return this.context;
  }

  position() {
    if (!this.playing) return 0;
    const { began, offset, buffer, source } = this.playing;
    const elapsed = this.context.currentTime - began + offset;
    return source.loop ? elapsed % buffer.duration : Math.min(elapsed, buffer.duration);
  }

  play({ samples, sampleRate }, { loop, offset = 0, volume = 0.8, onEnd }) {
    this.stop();
    const context = this.context;
    const buffer = context.createBuffer(1, samples.length, sampleRate);
    buffer.copyToChannel(samples, 0);
    const source = context.createBufferSource();
    const gain = context.createGain();
    source.buffer = buffer;
    source.loop = loop;
    source.connect(gain).connect(context.destination);
    gain.gain.setValueAtTime(0, context.currentTime);
    gain.gain.linearRampToValueAtTime(volume, context.currentTime + 0.015);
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

  stop() {
    if (!this.playing) return;
    const { source, gain } = this.playing;
    this.playing = null;
    const now = this.context.currentTime;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setTargetAtTime(0, now, 0.005);
    source.stop(now + 0.025);
  }
}

function downmix(buffer, maxSeconds) {
  const frames = Math.min(buffer.length, Math.round(maxSeconds * buffer.sampleRate));
  const samples = new Float32Array(frames);
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const pcm = buffer.getChannelData(channel);
    for (let i = 0; i < frames; i++) samples[i] += pcm[i] / buffer.numberOfChannels;
  }
  return { samples, sampleRate: buffer.sampleRate, originalSeconds: buffer.duration };
}

async function captureSource(context, source, maxSeconds) {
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
  const promise = new Promise((resolve, reject) => {
    recorder.port.onmessage = event => resolve({ samples: event.data, sampleRate: context.sampleRate });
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

export async function startMicrophone(context, seconds) {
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

async function decodeThroughMedia(file, context, seconds, onStatus) {
  const media = document.createElement('video');
  media.playsInline = true;
  media.preload = 'auto';
  const url = URL.createObjectURL(file);
  let capture;
  let timer;
  try {
    const ready = new Promise((resolve, reject) => {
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

export async function decodeClip(file, context, { maxSeconds, maxBytes }, onStatus) {
  if (file.size > maxBytes) throw new Error(`Choose a clip under ${Math.floor(maxBytes / 1048576)} MB.`);
  if (!file.size) throw new Error('This file is empty.');
  let result;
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
