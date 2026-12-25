import { evaluatePhoto } from '../core'
import type { PhotoScore } from '../core'

export interface CaptureResult {
  dataUrl: string
  score: PhotoScore
  width: number
  height: number
}

const EVAL_MAX_WIDTH = 960

/**
 * Capture the current WebGL canvas into a JPEG data URL and compute
 * heuristic sharpness / exposure / composition scores via evaluatePhoto.
 */
export function captureCanvasPhoto(sourceCanvas: HTMLCanvasElement): CaptureResult {
  const srcW = sourceCanvas.width || 1280
  const srcH = sourceCanvas.height || 720

  // Export crisp JPEG for album display
  const dataUrl = sourceCanvas.toDataURL('image/jpeg', 0.9)

  // Scale down to <= 960px wide for fast ImageData evaluation
  const scale = Math.min(1, EVAL_MAX_WIDTH / Math.max(1, srcW))
  const evalW = Math.max(16, Math.round(srcW * scale))
  const evalH = Math.max(16, Math.round(srcH * scale))

  const offscreen = document.createElement('canvas')
  offscreen.width = evalW
  offscreen.height = evalH
  const ctx = offscreen.getContext('2d', { willReadFrequently: true })
  if (!ctx) {
    return {
      dataUrl,
      score: { laplacianVariance: 0, sharpness: 0, exposure: 0, composition: 0, total: 0 },
      width: srcW,
      height: srcH,
    }
  }
  ctx.drawImage(sourceCanvas, 0, 0, evalW, evalH)
  const imageData = ctx.getImageData(0, 0, evalW, evalH)
  const score = evaluatePhoto(imageData)

  return { dataUrl, score, width: srcW, height: srcH }
}

export function getScoreTier(total: number): {
  label: string
  colorClass: string
  bgClass: string
  borderClass: string
} {
  if (total >= 80) {
    return {
      label: '大片级',
      colorClass: 'text-emerald-300',
      bgClass: 'bg-emerald-500/20',
      borderClass: 'border-emerald-400/40',
    }
  }
  if (total >= 65) {
    return {
      label: '优质',
      colorClass: 'text-sky-300',
      bgClass: 'bg-sky-500/20',
      borderClass: 'border-sky-400/40',
    }
  }
  if (total >= 50) {
    return {
      label: '良好',
      colorClass: 'text-amber-300',
      bgClass: 'bg-amber-500/20',
      borderClass: 'border-amber-400/40',
    }
  }
  return {
    label: '待优化',
    colorClass: 'text-rose-300',
    bgClass: 'bg-rose-500/20',
    borderClass: 'border-rose-400/40',
  }
}
