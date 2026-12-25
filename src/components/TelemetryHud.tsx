import React from 'react'
import { Battery, Sun, Moon, Volume2, VolumeX } from 'lucide-react'
import type { CameraFrame, POI } from '../core'
import type { FlightStatus } from '../types/app'

interface TelemetryHudProps {
  frame: CameraFrame | null
  status: FlightStatus
  speedMps: number
  remainingBatteryPct: number
  altitudeAglM: number
  activePoi: POI | null
  narrationText: string | null
  muted: boolean
  onToggleMute: () => void
  isLocalCustom: boolean
  isWHU?: boolean
  sourceTitle: string
  freeFlight: boolean
  qualityMode: 'smooth' | 'sharp'
  onQualityModeChange: (mode: 'smooth' | 'sharp') => void
  isPointCloudEngine: boolean
  isDsmMeshEngine?: boolean
  pointDensity: 'crisp' | 'balanced' | 'dense'
  onPointDensityChange: (d: 'crisp' | 'balanced' | 'dense') => void
  canvasTheme: 'ink' | 'mist'
  onCanvasThemeChange: (t: 'ink' | 'mist') => void
}

const STATUS_META: Record<
  FlightStatus,
  { label: string; cn: string; dot: string; badge: string }
> = {
  STANDBY: {
    label: 'STANDBY',
    cn: '待命',
    dot: 'bg-[#848C87]',
    badge: 'border-[#D4CBB8] bg-[#FCFBF8]/95 text-[#5A635E]',
  },
  CRUISE: {
    label: 'CRUISE',
    cn: '巡航',
    dot: 'bg-[#1B4D3E] animate-status-breathe',
    badge: 'border-[#1B4D3E]/35 bg-[#E6EFEA]/95 text-[#1B4D3E]',
  },
  ORBIT_SHOOT: {
    label: 'ORBIT',
    cn: '环绕讲解',
    dot: 'bg-[#B84A62] animate-status-breathe',
    badge: 'border-[#B84A62]/40 bg-[#F8EAEE]/95 text-[#B84A62]',
  },
  RTH: {
    label: 'RTH',
    cn: '返航',
    dot: 'bg-[#9A7638] animate-status-breathe',
    badge: 'border-[#9A7638]/40 bg-[#F5EFE2]/95 text-[#9A7638]',
  },
  FREE_FLIGHT: {
    label: 'FREE',
    cn: '自由漫游',
    dot: 'bg-[#1B4D3E]',
    badge: 'border-[#1B4D3E]/35 bg-[#E6EFEA]/95 text-[#1B4D3E]',
  },
}

const COMPASS_LABELS: Record<number, string> = {
  0: '北',
  45: '东北',
  90: '东',
  135: '东南',
  180: '南',
  225: '西南',
  270: '西',
  315: '西北',
}

export const TelemetryHud: React.FC<TelemetryHudProps> = ({
  frame,
  status,
  speedMps,
  remainingBatteryPct,
  altitudeAglM,
  activePoi,
  narrationText,
  muted,
  onToggleMute,
  isLocalCustom,
  isWHU = false,
  sourceTitle,
  freeFlight,
  qualityMode,
  onQualityModeChange,
  isPointCloudEngine,
  isDsmMeshEngine = false,
  pointDensity,
  onPointDensityChange,
  canvasTheme,
  onCanvasThemeChange,
}) => {
  const meta = STATUS_META[status]
  const yaw = frame?.yaw ?? 0
  const pitch = frame?.pitch ?? 0
  const clampedBat = Math.max(0, Math.min(100, remainingBatteryPct))

  const roundedYaw = Math.round(yaw / 5) * 5
  const ticks: number[] = []
  for (let offset = -35; offset <= 35; offset += 5) {
    ticks.push(roundedYaw + offset)
  }

  return (
    <div className="pointer-events-none absolute inset-0 z-20 flex flex-col justify-between overflow-hidden">
      {/* Top Row: Museum provenance label, subtle heading ruler, status & battery */}
      <div className="relative flex items-start justify-between gap-3 px-5 pt-4">
        {/* Top-left: Provenance & crisp rendering controls */}
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2 rounded-lg border border-[#D4CBB8] bg-[#FCFBF8]/95 px-3 py-1.5 text-[11px] text-[#1E2421] shadow-sm backdrop-blur-md">
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                isWHU && !isLocalCustom ? 'bg-[#1B4D3E]' : 'bg-[#9A7638]'
              }`}
            />
            <span className="max-w-[260px] truncate font-medium">
              {isLocalCustom
                ? `本地模型 · ${sourceTitle}`
                : isWHU
                  ? `${sourceTitle} · 1:1 实测配准`
                  : `${sourceTitle} · 参考场景`}
            </span>
          </div>

          <div className="pointer-events-auto flex flex-wrap items-center gap-1.5">
            {isDsmMeshEngine ? null : isPointCloudEngine ? (
              <div className="inline-flex items-center rounded-lg border border-[#D4CBB8] bg-[#FCFBF8]/90 p-0.5 text-[10px] shadow-sm backdrop-blur-md">
                <span className="px-1.5 text-[#848C87]">粒径</span>
                {(
                  [
                    ['crisp', '锐利'],
                    ['balanced', '均衡'],
                    ['dense', '密实'],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => onPointDensityChange(k)}
                    className={`rounded-md px-2 py-0.5 transition ${
                      pointDensity === k
                        ? 'bg-[#1B4D3E] font-medium text-[#FCFBF8]'
                        : 'text-[#5A635E] hover:bg-[#EBE5D8]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            ) : (
              <div className="inline-flex items-center rounded-lg border border-[#D4CBB8] bg-[#FCFBF8]/90 p-0.5 text-[10px] shadow-sm backdrop-blur-md">
                <button
                  type="button"
                  onClick={() => onQualityModeChange('smooth')}
                  className={`rounded-md px-2 py-0.5 transition ${
                    qualityMode === 'smooth'
                      ? 'bg-[#1B4D3E] font-medium text-[#FCFBF8]'
                      : 'text-[#5A635E] hover:bg-[#EBE5D8]'
                  }`}
                >
                  流畅
                </button>
                <button
                  type="button"
                  onClick={() => onQualityModeChange('sharp')}
                  className={`rounded-md px-2 py-0.5 transition ${
                    qualityMode === 'sharp'
                      ? 'bg-[#1B4D3E] font-medium text-[#FCFBF8]'
                      : 'text-[#5A635E] hover:bg-[#EBE5D8]'
                  }`}
                >
                  锐利
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={() => onCanvasThemeChange(canvasTheme === 'ink' ? 'mist' : 'ink')}
              className="inline-flex items-center gap-1 rounded-lg border border-[#D4CBB8] bg-[#FCFBF8]/90 px-2 py-1 text-[10px] text-[#5A635E] shadow-sm backdrop-blur-md transition hover:bg-[#EBE5D8] hover:text-[#1E2421]"
              title="切换视口底色（深色 / 浅色）"
            >
              {canvasTheme === 'ink' ? <Sun className="h-3 w-3" /> : <Moon className="h-3 w-3" />}
              <span>{canvasTheme === 'ink' ? '浅色底' : '深色底'}</span>
            </button>
          </div>

          {freeFlight && (
            <div className="inline-flex w-fit items-center rounded-md border border-[#1B4D3E]/25 bg-[#E6EFEA]/95 px-2.5 py-1 text-[10px] font-medium text-[#1B4D3E]">
              自由漫游：拖拽旋转 · 滚轮缩放 · WASD / QE 移动
            </div>
          )}
        </div>

        {/* Center Minimal Heading Scale */}
        <div className="hidden flex-col items-center lg:flex">
          <div className="relative h-8 w-[248px] overflow-hidden rounded-full border border-[#D4CBB8] bg-[#FCFBF8]/90 shadow-sm backdrop-blur-md">
            <div className="absolute inset-0 flex items-center justify-center">
              {ticks.map((deg) => {
                const norm = ((deg % 360) + 360) % 360
                const pxOffset = (deg - yaw) * 2.8
                if (Math.abs(pxOffset) > 112) return null
                const isMajor = norm % 15 === 0
                const cardinal = COMPASS_LABELS[norm]
                return (
                  <div
                    key={deg}
                    className="absolute top-1 flex flex-col items-center"
                    style={{ transform: `translateX(${pxOffset}px)` }}
                  >
                    <span
                      className={`text-[9px] leading-none ${
                        cardinal ? 'font-semibold text-[#1B4D3E]' : 'text-[#848C87] font-mono'
                      }`}
                    >
                      {cardinal ?? (isMajor ? norm.toString().padStart(3, '0') : '')}
                    </span>
                    <span
                      className={`mt-1 w-px ${isMajor ? 'h-2 bg-[#1B4D3E]/70' : 'h-1.5 bg-[#C9BFA9]'}`}
                    />
                  </div>
                )
              })}
            </div>
            <div className="absolute bottom-0 left-1/2 h-2.5 w-0.5 -translate-x-1/2 bg-[#B84A62]" />
          </div>
          <div className="mt-1 rounded-full border border-[#D4CBB8] bg-[#FCFBF8]/95 px-2.5 py-0.5 font-mono text-[10px] font-medium text-[#1E2421] tabular-nums shadow-sm">
            航向 {yaw.toFixed(1).padStart(5, '0')}°
          </div>
        </div>

        {/* Top-right: Status & Battery */}
        <div className="flex flex-col items-end gap-1.5">
          <div
            className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 shadow-sm backdrop-blur-md ${meta.badge}`}
          >
            <span className={`h-2 w-2 rounded-full ${meta.dot}`} />
            <span className="text-xs font-semibold tracking-wide">{meta.cn}</span>
            <span className="font-mono text-[10px] opacity-70">{meta.label}</span>
          </div>

          <div className="flex items-center gap-2 rounded-lg border border-[#D4CBB8] bg-[#FCFBF8]/95 px-2.5 py-1 shadow-sm backdrop-blur-md">
            <Battery
              className={`h-3.5 w-3.5 ${
                clampedBat > 40 ? 'text-[#1B4D3E]' : clampedBat > 20 ? 'text-[#9A7638]' : 'text-[#A64432]'
              }`}
            />
            <div className="h-1.5 w-20 overflow-hidden rounded-full bg-[#E5DEC9]">
              <div
                className={`h-full transition-all duration-300 ${
                  clampedBat > 40 ? 'bg-[#1B4D3E]' : clampedBat > 20 ? 'bg-[#9A7638]' : 'bg-[#A64432]'
                }`}
                style={{ width: `${clampedBat}%` }}
              />
            </div>
            <span className="w-8 text-right font-mono text-[11px] font-medium text-[#1E2421] tabular-nums">
              {clampedBat.toFixed(0)}%
            </span>
          </div>
        </div>
      </div>

      {/* Bottom Row: Editorial Museum Caption Bar & Flight Readout */}
      <div className="relative flex items-end justify-between gap-4 px-5 pb-4">
        {/* Bottom-left: Flight Readout */}
        <div className="grid grid-cols-3 gap-3 rounded-xl border border-[#D4CBB8] bg-[#FCFBF8]/95 px-3.5 py-2 shadow-sm backdrop-blur-md">
          <div>
            <div className="text-[9.5px] text-[#848C87]">航高 AGL</div>
            <div className="font-mono text-sm font-semibold text-[#1E2421] tabular-nums">
              {altitudeAglM.toFixed(1)}
              <span className="ml-0.5 text-[10px] font-normal text-[#848C87]">m</span>
            </div>
          </div>
          <div className="border-l border-[#E3DBC9] pl-3">
            <div className="text-[9.5px] text-[#848C87]">地速 SPD</div>
            <div className="font-mono text-sm font-semibold text-[#1B4D3E] tabular-nums">
              {speedMps.toFixed(1)}
              <span className="ml-0.5 text-[10px] font-normal text-[#848C87]">m/s</span>
            </div>
          </div>
          <div className="border-l border-[#E3DBC9] pl-3">
            <div className="text-[9.5px] text-[#848C87]">俯仰 PITCH</div>
            <div className="font-mono text-sm font-semibold text-[#B84A62] tabular-nums">
              {pitch.toFixed(1)}°
            </div>
          </div>
        </div>

        {/* Center: Editorial Narration Plaque */}
        {narrationText && activePoi && (
          <div className="pointer-events-auto mx-auto flex max-w-[580px] flex-1 items-start gap-3 rounded-xl border border-[#D4CBB8] bg-[#FCFBF8]/95 px-4 py-3 shadow-[0_12px_32px_rgba(30,36,33,0.16)] backdrop-blur-md">
            <div className="mt-1 h-8 w-1 shrink-0 rounded-full bg-[#B84A62]" />
            <div className="min-w-0 flex-1">
              <div className="mb-0.5 flex items-center gap-2">
                <span className="font-serif text-sm font-semibold text-[#1E2421]">
                  {activePoi.name}
                </span>
                <span className="rounded bg-[#F8EAEE] px-1.5 py-0.5 text-[9.5px] font-medium text-[#B84A62]">
                  环绕讲解
                </span>
              </div>
              <p className="text-xs leading-relaxed text-[#454D49]">{narrationText}</p>
            </div>
            <button
              type="button"
              onClick={onToggleMute}
              className={`rounded-lg border p-1.5 transition ${
                muted
                  ? 'border-[#DDD5C5] bg-[#EBE5D8] text-[#848C87] hover:text-[#1E2421]'
                  : 'border-[#1B4D3E]/30 bg-[#E6EFEA] text-[#1B4D3E] hover:bg-[#1B4D3E] hover:text-[#FCFBF8]'
              }`}
              title={muted ? '开启语音讲解' : '静音语音讲解'}
            >
              {muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
            </button>
          </div>
        )}

        {/* Bottom-right: Mute toggle & coords */}
        <div className="flex items-center gap-2">
          {!narrationText && (
            <button
              type="button"
              onClick={onToggleMute}
              className={`pointer-events-auto flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] shadow-sm backdrop-blur-md transition ${
                muted
                  ? 'border-[#D4CBB8] bg-[#FCFBF8]/90 text-[#848C87] hover:text-[#1E2421]'
                  : 'border-[#1B4D3E]/30 bg-[#FCFBF8]/95 text-[#1B4D3E] hover:bg-[#E6EFEA]'
              }`}
              title={muted ? '开启语音导览' : '关闭语音导览'}
            >
              {muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline">{muted ? '已静音' : '语音讲解'}</span>
            </button>
          )}
          <div className="hidden rounded-lg border border-[#D4CBB8] bg-[#FCFBF8]/90 px-2.5 py-1.5 font-mono text-[10px] text-[#5A635E] tabular-nums shadow-sm backdrop-blur-md xl:block">
            {frame
              ? `X ${frame.pos[0].toFixed(2)} · Y ${frame.pos[1].toFixed(2)} · Z ${frame.pos[2].toFixed(2)}`
              : '--'}
          </div>
        </div>
      </div>
    </div>
  )
}
