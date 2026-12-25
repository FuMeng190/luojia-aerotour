import rawWhuReal from '../../data/whu_pois_real.json'
import rawNjuExtended from '../../data/whu_pois_extended.json'
import type { CameraFrame, CampusData, MissionPhase, POI, Theme, Vec3 } from '../core'
import type { FlightStatus, PresetId } from '../types/app'
import { assetUrl } from './assetUrl'

export const whuRealCampusData = rawWhuReal as unknown as CampusData
export const njuDemoCampusData = rawNjuExtended as unknown as CampusData
export const campusData = whuRealCampusData

export const poiById = new Map<string, POI>(whuRealCampusData.pois.map((p) => [p.id, p]))

export function getPresetIds(preset: PresetId, campus: CampusData = whuRealCampusData): string[] {
  if (preset === 'sakura') {
    return campus.pois
      .filter((p) => p.themes.includes('樱花经典线' as Theme))
      .map((p) => p.id)
  }
  if (preset === 'historic') {
    return campus.pois
      .filter((p) => p.themes.includes('民国建筑线' as Theme))
      .map((p) => p.id)
  }
  return campus.fixedOrder.slice()
}

export function detectPreset(selectedIds: string[], campus: CampusData = whuRealCampusData): PresetId {
  const key = [...new Set(selectedIds)].sort().join('|')
  const sakura = getPresetIds('sakura', campus).sort().join('|')
  const historic = getPresetIds('historic', campus).sort().join('|')
  const all = campus.fixedOrder.slice().sort().join('|')
  if (key === all) return 'fixed'
  if (key === sakura) return 'sakura'
  if (key === historic) return 'historic'
  return 'custom'
}

export function phaseToStatus(
  phase: MissionPhase | null,
  freeFlight: boolean,
  isPlaying: boolean,
  currentTime: number,
): FlightStatus {
  if (freeFlight) return 'FREE_FLIGHT'
  if (!isPlaying && currentTime <= 0.001) return 'STANDBY'
  if (phase === 'ORBIT' || phase === 'CAPTURE') return 'ORBIT_SHOOT'
  if (phase === 'RTH') return 'RTH'
  return 'CRUISE'
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

function lerpVec3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]
}

function lerpAngleDeg(a: number, b: number, t: number): number {
  let diff = ((b - a + 540) % 360) - 180
  if (diff < -180) diff += 360
  return (a + diff * t + 360) % 360
}

/**
 * Sample a CameraFrame by timestamp t (seconds) with linear interpolation and
 * shortest-arc yaw interpolation across 0°/360° per docs/SPEC.md.
 */
export function sampleFrameAt(frames: CameraFrame[], t: number): CameraFrame {
  if (frames.length === 0) {
    throw new Error('轨迹帧为空')
  }
  if (t <= frames[0].t || frames.length === 1) return frames[0]
  const last = frames[frames.length - 1]
  if (t >= last.t) return last

  // Binary search for bracketing frames
  let lo = 0
  let hi = frames.length - 1
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1
    if (frames[mid].t <= t) lo = mid
    else hi = mid
  }
  const a = frames[lo]
  const b = frames[hi]
  const span = b.t - a.t
  const u = span > 1e-9 ? Math.max(0, Math.min(1, (t - a.t) / span)) : 0

  return {
    t,
    phase: a.phase,
    poiId: a.poiId,
    pos: lerpVec3(a.pos, b.pos, u),
    lookAt: lerpVec3(a.lookAt, b.lookAt, u),
    pitch: lerp(a.pitch, b.pitch, u),
    yaw: lerpAngleDeg(a.yaw, b.yaw, u),
    mapPos: lerpVec3(a.mapPos, b.mapPos, u),
  }
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  const m = Math.floor(s / 60)
  const rem = s % 60
  return `${m}分${rem.toString().padStart(2, '0')}秒`
}

export function formatMMSS(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  const m = Math.floor(s / 60)
  const rem = s % 60
  return `${m.toString().padStart(2, '0')}:${rem.toString().padStart(2, '0')}`
}

let activeAudio: HTMLAudioElement | null = null

export function stopNarration(): void {
  if (activeAudio) {
    try {
      activeAudio.pause()
      activeAudio.currentTime = 0
    } catch {
      // Ignore audio stop errors
    }
    activeAudio = null
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel()
    } catch {
      // Ignore synthesis cancel errors in restricted browsers
    }
  }
}

function speakWithBrowserFallback(text: string): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return
  try {
    const synth = window.speechSynthesis
    synth.cancel()
    const utter = new SpeechSynthesisUtterance(text)
    utter.lang = 'zh-CN'
    utter.rate = 0.96
    utter.pitch = 1.02
    const voices = synth.getVoices()
    const preferred =
      voices.find(
        (v) =>
          v.lang.toLowerCase().startsWith('zh') &&
          /xiaoxiao|xiaoyi|yunxi|huihui|yaoyao|ting|meijia|female|女/i.test(v.name),
      ) ?? voices.find((v) => v.lang.toLowerCase().startsWith('zh'))
    if (preferred) utter.voice = preferred
    synth.speak(utter)
  } catch {
    // Graceful degradation if speechSynthesis is unavailable
  }
}

export function speakNarration(text: string, muted: boolean, poiId?: string): void {
  stopNarration()
  if (muted || typeof window === 'undefined') return
  if (poiId) {
    const audio = new Audio(assetUrl(`/audio/narration/${poiId}.mp3`))
    audio.preload = 'auto'
    audio.volume = 0.95
    activeAudio = audio
    audio.addEventListener('ended', () => {
      if (activeAudio === audio) activeAudio = null
    })
    audio.play().catch(() => {
      // Fall back to browser speechSynthesis if audio fails to load or autoplay is blocked
      if (activeAudio === audio) activeAudio = null
      speakWithBrowserFallback(text)
    })
    return
  }
  speakWithBrowserFallback(text)
}

export function computeSavingPct(fixedVal: number, customVal: number): number {
  if (fixedVal <= 0) return 0
  return ((fixedVal - customVal) / fixedVal) * 100
}
