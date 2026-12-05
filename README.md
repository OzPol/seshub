# Seshub · Sideband

Sideband is a browser sound lab for building layered loops and inspecting recorded audio. It combines a synthesizer, mixer, waveform, spectrum, and a sinusoidal approximation of a selected audio window.

## Run it

From the repository root, serve the studio locally.

```sh
python3 -m http.server --bind 127.0.0.1 --directory web 8000
```

Open [Sideband](http://127.0.0.1:8000). Microphone capture uses browser permission on localhost or HTTPS. Play the mix, change its rhythm and layers, or export the result as a 44.1 kHz, 16-bit WAV.

## Studio

- **Premixes** include four-against-three, five-against-four, 7/8, straight and slow focus mixes, and a brown-noise bed. Each is an editable listening preset.
- **Capture** accepts local audio or video and analyzes up to 30 seconds. Common inputs include WAV, MP3, M4A, FLAC, MP4, and WebM where the browser supports the container and codec.
- **Analyzer** shows a waveform, time detail, FFT spectrum, peak level, and possible tempos. Use a tempo estimate or load the suggested built-in premix to begin a new mix. Audio stays in the browser.

Edit [studio.json](web/studio.json) to add presets, adjust defaults, or tune voice definitions. The [studio guide](docs/studio.md) describes the signal models and modules. The [Python reference](python/polyrhythm_synth.py) contains the earlier NumPy synthesizer for the original 4:3 loop.

## Sound theory

- [Lissajous curves](docs/lissajous-curves.md)
- [Superposition of harmonic waves](docs/superposition-of-harmonic-waves.md)
- [Neural phase locking](docs/neural-phase-locking.md)

Run the DSP checks with `npm test`.
