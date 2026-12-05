"""Synthesize a four-against-three loop with a chord pad and fluttering tones.

Requires NumPy. Run `python polyrhythm_synth.py` to write the default WAV.
"""

import argparse
import math
from pathlib import Path
import wave

import numpy as np


SAMPLE_RATE = 44_100
BASS_HZ = 129.0
STEPS_PER_CYCLE = 12

# Each pair holds a sixteenth-note step and its relative hit strength.
BASS_HITS = ((0, 0.56), (3, 1.0), (6, 0.98), (9, 1.0))
ACCENT_HITS = ((0, 1.0), (4, 0.94), (8, 0.98))
PICKUP_HITS = ((2, 0.90), (5, 1.0), (8, 0.70), (11, 0.97))

# Frequencies estimated from sustained bands in the recording.
PAD_NOTES = ((174.6, 0.86, 0.2), (221.0, 0.70, 2.2), (261.6, 1.0, -1.2))
SHIMMER_PARTIALS = (
    (990.9, 1.0, 0.0),
    (1324.3, 0.85, 0.9),
    (1658.7, 0.38, 2.6),
    (1994.2, 0.31, 1.7),
    (2336.4, 0.22, 3.8),
)


def time_axis(duration):
    return np.arange(round(duration * SAMPLE_RATE)) / SAMPLE_RATE


def envelope(t, attack, decay):
    onset = -np.expm1(-t / attack)
    release = np.clip((t[-1] - t) / 0.012, 0, 1)
    return onset * np.exp(-t / decay) * release


def pitch_drop_phase(t, tail_hz, drop_hz, time_constant):
    """Integrate an exponential drop in frequency to obtain phase."""
    cycles = tail_hz * t - drop_hz * time_constant * np.expm1(-t / time_constant)
    return 2 * np.pi * cycles


def band_noise(t, rng, center_hz, width_hz):
    frequencies = np.fft.rfftfreq(t.size, 1 / SAMPLE_RATE)
    weights = np.exp(-0.5 * ((frequencies - center_hz) / width_hz) ** 2)
    white_noise = np.fft.rfft(rng.standard_normal(t.size))
    colored_noise = np.fft.irfft(white_noise * weights, n=t.size)
    return colored_noise / np.sqrt(np.mean(colored_noise**2))


def bass_hit(rng):
    t = time_axis(0.42)
    phase = pitch_drop_phase(t, BASS_HZ, 15, 0.008)
    body = envelope(t, 0.006, 0.064) * np.sin(phase)
    overtones = (
        0.32 * envelope(t, 0.002, 0.023) * np.sin(2 * phase + 0.3)
        + 0.19 * envelope(t, 0.001, 0.020) * np.sin(3 * phase + 0.7)
        + 0.16 * envelope(t, 0.001, 0.017) * np.sin(4 * phase + 0.4)
    )
    sub = 0.087 * envelope(t, 0.009, 0.065) * np.sin(
        pitch_drop_phase(t, 69, 37, 0.018)
    )
    tick = 0.10 * envelope(t, 0.001, 0.013) * band_noise(t, rng, 1140, 420)
    return body + overtones + sub + tick


def accent_hit(rng):
    t = time_axis(0.34)
    phase = pitch_drop_phase(t, BASS_HZ, 18, 0.005)
    body = 0.58 * envelope(t, 0.004, 0.024) * np.sin(phase + 1.5)
    knock = envelope(t, 0.001, 0.016) * (
        0.36 * np.sin(1.8 * phase + 0.5) + 0.20 * np.sin(3.6 * phase + 1.0)
    )
    sub = 0.24 * envelope(t, 0.007, 0.062) * np.sin(
        pitch_drop_phase(t, 57, 88, 0.023)
    )
    tick = 0.044 * envelope(t, 0.0006, 0.009) * band_noise(t, rng, 1550, 720)
    return body + knock + sub + tick


def pickup_hit():
    t = time_axis(0.33)
    phase = pitch_drop_phase(t, BASS_HZ - 2, 10, 0.009)
    body = 0.63 * envelope(t, 0.007, 0.034) * np.sin(phase)
    overtones = envelope(t, 0.002, 0.019) * (
        0.27 * np.sin(2 * phase + 0.4) + 0.09 * np.sin(4 * phase + 0.8)
    )
    sub = 0.23 * envelope(t, 0.011, 0.069) * np.sin(
        pitch_drop_phase(t, 63, 42, 0.018)
    )
    return body + overtones + sub


def synthesize_cycle(bpm, seed):
    # Three quarter-note beats make one cycle of twelve sixteenth notes.
    frame_count = round(SAMPLE_RATE * 3 * 60 / bpm)
    loop = np.zeros(frame_count)
    rng = np.random.default_rng(seed)
    voices = (
        (BASS_HITS, bass_hit(rng)),
        (ACCENT_HITS, accent_hit(rng)),
        (PICKUP_HITS, pickup_hit()),
    )
    for hits, voice in voices:
        offsets = np.arange(voice.size)
        for step, strength in hits:
            start = round(step * frame_count / STEPS_PER_CYCLE)
            # Wrap decaying tails through the boundary for gapless playback.
            indices = (start + offsets) % frame_count
            np.add.at(loop, indices, strength * voice)

    loop -= loop.mean()
    rms = np.sqrt(np.mean(loop**2))
    peak = np.max(np.abs(loop))
    gain = min(10 ** (-17 / 20) / rms, 10 ** (-1 / 20) / peak)
    return loop * gain


def loop_sine(loop_phase, duration, hz, offset=0):
    # Use whole oscillator cycles across the output, including the seam.
    return np.sin(round(hz * duration) * loop_phase + offset)


def set_rms(audio, level):
    centered = audio - audio.mean()
    return centered * (level / np.sqrt(np.mean(centered**2)))


def chord_pad(loop_phase, duration, swell_phase, beat_phase):
    pad = np.zeros_like(loop_phase)
    for frequency, strength, offset in PAD_NOTES:
        tone = loop_sine(loop_phase, duration, frequency, offset)
        tone += 0.58 * loop_sine(loop_phase, duration, 2 * frequency, offset + 0.5)
        tone += 0.22 * loop_sine(loop_phase, duration, 3 * frequency, offset + 1.1)
        tone += 0.20 * loop_sine(loop_phase, duration, frequency + 0.82, offset)
        swell = 0.74 + 0.26 * np.cos(swell_phase + offset)
        pad += strength * swell * tone

    return set_rms((0.89 - 0.11 * np.cos(beat_phase)) * pad, 0.034)


def bright_shimmer(t, loop_phase, duration, swell_phase, beat_phase, rng):
    tone = np.zeros_like(loop_phase)
    for frequency, strength, offset in SHIMMER_PARTIALS:
        tone += strength * loop_sine(loop_phase, duration, frequency, offset)
    air = 0.16 * band_noise(t, rng, 2050, 700)
    flutter = 0.62 + 0.38 * np.cos(4 * beat_phase + 0.8)
    swell = 0.66 + 0.34 * np.sin(swell_phase)
    return set_rms((tone + air) * swell * flutter, 0.010)


def synthesize_track(bpm, repeats, seed, drums=1.0, pad=1.0, shimmer=1.0):
    rhythm = np.tile(synthesize_cycle(bpm, seed), repeats)
    duration = rhythm.size / SAMPLE_RATE
    t = np.arange(rhythm.size) / SAMPLE_RATE
    loop_phase = 2 * np.pi * t / duration
    beat_phase = 3 * repeats * loop_phase
    swell_phase = max(1, round(repeats / 8)) * loop_phase
    rng = np.random.default_rng(seed + 1)

    audio = drums * rhythm
    if pad:
        audio += pad * chord_pad(loop_phase, duration, swell_phase, beat_phase)
    if shimmer:
        audio += shimmer * bright_shimmer(t, loop_phase, duration, swell_phase, beat_phase, rng)

    peak_limit = 10 ** (-1 / 20)
    return audio / max(1, np.max(np.abs(audio)) / peak_limit)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--bpm', type=float, default=120)
    parser.add_argument('--repeats', type=int, default=16)
    parser.add_argument('--seed', type=int, default=17)
    parser.add_argument('--output', type=Path, default=Path('polyrhythm_loop.wav'))
    parser.add_argument('--drums', type=float, default=1.0, help='relative percussion level')
    parser.add_argument('--pad', type=float, default=1.0, help='relative chord pad level')
    parser.add_argument('--shimmer', type=float, default=1.0, help='relative fluttering layer level')
    args = parser.parse_args()
    if not math.isfinite(args.bpm) or args.bpm <= 0:
        parser.error('--bpm must be positive and finite')
    if args.repeats < 1 or args.seed < 0:
        parser.error('--repeats must be positive and --seed must be nonnegative')
    if any(not math.isfinite(level) or level < 0 for level in (args.drums, args.pad, args.shimmer)):
        parser.error('layer levels must be nonnegative and finite')

    audio = synthesize_track(args.bpm, args.repeats, args.seed, args.drums, args.pad, args.shimmer)
    pcm = np.rint(audio * 32767).astype('<i2')
    with wave.open(str(args.output), 'wb') as output:
        output.setparams((1, 2, SAMPLE_RATE, 0, 'NONE', 'not compressed'))
        output.writeframes(pcm.tobytes())

    print(f'{args.output} | {pcm.size / SAMPLE_RATE:.2f} s | {args.bpm:g} BPM')


if __name__ == '__main__':
    main()
