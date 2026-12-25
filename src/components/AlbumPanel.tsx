import React, { useState } from 'react'
import JSZip from 'jszip'
import { Camera, Download, FolderArchive, MapPin, Trash2, X } from 'lucide-react'
import type { CapturedPhoto } from '../types/app'
import { getScoreTier } from '../utils/capture'

interface AlbumPanelProps {
  photos: CapturedPhoto[]
  onDeletePhoto: (id: string) => void
  onClearAll: () => void
  onClose: () => void
}

function downloadDataUrl(dataUrl: string, filename: string) {
  const link = document.createElement('a')
  link.href = dataUrl
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
}

function getEditorialTier(total: number) {
  const base = getScoreTier(total)
  if (total >= 80) return { ...base, badge: 'bg-[#E6EFEA] text-[#1B4D3E] border-[#1B4D3E]/30' }
  if (total >= 65) return { ...base, badge: 'bg-[#F5EFE2] text-[#9A7638] border-[#9A7638]/35' }
  if (total >= 50) return { ...base, badge: 'bg-[#F8EAEE] text-[#B84A62] border-[#B84A62]/30' }
  return { ...base, badge: 'bg-[#F2EFE8] text-[#5A635E] border-[#D4CBB8]' }
}

export const AlbumPanel: React.FC<AlbumPanelProps> = ({
  photos,
  onDeletePhoto,
  onClearAll,
  onClose,
}) => {
  const [preview, setPreview] = useState<CapturedPhoto | null>(null)
  const [exporting, setExporting] = useState(false)

  const handleExportZip = async () => {
    if (photos.length === 0 || exporting) return
    setExporting(true)
    try {
      const zip = new JSZip()
      const manifest = photos.map((p, idx) => {
        const safeName = `${String(idx + 1).padStart(2, '0')}_${p.poiId ?? 'free'}_${p.mode}.jpg`
        const base64 = p.dataUrl.split(',')[1] ?? ''
        zip.file(`photos/${safeName}`, base64, { base64: true })
        return {
          file: `photos/${safeName}`,
          poiName: p.poiName,
          mode: p.mode,
          capturedAt: p.capturedAt,
          geo: p.geo,
          scenePos: p.scenePos,
          altitudeAglM: p.altitudeAglM,
          pitch: p.pitch,
          yaw: p.yaw,
          score: p.score,
        }
      })
      zip.file('manifest_exif_scores.json', JSON.stringify(manifest, null, 2))
      const blob = await zip.generateAsync({ type: 'blob' })
      const url = URL.createObjectURL(blob)
      downloadDataUrl(url, `luojia_aerotour_album_${Date.now()}.zip`)
      setTimeout(() => URL.revokeObjectURL(url), 3000)
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="relative flex h-full w-full flex-col bg-[#F6F3EC]">
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between border-b border-[#DDD5C5] bg-[#FCFBF8] px-6 py-3.5">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-[#B84A62]/30 bg-[#F8EAEE] text-[#B84A62]">
            <Camera className="h-4 w-4" />
          </div>
          <div>
            <h2 className="font-serif text-base font-bold tracking-wide text-[#1E2421]">
              珞珈航拍影集
            </h2>
            <p className="text-[11px] text-[#5A635E]">
              自动环绕与手动留影 · 经 evaluatePhoto 实时计算清晰度、曝光与构图评分
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {photos.length > 0 && (
            <>
              <button
                type="button"
                onClick={handleExportZip}
                disabled={exporting}
                className="flex items-center gap-1.5 rounded-lg bg-[#1B4D3E] px-3.5 py-1.5 text-xs font-medium text-[#FCFBF8] transition hover:bg-[#143B2F] disabled:opacity-50"
              >
                <FolderArchive className="h-3.5 w-3.5" />
                <span>{exporting ? '正在打包…' : `打包导出 ZIP (${photos.length})`}</span>
              </button>
              <button
                type="button"
                onClick={onClearAll}
                className="flex items-center gap-1 rounded-lg border border-[#D4CBB8] bg-[#FCFBF8] px-2.5 py-1.5 text-xs text-[#5A635E] transition hover:border-[#A64432]/50 hover:text-[#A64432]"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>清空</span>
              </button>
            </>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[#D4CBB8] bg-[#FCFBF8] p-1.5 text-[#5A635E] transition hover:bg-[#EBE5D8] hover:text-[#1E2421]"
            title="关闭影集"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-6">
        {photos.length === 0 ? (
          <div className="flex h-full min-h-[320px] flex-col items-center justify-center rounded-2xl border border-dashed border-[#D4CBB8] bg-[#FCFBF8] text-center">
            <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#F8EAEE] text-[#B84A62]">
              <Camera className="h-7 w-7" />
            </div>
            <h3 className="font-serif text-base font-semibold text-[#1E2421]">影集尚无留影</h3>
            <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-[#5A635E]">
              点击左侧「开始自动巡航」后，无人机抵达地标环绕拍摄将自动收录作品；也可随时点击「拍摄留影」定格任意机位。
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {photos.map((photo, idx) => {
              const tier = getEditorialTier(photo.score.total)
              return (
                <div
                  key={photo.id}
                  className="group flex flex-col overflow-hidden rounded-xl border border-[#DDD5C5] bg-[#FCFBF8] shadow-[0_6px_20px_rgba(30,36,33,0.06)] transition hover:border-[#B84A62]/50"
                >
                  <div
                    className="relative aspect-[16/10] cursor-pointer overflow-hidden bg-[#1E2421]"
                    onClick={() => setPreview(photo)}
                  >
                    <img
                      src={photo.dataUrl}
                      alt={photo.poiName}
                      className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                    />
                    <div className="absolute left-2.5 top-2.5">
                      <span
                        className={`rounded-md px-2 py-0.5 text-[10px] font-medium backdrop-blur-md ${
                          photo.mode === 'auto'
                            ? 'bg-[#B84A62]/90 text-[#FCFBF8]'
                            : 'bg-[#1B4D3E]/90 text-[#FCFBF8]'
                        }`}
                      >
                        {photo.mode === 'auto' ? '自动出片' : '手动留影'}
                      </span>
                    </div>
                    <div className="absolute right-2.5 top-2.5 rounded-md bg-[#FCFBF8]/95 px-2 py-0.5 font-mono text-xs font-bold text-[#1E2421] tabular-nums shadow-sm">
                      {photo.score.total.toFixed(1)}
                    </div>
                  </div>

                  <div className="flex flex-1 flex-col gap-2.5 p-3.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-serif text-sm font-semibold text-[#1E2421]">
                          {photo.poiName}
                        </div>
                        <div className="mt-0.5 font-mono text-[10px] text-[#848C87] tabular-nums">
                          {new Date(photo.capturedAt).toLocaleTimeString('zh-CN', { hour12: false })}
                        </div>
                      </div>
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${tier.badge}`}
                      >
                        {tier.label}
                      </span>
                    </div>

                    <div className="space-y-1.5 text-[10.5px]">
                      {[
                        { label: '清晰度', value: photo.score.sharpness, color: 'bg-[#1B4D3E]' },
                        { label: '曝光度', value: photo.score.exposure, color: 'bg-[#9A7638]' },
                        { label: '构图分', value: photo.score.composition, color: 'bg-[#B84A62]' },
                      ].map((row) => (
                        <div key={row.label} className="flex items-center gap-2">
                          <span className="w-10 text-[#5A635E]">{row.label}</span>
                          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#EBE5D8]">
                            <div
                              className={`h-full rounded-full ${row.color}`}
                              style={{ width: `${Math.max(0, Math.min(100, row.value))}%` }}
                            />
                          </div>
                          <span className="w-7 text-right font-mono text-[#1E2421] tabular-nums">
                            {row.value.toFixed(0)}
                          </span>
                        </div>
                      ))}
                    </div>

                    <div className="flex flex-wrap gap-1 font-mono text-[9.5px] text-[#5A635E]">
                      <span className="inline-flex items-center gap-0.5 rounded bg-[#F1ECE1] px-1.5 py-0.5">
                        <MapPin className="h-2.5 w-2.5 text-[#1B4D3E]" />
                        {photo.geo.lat.toFixed(4)}, {photo.geo.lng.toFixed(4)}
                      </span>
                      <span className="rounded bg-[#F1ECE1] px-1.5 py-0.5">
                        AGL {photo.altitudeAglM.toFixed(1)}m
                      </span>
                      <span className="rounded bg-[#F1ECE1] px-1.5 py-0.5">
                        P {photo.pitch.toFixed(1)}° / Y {photo.yaw.toFixed(0)}°
                      </span>
                    </div>

                    <div className="mt-auto flex items-center gap-2 border-t border-[#EAE3D5] pt-2.5">
                      <button
                        type="button"
                        onClick={() =>
                          downloadDataUrl(
                            photo.dataUrl,
                            `luojia_${idx + 1}_${photo.poiId ?? 'free'}.jpg`,
                          )
                        }
                        className="flex flex-1 items-center justify-center gap-1 rounded-md border border-[#1B4D3E]/30 bg-[#E6EFEA] py-1.5 text-[11px] font-medium text-[#1B4D3E] transition hover:bg-[#1B4D3E] hover:text-[#FCFBF8]"
                      >
                        <Download className="h-3 w-3" />
                        <span>下载原图</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeletePhoto(photo.id)}
                        className="rounded-md border border-[#DDD5C5] p-1.5 text-[#848C87] transition hover:border-[#A64432]/50 hover:text-[#A64432]"
                        title="删除"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {preview && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#1E2421]/80 p-6 backdrop-blur-sm"
          onClick={() => setPreview(null)}
        >
          <div
            className="relative max-w-4xl overflow-hidden rounded-2xl border border-[#DDD5C5] bg-[#FCFBF8] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <img
              src={preview.dataUrl}
              alt={preview.poiName}
              className="max-h-[72vh] w-full bg-[#161C19] object-contain"
            />
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
              <div>
                <div className="font-serif text-base font-bold text-[#1E2421]">{preview.poiName}</div>
                <div className="font-mono text-[11px] text-[#5A635E] tabular-nums">
                  综合 {preview.score.total.toFixed(1)} · 清晰度 {preview.score.sharpness.toFixed(1)} · 曝光 {preview.score.exposure.toFixed(1)} · 构图 {preview.score.composition.toFixed(1)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPreview(null)}
                className="rounded-lg bg-[#1B4D3E] px-3.5 py-1.5 text-xs font-medium text-[#FCFBF8] hover:bg-[#143B2F]"
              >
                关闭预览
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
