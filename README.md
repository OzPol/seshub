# Seshub · Sideband

Sideband is a TypeScript browser sound lab for building layered loops and inspecting recorded audio. It combines a synthesizer, mixer, waveform, spectrum, and a sinusoidal approximation of a selected audio window.

## GitHub Pages

The Sideband Pages workflow type-checks and tests pull requests and pushes to `ses-lab`. A push to `main` also publishes the production build. A repository admin can select **GitHub Actions** as the source under [Settings → Pages](https://github.com/OzPol/seshub/settings/pages). The deployment job displays the site URL.

The Pages artifact contains the studio interface and its synthesis settings. Microphone capture uses browser permission on HTTPS or localhost. Play the mix, adjust its rhythm and layers, or save a 44.1 kHz, 16-bit WAV.

## Development

Install Node.js 24, then build the static site.

```sh
npm ci
npm run build
```

Run `npm run typecheck` and `npm test` for the TypeScript and DSP checks. For local browser testing, run `python3 -m http.server --bind 127.0.0.1 --directory dist 8000` and open [Sideband](http://127.0.0.1:8000).

## Studio

- **Premixes** include polyrhythms, organ swells, felt piano, close vocal harmonies, glass arpeggios, chamber textures, and dark lo-fi. Each is an editable listening preset.
- **Effects** include stereo reverb, vocal clarity EQ, sidechain ducking, rotary speaker modulation, and a bitcrusher. Advanced controls cover swing, note transposition, low-pass cutoff, echo, and a playback crossfade.
- **Saved mixes** store your named settings in this browser profile. Load or play them from the list. Export timestamped JSON for backup or import on another device. Save WAV exports the rendered audio separately.
- **Capture** accepts local audio or video and analyzes up to 30 seconds. Common inputs include WAV, MP3, M4A, FLAC, MP4, and WebM where the browser supports the container and codec.
- **Analyzer** shows the waveform, time detail, FFT spectrum, and sinusoidal fit for both a generated mix and a captured clip. Follow playback tracks the moving analysis window. Use a clip tempo estimate or suggested premix to begin a new mix. Audio stays in the browser.

Edit [studio.json](web/studio.json) to add presets, adjust defaults, or tune voice definitions. The [studio guide](docs/studio.md) describes the signal models and modules. The [Python reference](python/polyrhythm_synth.py) contains the earlier NumPy synthesizer for the original 4:3 loop.

## Sound theory

- [Lissajous curves](docs/lissajous-curves.md)
- [Superposition of harmonic waves](docs/superposition-of-harmonic-waves.md)
- [Neural phase locking](docs/neural-phase-locking.md)

