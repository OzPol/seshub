# Sideband studio

The browser mixer and analyzer share one view. Start with a premix, set the tempo and target length, then adjust and mute individual layers. Advanced controls set the hit counts, cycle length, bass resonance, shimmer rate, and overall gain. The target length rounds to whole rhythm cycles.

The 4:3 premix starts with a 1.5-second cycle at 120 BPM. The bass pattern has four hits spaced 375 ms apart. The cross rhythm has three hits spaced 500 ms apart. A sustained chord pad and the 8 Hz shimmer fill the gaps between drum events.

## Signal models

A percussion partial has an exponential frequency drop and a damped amplitude envelope. Its phase integrates the instantaneous frequency.

```math
f(t)=f_0+\Delta f e^{-t/\tau_f},
\qquad
\phi(t)=2\pi\left(f_0t+\Delta f\tau_f(1-e^{-t/\tau_f})\right)
```

The renderer sums such partials with filtered noise and wraps decaying hits into the periodic rhythm buffer. The pad sums sustained oscillators. The shimmer multiplies upper partials by a sinusoidal amplitude envelope. Sustained oscillators complete whole periods across the rendered mix so the oscillator phase is continuous at the loop boundary.

The clip analyzer decodes to mono PCM, estimates beat periodicity from multiband spectral onsets, and displays candidate tempos. Strong periodicity can appear at related rates, including half tempo and double tempo. Selecting a tempo copies it to the studio. The premix suggestion compares the candidate tempo and dominant frequency with the preset configuration.

The equation card fits three sinusoidal components in the selected 320 ms window. Frequencies come from interpolated FFT peaks. Each displayed amplitude and phase comes from projecting the windowed signal at that frequency. The estimate describes the selected window. Song recognition requires matching a fingerprint against a reference catalog.

## Project layout

| Path | Responsibility |
| --- | --- |
| `web/studio.json` | Controls, layer defaults, oscillator recipes, premixes, and capture limits |
| `web/modules/types.ts` | Studio configuration, audio records, and worker messages |
| `web/modules/synth.ts` | Deterministic synthesis, cycle timing, mixing, and PCM WAV encoding |
| `web/modules/analysis.ts` | Spectrum, sinusoid estimates, tempo candidates, and preset suggestion |
| `web/modules/audio.ts` | Playback, audio and video decoding, and microphone capture |
| `web/modules/pcm-worklet.ts` | Capture mono PCM and release it at the clip limit or on stop |
| `web/modules/worker.ts` | Run synthesis and analysis outside the interface thread |
| `web/modules/controls.ts` and `plot.ts` | Configuration-driven controls and canvas plots |
| `.github/workflows/pages.yml` | Check the TypeScript build and publish its static files to Pages |
| `python/polyrhythm_synth.py` | Original offline Python synthesis reference |

To add a premix, give it a unique ID, label, rhythm tag, settings, and optional layer mix. A preset can also specify fractional hit positions and strengths for an uneven grouping. Changing a hit count in the studio regenerates an evenly spaced pattern for that layer.

File decoding depends on the browser's codecs. A browser-playable media track that needs the fallback decoder is captured in real time. The clip limit applies to analysis and recording.
