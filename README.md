# Spectral Studio

**Local-first audio analysis and creative processing workspace.**

Spectral Studio is a browser-based toolkit for artists working with recorded and AI-assisted audio. Analyze a track, inspect its waveform and frequency behavior, then apply a conservative, dry-first humanization chain. Audio processing runs locally in your browser.

> **Honest note:** The AI-music score is heuristic and educational, not forensic and not a neural classifier. Humanize does not make audio “undetectable” or guarantee results against commercial detectors. Trust your ears and disclose AI assistance when required.

- **Live:** [https://marcanex.github.io/spectral-humanizer/](https://marcanex.github.io/spectral-humanizer/)
- **Source:** [github.com/marcanex/spectral-humanizer](https://github.com/marcanex/spectral-humanizer)

## Stack

- Vite + React 19 + TypeScript
- Tailwind CSS v4
- Web Audio API (client-side Float32 processing + AudioBuffer I/O)
- localStorage for settings and session metadata

## Quick start

```bash
npm install
npm run dev
```

```bash
npm run build
npm run deploy
```

## Metadata Lab

- Reads embedded audio tags and technical properties from supported formats using the browser-compatible `music-metadata` parser.
- Shows common tags and native format-specific tags, including parser warnings where available.
- Reads image EXIF, GPS, XMP and related fields from supported image formats using `exifr`.
- Runs six-stem HT-Demucs ONNX separation in the browser (vocals, drums, bass, other/instruments, guitar and piano) with a constant-folded WebGPU-ready model. The model download is approximately 143 MB; current mobile duration limit is 90 seconds.
- Exports parsed audio or image metadata as JSON. All parsing is local; inspect GPS and device fields before sharing exported image metadata.

## Install on mobile

Spectral Studio is configured as an installable progressive web app (PWA). Open the live site in a supported mobile browser and use the browser's **Add to Home screen** or **Install app** command. After the first successful load, the service worker caches the app shell for offline reopening. Audio processing itself remains local to the device.

## Features

1. Drag-and-drop / file picker — MP3, WAV, M4A, OGG (batch queue)
2. Waveform and frequency visualizers with playhead seek
3. Heuristic AI-music score with feature bars and rationale
4. Humanize engine — micro-timing, light dynamics, mild warmth, optional width / flutter / tiny room
5. Presets — Subtle / Natural / Lived-in / Spektor Stage
6. A/B compare — original vs humanized playback and bypass
7. WAV export — 16-bit PCM or 32-bit float
8. History — session metadata in localStorage
9. Metadata Lab — audio tags, native fields, technical properties, image EXIF/XMP and JSON export
10. Six-stem HT-Demucs AI separation with per-stem preview and WAV export
11. Keyboard shortcuts, settings, and honesty / limits modal

## Detection heuristics

Windowed analysis of amplitude-envelope stability, macro dynamics / crest, silence-gap patterning, spectral texture motion, pitch-period lock, transient sparsity, high-frequency air motion, zero-crossing regularity, and stereo correlation. Combined into a 0–100 score with an explicit caveat and a short rationale.

## Humanize effects

Quality over “featureful”. Anything that risks mud, warble, phase, or smear is off by default or removed:

- **Micro-timing** — smooth sample-delay wander (≤ ~3 ms peak), Hermite interpolation; no rate-resample pitch or grain clouds
- **Dynamics ride** — very light upward gain and soft breathe
- **Warmth** — barely-above-unity soft clip and mild HF darkening
- **Width** — proper mid-side only (mono-safe); no Haas
- **Flutter** — optional short modulated delay; off in conservative presets
- **Space** — optional single early reflection ≤5% wet; no convolver
- **Air / noise** — removed from the engine
- **Dry/Wet mix** — 0% is true bypass

## Privacy

Audio is processed in the browser and is not uploaded to an app backend or separation service. Stem separation downloads the ONNX model from Hugging Face; only model weights are fetched. Image EXIF parsing may reveal GPS coordinates and device information in exports, so inspect them before sharing.

## Stem separation model

The browser separator uses the Audisect WebGPU-ready HT-Demucs 6-stem ONNX export, derived from StemSplit's model. Constant folding removes the unsupported inverse-STFT ConstantOfShape operation for ONNX Runtime Web's WebGPU backend. The model is downloaded on first use and runs locally through ONNX Runtime Web. Model and upstream Demucs licensing/attribution are documented by the model publisher; see the [browser integration guide](https://stemsplit.github.io/demucs-onnx/browser/) and [model repository](https://huggingface.co/StemSplitio/htdemucs-onnx).

## License

MIT
