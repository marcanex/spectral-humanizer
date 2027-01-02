import { useEffect, useRef, useState } from 'react'
import type { InferenceSession } from 'onnxruntime-web'
import { decodeAudioFile } from '../lib/audioUtils'

const MODEL_URL =
  'https://huggingface.co/funkzgacilo/audisect/resolve/main/htdemucs_6s_web.onnx'
const SAMPLE_RATE = 44100
const SEGMENT_SAMPLES = 343980
const OVERLAP = Math.floor(SEGMENT_SAMPLES / 4)
const STRIDE = SEGMENT_SAMPLES - OVERLAP

type Stereo = [Float32Array, Float32Array]
type StemOutput = { name: string; url: string }

const STEM_NAMES = ['Drums', 'Bass', 'Other / Instruments', 'Vocals', 'Guitar', 'Piano'] as const
const errorText = (error: unknown) =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error)

function makeWindow(length: number, overlap: number): Float32Array {
  const window = new Float32Array(length).fill(1)
  for (let i = 0; i < overlap; i++) {
    const value = i / overlap
    window[i] = value
    window[length - 1 - i] = value
  }
  return window
}

function encodeStereoWav(stereo: Stereo): Blob {
  const length = stereo[0].length
  const dataBytes = length * 4
  const buffer = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buffer)
  const writeText = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i))
  }
  writeText(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeText(8, 'WAVE')
  writeText(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 2, true)
  view.setUint32(24, SAMPLE_RATE, true)
  view.setUint32(28, SAMPLE_RATE * 4, true)
  view.setUint16(32, 4, true)
  view.setUint16(34, 16, true)
  writeText(36, 'data')
  view.setUint32(40, dataBytes, true)
  let offset = 44
  for (let i = 0; i < length; i++) {
    for (let channel = 0; channel < 2; channel++) {
      const sample = Math.max(-1, Math.min(1, stereo[channel][i]))
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true)
      offset += 2
    }
  }
  return new Blob([buffer], { type: 'audio/wav' })
}

export function StemSeparator() {
  const sessionRef = useRef<InferenceSession | null>(null)
  const tensorConstructorRef = useRef<typeof import('onnxruntime-web').Tensor | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [localModelFile, setLocalModelFile] = useState<File | null>(null)
  const [stems, setStems] = useState<StemOutput[]>([])
  const [status, setStatus] = useState('Choose a full track to separate into six stems.')
  const [busy, setBusy] = useState(false)
  const [engine, setEngine] = useState('')
  const [diagnostics, setDiagnostics] = useState('')

  useEffect(() => () => {
    for (const stem of stems) URL.revokeObjectURL(stem.url)
  }, [stems])

  const separate = async () => {
    if (!file || busy) return
    setBusy(true)
    setStems([])
    setDiagnostics('')
    let gpuFailure = 'Not attempted'
    let wasmFailure = 'Not attempted'
    let gpuDeviceLoss = 'No device-loss event captured'

    try {
      setStatus('Decoding full track…')
      const decoded = await decodeAudioFile(file)
      setStatus('Resampling full track to stereo 44.1 kHz…')
      const targetLength = Math.ceil(decoded.duration * SAMPLE_RATE)
      const offline = new OfflineAudioContext(2, targetLength, SAMPLE_RATE)
      const source = offline.createBufferSource()
      source.buffer = decoded
      source.connect(offline.destination)
      source.start(0)
      const audio = await offline.startRendering()
      const mix: Stereo = [audio.getChannelData(0), audio.getChannelData(1)]
      const total = mix[0].length
      const chunks = Math.max(1, Math.ceil(total / STRIDE))
      const minutes = Math.floor(decoded.duration / 60)
      const seconds = Math.floor(decoded.duration % 60).toString().padStart(2, '0')

      let session = sessionRef.current
      let TensorConstructor = tensorConstructorRef.current
      // A user-selected local model bypasses browser CORS/redirect issues with remote model hosting.
      const modelSource = localModelFile
        ? new Uint8Array(await localModelFile.arrayBuffer())
        : new Uint8Array(await (async () => {
            const response = await fetch(MODEL_URL)
            if (!response.ok) throw new Error(`Model download failed: HTTP ${response.status} ${response.statusText}`)
            return response.arrayBuffer()
          })())
      if (!session || !TensorConstructor) {
        const threads = window.crossOriginIsolated
          ? Math.max(1, Math.min(navigator.hardwareConcurrency || 2, 4))
          : 1
        let gpuInfo = 'WebGPU API unavailable'
        try {
          const gpu = (navigator as Navigator & { gpu?: { requestAdapter: () => Promise<{ limits: { maxBufferSize: number; maxStorageBufferBindingSize: number } } | null> } }).gpu
          if (gpu) {
            const adapter = await gpu.requestAdapter()
            gpuInfo = adapter
              ? `WebGPU adapter available; max buffer ${Math.round(adapter.limits.maxBufferSize / 1048576)} MiB; max storage binding ${Math.round(adapter.limits.maxStorageBufferBindingSize / 1048576)} MiB`
              : 'WebGPU API present, but no adapter was returned'
          }
        } catch (error) {
          gpuInfo = `WebGPU adapter probe failed: ${errorText(error)}`
        }
        setStatus(`Loading AI model · ${gpuInfo} · ${threads} WASM thread(s)…`)
        try {
          const webgpu = await import('onnxruntime-web/webgpu')
          webgpu.env.wasm.numThreads = threads
          // Prefer the phone's high-performance GPU rather than a power-saving adapter.
          ;(webgpu.env as unknown as { webgpu: { powerPreference: string } }).webgpu.powerPreference = 'high-performance'
          session = await webgpu.InferenceSession.create(modelSource, {
            executionProviders: ['webgpu'],
            graphOptimizationLevel: 'all',
          })
          TensorConstructor = webgpu.Tensor as typeof import('onnxruntime-web').Tensor
          setEngine('WebGPU')
          setDiagnostics(`Engine: WebGPU (high-performance preference)\n${gpuInfo}\nWASM threads configured: ${threads}\nModel session: created successfully\nGPU device-loss monitor: active`)
          const gpuDevice = (webgpu.env as unknown as { webgpu?: { device?: { lost?: Promise<{ message?: string; reason?: string }> } } }).webgpu?.device
          gpuDevice?.lost?.then((info) => {
            gpuDeviceLoss = `GPU DEVICE LOST — reason: ${info.reason ?? 'unknown'}; message: ${info.message ?? 'none'}`
            setDiagnostics((previous) => `${previous}\n${gpuDeviceLoss}`)
          }).catch((error: unknown) => {
            gpuDeviceLoss = `GPU device-loss monitor error: ${errorText(error)}`
            setDiagnostics((previous) => `${previous}\n${gpuDeviceLoss}`)
          })
        } catch (error) {
          gpuFailure = errorText(error)
          console.warn('WebGPU model session creation failed.', error)
          setStatus('WebGPU session failed; testing WASM CPU…')
          try {
            const wasm = await import('onnxruntime-web')
            wasm.env.wasm.numThreads = threads
            session = await wasm.InferenceSession.create(modelSource, {
              executionProviders: ['wasm'],
              graphOptimizationLevel: 'all',
            })
            TensorConstructor = wasm.Tensor
            setEngine('WASM CPU')
            setDiagnostics(`Engine: WASM CPU\n${gpuInfo}\nWASM threads configured: ${threads}\nWebGPU session error: ${gpuFailure}\nWASM session: created successfully`)
          } catch (error) {
            wasmFailure = errorText(error)
            setDiagnostics(`Both model engines failed to create a session.\n${gpuInfo}\nWASM threads configured: ${threads}\nWebGPU error: ${gpuFailure}\nWASM error: ${wasmFailure}\nDevice: ${navigator.userAgent}\nHardware concurrency: ${navigator.hardwareConcurrency || 'unknown'}\nCross-origin isolated: ${window.crossOriginIsolated}`)
            throw new Error(`Both WebGPU and WASM failed. WebGPU: ${gpuFailure}. WASM: ${wasmFailure}`)
          }
        }
        sessionRef.current = session
        tensorConstructorRef.current = TensorConstructor
      }

      setStatus(`Allocating audio buffers for ${minutes}:${seconds}…`)
      const output = Array.from(
        { length: 6 },
        (): Stereo => [new Float32Array(total), new Float32Array(total)],
      )
      const weights = new Float32Array(total)
      const fadeWindow = makeWindow(SEGMENT_SAMPLES, OVERLAP)
      const chunkBuffer = new Float32Array(2 * SEGMENT_SAMPLES)
      let activeSession = session!
      let Tensor = TensorConstructor!
      let activeEngine = engine || (diagnostics.includes('WASM CPU') ? 'WASM CPU' : 'WebGPU')

      for (let chunk = 0; chunk < chunks; chunk++) {
        setStatus(`Separating full track · segment ${chunk + 1} of ${chunks} · ${activeEngine}`)
        const start = chunk * STRIDE
        const end = Math.min(start + SEGMENT_SAMPLES, total)
        const chunkLength = end - start
        const chunkWindow = fadeWindow.slice()
        if (chunk === 0) chunkWindow.fill(1, 0, OVERLAP)
        if (chunk === chunks - 1) chunkWindow.fill(1, SEGMENT_SAMPLES - OVERLAP)
        chunkBuffer.fill(0)
        for (let channel = 0; channel < 2; channel++) {
          chunkBuffer.subarray(channel * SEGMENT_SAMPLES, channel * SEGMENT_SAMPLES + chunkLength)
            .set(mix[channel].subarray(start, end))
        }

        let result: Awaited<ReturnType<InferenceSession['run']>>
        let inputTensor = new Tensor('float32', chunkBuffer, [1, 2, SEGMENT_SAMPLES])
        try {
          result = await activeSession.run({ mix: inputTensor })
          inputTensor.dispose()
        } catch (inferenceError) {
          inputTensor.dispose()
          if (activeEngine !== 'WebGPU') throw inferenceError
          gpuFailure = `Session ran but inference failed: ${errorText(inferenceError)}`
          const webgpuState = await import('onnxruntime-web/webgpu')
          const currentDevice = (webgpuState.env as unknown as { webgpu?: { device?: { lost?: Promise<{ message?: string; reason?: string }> } } }).webgpu?.device
          if (currentDevice?.lost) {
            const loss = await Promise.race([currentDevice.lost, new Promise<null>((resolve) => globalThis.setTimeout(() => resolve(null), 1200))])
            if (loss) gpuDeviceLoss = `GPU DEVICE LOST — reason: ${loss.reason ?? 'unknown'}; message: ${loss.message ?? 'none'}`
          }
          setDiagnostics((previous) => `${previous}\n${gpuFailure}\n${gpuDeviceLoss}`)
          setStatus('WebGPU inference failed; switching to WASM CPU…')
          await activeSession.release()
          const wasm = await import('onnxruntime-web')
          const threads = window.crossOriginIsolated
            ? Math.max(1, Math.min(navigator.hardwareConcurrency || 2, 4))
            : 1
          wasm.env.wasm.numThreads = threads
          try {
            activeSession = await wasm.InferenceSession.create(modelSource, {
              executionProviders: ['wasm'],
              graphOptimizationLevel: 'all',
            })
            Tensor = wasm.Tensor
            activeEngine = 'WASM CPU'
            sessionRef.current = activeSession
            tensorConstructorRef.current = Tensor
            setEngine(activeEngine)
            setDiagnostics((previous) => `${previous}\nEngine: WASM CPU (fallback)\nWebGPU error: ${gpuFailure}\n${gpuDeviceLoss}\nWASM session: created successfully`)
            inputTensor = new Tensor('float32', chunkBuffer, [1, 2, SEGMENT_SAMPLES])
            result = await activeSession.run({ mix: inputTensor })
            inputTensor.dispose()
          } catch (wasmError) {
            wasmFailure = errorText(wasmError)
            setDiagnostics(`WebGPU inference error: ${gpuFailure}\nWASM fallback error: ${wasmFailure}\nDevice: ${navigator.userAgent}`)
            throw new Error(`WebGPU inference and WASM fallback failed. WebGPU: ${gpuFailure}. WASM: ${wasmFailure}`)
          }
        }
        const tensor = result.stems
        if (!tensor) throw new Error('The separation model returned no stem tensor.')
        const values = tensor.data as Float32Array
        for (let stem = 0; stem < 6; stem++) {
          const stemOffset = stem * 2 * SEGMENT_SAMPLES
          for (let channel = 0; channel < 2; channel++) {
            const channelOffset = stemOffset + channel * SEGMENT_SAMPLES
            for (let sample = 0; sample < chunkLength; sample++) {
              output[stem][channel][start + sample] += values[channelOffset + sample]! * chunkWindow[sample]!
            }
          }
        }
        tensor.dispose()
        for (let sample = 0; sample < chunkLength; sample++) weights[start + sample] += chunkWindow[sample]!
        await new Promise((resolve) => globalThis.setTimeout(resolve, 0))
      }

      setStatus('Recombining overlapping segments and preparing six full-length WAV files…')
      for (let stem = 0; stem < 6; stem++) {
        for (let channel = 0; channel < 2; channel++) {
          for (let sample = 0; sample < total; sample++) {
            output[stem][channel][sample] /= Math.max(weights[sample]!, 1e-8)
          }
        }
      }
      const nextStems = output.map((channels, index) => ({
        name: STEM_NAMES[index]!,
        url: URL.createObjectURL(encodeStereoWav(channels)),
      }))
      setStems(nextStems)
      setStatus(`Separation complete for ${minutes}:${seconds}. Preview or download each full-length stem below.`)
    } catch (error) {
      console.error(error)
      setStatus(errorText(error))
      if (!diagnostics && (gpuFailure !== 'Not attempted' || wasmFailure !== 'Not attempted')) {
        setDiagnostics(`WebGPU error: ${gpuFailure}\nWASM error: ${wasmFailure}`)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="panel p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-display text-lg text-violet-50">AI stem separation</h3>
          <p className="text-[10px] text-violet-300/55 mt-0.5">
            HT-Demucs 6-stem · vocals, drums, bass, instruments, guitar and piano · on-device inference
          </p>
        </div>
        <span className="text-[10px] uppercase tracking-wider text-orange-300/70">No audio upload</span>
      </div>
      <label className="block rounded-xl border border-dashed border-violet-400/30 bg-black/20 p-4">
        <span className="block text-xs text-violet-200 mb-2">AI model file (recommended — choose the 143 MB WebGPU-ready HT-Demucs 6-stem file)</span>
        <input
          type="file"
          accept=".onnx,application/octet-stream"
          className="block w-full text-xs text-violet-200 file:mr-3 file:rounded-lg file:border-0 file:bg-violet-700 file:px-3 file:py-2 file:text-xs file:font-semibold file:text-white"
          disabled={busy}
          onChange={(event) => {
            setLocalModelFile(event.target.files?.[0] ?? null)
            sessionRef.current = null
            tensorConstructorRef.current = null
            setDiagnostics('')
          }}
        />
        <span className="block mt-2 text-[10px] text-violet-300/60">{localModelFile ? `Using local model: ${localModelFile.name}` : 'No local model selected — app will try its online model URL.'}</span>
      </label>
      <label className="block rounded-xl border border-dashed border-violet-400/30 bg-black/20 p-4">
        <span className="block text-xs text-violet-200 mb-2">Choose an audio file</span>
        <input
          type="file"
          accept="audio/*,.mp3,.wav,.m4a,.ogg,.flac,.aiff,.aif"
          className="block w-full text-xs text-violet-200 file:mr-3 file:rounded-lg file:border-0 file:bg-violet-700 file:px-3 file:py-2 file:text-xs file:font-semibold file:text-white"
          disabled={busy}
          onChange={(event) => {
            setFile(event.target.files?.[0] ?? null)
            setStems([])
            setDiagnostics('')
            setStatus(event.target.files?.[0] ? 'Ready to separate the full track.' : 'Choose a full track to separate into six stems.')
          }}
        />
        {file && <span className="block mt-2 text-[10px] text-violet-300/60 break-all">{file.name}</span>}
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn btn-primary" disabled={!file || busy} onClick={() => void separate()}>
          {busy ? 'Separating…' : 'Separate full track into 6 stems'}
        </button>
        <p className="text-xs text-violet-300/70" aria-live="polite">{status}</p>
      </div>
      {diagnostics && (
        <details className="rounded-lg border border-violet-400/20 bg-black/25 p-3">
          <summary className="cursor-pointer text-xs font-semibold text-violet-200">Engine diagnostics</summary>
          <pre className="mt-2 whitespace-pre-wrap break-words text-[10px] leading-relaxed text-violet-300/75">{diagnostics}</pre>
        </details>
      )}
      {stems.length > 0 && (
        <div className="grid sm:grid-cols-2 gap-3">
          {stems.map((stem) => (
            <div key={stem.name} className="rounded-xl border border-violet-500/15 bg-black/25 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-violet-100">{stem.name}</span>
                <a className="text-xs text-orange-200 underline underline-offset-2" href={stem.url} download={`${stem.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.wav`}>Download WAV</a>
              </div>
              <audio className="w-full h-9" controls preload="none" src={stem.url} />
            </div>
          ))}
        </div>
      )}
      <p className="text-[10px] leading-relaxed text-violet-300/50">
        Audio and separation stay on your device. If no local model is selected, the first run downloads an approximately 143 MB WebGPU-ready model. Engine diagnostics show WebGPU adapter limits and separate WebGPU/WASM errors to help tune Android compatibility. Longer tracks need additional memory for audio buffers and six exported stems.
      </p>
    </section>
  )
}
