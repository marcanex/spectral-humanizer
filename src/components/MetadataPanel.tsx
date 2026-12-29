import { useEffect, useMemo, useState } from 'react'
import { parseBlob } from 'music-metadata'
import exifr from 'exifr'

type MetadataRow = { label: string; value: string }
type AudioReport = {
  tags: MetadataRow[]
  technical: MetadataRow[]
  native: MetadataRow[]
  warnings: string[]
}
type ImageReport = MetadataRow[]

function displayValue(value: unknown): string {
  if (value == null) return ''
  if (value instanceof Date) return value.toISOString()
  if (Array.isArray(value)) return value.map(displayValue).filter(Boolean).join(', ')
  if (ArrayBuffer.isView(value)) return `[binary data · ${value.byteLength} bytes]`
  if (value instanceof ArrayBuffer) return `[binary data · ${value.byteLength} bytes]`
  if (typeof value === 'object') {
    if ('text' in value && typeof value.text === 'string') return value.text
    if ('value' in value) return displayValue(value.value)
    if ('data' in value) {
      const data = value.data
      if (data instanceof Uint8Array || ArrayBuffer.isView(data)) {
        const format = 'format' in value ? String(value.format) : 'embedded image'
        return `${format} · ${data.byteLength} bytes`
      }
    }
    return JSON.stringify(value)
  }
  return String(value)
}

function rowsFromObject(value: Record<string, unknown>, omitEmpty = true): MetadataRow[] {
  return Object.entries(value)
    .map(([label, item]) => ({ label, value: displayValue(item) }))
    .filter((row) => !omitEmpty || row.value.length > 0)
    .sort((a, b) => a.label.localeCompare(b.label))
}

function saveJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  globalThis.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function MetadataRows({ rows }: { rows: MetadataRow[] }) {
  if (!rows.length) return <p className="text-xs text-violet-300/45">No embedded values found.</p>
  return (
    <dl className="grid sm:grid-cols-2 gap-x-5 gap-y-2">
      {rows.map((row) => (
        <div key={row.label} className="min-w-0 border-b border-violet-500/10 pb-1.5">
          <dt className="text-[10px] uppercase tracking-wider text-violet-300/50">{row.label}</dt>
          <dd className="text-xs text-violet-100/90 break-words mt-0.5">{row.value}</dd>
        </div>
      ))}
    </dl>
  )
}

export function MetadataPanel({ audioFile }: { audioFile: File | null }) {
  const [manualAudioFile, setManualAudioFile] = useState<File | null>(null)
  const selectedAudioFile = audioFile ?? manualAudioFile
  const [audioReport, setAudioReport] = useState<AudioReport | null>(null)
  const [audioStatus, setAudioStatus] = useState<'idle' | 'loading' | 'ready' | 'empty' | 'error'>('idle')
  const [audioError, setAudioError] = useState('')
  const [imageFile, setImageFile] = useState<File | null>(null)
  const [imageRows, setImageRows] = useState<ImageReport>([])
  const [imageStatus, setImageStatus] = useState<'idle' | 'loading' | 'ready' | 'empty' | 'error'>('idle')
  const [imageError, setImageError] = useState('')

  useEffect(() => {
    let cancelled = false
    if (!selectedAudioFile) {
      setAudioReport(null)
      setAudioStatus('idle')
      setAudioError('')
      return
    }

    setAudioStatus('loading')
    setAudioError('')
    void (async () => {
      try {
        const parsed = await parseBlob(selectedAudioFile)
        const common = parsed.common as unknown as Record<string, unknown>
        const format = parsed.format as unknown as Record<string, unknown>
        const tags = rowsFromObject(common)
        const technical = rowsFromObject({
          container: format.container,
          codec: format.codec,
          codecProfile: format.codecProfile,
          durationSeconds: format.duration,
          bitrateBitsPerSecond: format.bitrate,
          sampleRateHz: format.sampleRate,
          bitsPerSample: format.bitsPerSample,
          numberOfChannels: format.numberOfChannels,
          channelMode: format.channelMode,
          lossless: format.lossless,
          tool: format.tool,
        })
        const native: MetadataRow[] = Object.entries(parsed.native)
          .flatMap(([formatName, values]) =>
            values.map((tag) => ({
              label: formatName + ' · ' + tag.id,
              value: displayValue(tag.value),
            })),
          )
          .filter((row) => row.value.length > 0)
        const report: AudioReport = {
          tags,
          technical,
          native,
          warnings: parsed.quality.warnings.map((warning) => displayValue(warning)),
        }
        if (cancelled) return
        setAudioReport(report)
        setAudioStatus(tags.length || technical.length || native.length ? 'ready' : 'empty')
      } catch (error) {
        if (cancelled) return
        setAudioError(error instanceof Error ? error.message : 'Metadata parser could not read this file.')
        setAudioStatus('error')
      }
    })()

    return () => { cancelled = true }
  }, [selectedAudioFile])

  useEffect(() => {
    let cancelled = false
    if (!imageFile) {
      setImageRows([])
      setImageStatus('idle')
      setImageError('')
      return
    }

    setImageStatus('loading')
    setImageError('')
    void (async () => {
      try {
        const parsed = await exifr.parse(imageFile, true) as Record<string, unknown> | undefined
        if (cancelled) return
        const rows = parsed ? rowsFromObject(parsed) : []
        setImageRows(rows)
        setImageStatus(rows.length ? 'ready' : 'empty')
      } catch (error) {
        if (cancelled) return
        setImageError(error instanceof Error ? error.message : 'No readable EXIF/XMP metadata was found.')
        setImageStatus('error')
      }
    })()

    return () => { cancelled = true }
  }, [imageFile])

  const audioExport = useMemo(() => audioReport ? {
    filename: selectedAudioFile?.name ?? '',
    fileSizeBytes: selectedAudioFile?.size ?? 0,
    mimeType: selectedAudioFile?.type ?? '',
    ...audioReport,
  } : null, [selectedAudioFile, audioReport])

  return (
    <section className="panel p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-display text-lg text-violet-50">Metadata lab</h3>
          <p className="text-[10px] text-violet-300/55 mt-0.5">
            Embedded audio tags, technical properties, native fields &amp; image EXIF
          </p>
        </div>
        {audioExport && (
          <button
            type="button"
            className="btn btn-ghost !text-xs"
            onClick={() => saveJson('spectral-audio-metadata.json', audioExport)}
          >
            Export audio JSON
          </button>
        )}
      </div>

      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-sm font-semibold text-orange-200">Loaded audio file</h4>
          <span className="text-[10px] text-violet-300/50">
            {audioStatus === 'loading' ? 'Reading tags…' : selectedAudioFile?.name ?? 'No audio selected'}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="btn btn-ghost !text-xs cursor-pointer">
            Choose audio file
            <input
              type="file"
              accept="audio/*,.mp3,.wav,.m4a,.ogg,.opus,.flac,.aiff,.aif,.ape,.wma,.dsf,.dff,.mka,.webm"
              className="sr-only"
              onChange={(event) => {
                setManualAudioFile(event.target.files?.[0] ?? null)
                event.target.value = ''
              }}
            />
          </label>
          <span className="text-[10px] text-violet-300/45">Metadata-only inspection also works for files the browser cannot play.</span>
        </div>
        {audioError && <p className="text-xs text-rose-300 break-words">{audioError}</p>}
        {audioStatus === 'empty' && <p className="text-xs text-violet-300/55">No embedded tags were detected. The file may still contain valid audio.</p>}
        {audioReport && (
          <div className="space-y-4">
            <div>
              <p className="text-[10px] uppercase tracking-wider text-violet-300/55 mb-2">Common tags</p>
              <MetadataRows rows={audioReport.tags} />
            </div>
            <div>
              <p className="text-[10px] uppercase tracking-wider text-violet-300/55 mb-2">Technical properties</p>
              <MetadataRows rows={audioReport.technical} />
            </div>
            {audioReport.native.length > 0 && (
              <details className="rounded-lg border border-violet-500/15 bg-black/20 p-3">
                <summary className="cursor-pointer text-xs text-violet-200">Native format tags ({audioReport.native.length})</summary>
                <div className="mt-3"><MetadataRows rows={audioReport.native} /></div>
              </details>
            )}
            {audioReport.warnings.length > 0 && (
              <p className="text-[10px] text-amber-200/70">
                Parser notes: {audioReport.warnings.join(' · ')}
              </p>
            )}
          </div>
        )}
      </div>

      <div className="border-t border-violet-500/15 pt-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-semibold text-orange-200">Image EXIF / XMP reader</h4>
            <p className="text-[10px] text-violet-300/50">JPEG, TIFF, HEIC, AVIF and supported PNG metadata</p>
          </div>
          <label className="btn btn-ghost !text-xs cursor-pointer">
            Choose image
            <input
              type="file"
              accept="image/jpeg,image/tiff,image/heic,image/avif,image/png,.jpg,.jpeg,.tif,.tiff,.heic,.avif,.png"
              className="sr-only"
              onChange={(event) => {
                setImageFile(event.target.files?.[0] ?? null)
                event.target.value = ''
              }}
            />
          </label>
        </div>
        {imageFile && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-violet-100 break-all">{imageFile.name}</span>
            {imageStatus === 'ready' && (
              <button
                type="button"
                className="btn btn-ghost !text-xs"
                onClick={() => saveJson('spectral-image-exif.json', { filename: imageFile.name, metadata: imageRows })}
              >
                Export EXIF JSON
              </button>
            )}
          </div>
        )}
        {imageStatus === 'loading' && <p className="text-xs text-violet-300/55">Reading image metadata…</p>}
        {imageError && <p className="text-xs text-rose-300 break-words">{imageError}</p>}
        {imageStatus === 'empty' && <p className="text-xs text-violet-300/55">No supported EXIF/XMP fields were found in this image.</p>}
        {imageRows.length > 0 && <MetadataRows rows={imageRows} />}
        <p className="text-[10px] leading-relaxed text-amber-200/65">
          Privacy: photo metadata can contain GPS coordinates, device identifiers and capture timestamps. Review exported metadata before sharing. Parsing happens locally in this browser.
        </p>
      </div>
    </section>
  )
}
