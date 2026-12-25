import React from 'react'
import {
  BatteryCharging,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Compass,
  Navigation,
  Pause,
  Play,
  RotateCcw,
  Route,
  TrendingDown,
} from 'lucide-react'
import type { CampusData, Plan, Telemetry } from '../core'
import type { PresetId } from '../types/app'
import { computeSavingPct, formatDuration, formatMMSS } from '../utils/campus'

interface MissionPanelProps {
  collapsed: boolean
  onToggleCollapse: () => void
  campus: CampusData
  preset: PresetId
  onSelectPreset: (preset: PresetId) => void
  selectedIds: string[]
  onTogglePoi: (id: string) => void
  customPlan: Plan
  fixedTelemetry: Telemetry
  customTelemetry: Telemetry
  isPlaying: boolean
  onTogglePlay: () => void
  onReset: () => void
  speed: number
  onSpeedChange: (speed: number) => void
  freeFlight: boolean
  onToggleFreeFlight: () => void
  onManualCapture: () => void
  currentTime: number
  totalDuration: number
  onSeek: (t: number) => void
  activePoiId: string | null
  modelReady: boolean
}

const PRESETS: { id: PresetId; label: string; desc: string }[] = [
  { id: 'sakura', label: '樱花经典线', desc: '春樱地标' },
  { id: 'historic', label: '民国建筑线', desc: '百年文脉' },
  { id: 'fixed', label: '全览基准线', desc: '十景全巡' },
  { id: 'custom', label: '自由定制', desc: '按需组合' },
]

const SPEEDS = [1, 2, 4, 8]

export const MissionPanel: React.FC<MissionPanelProps> = React.memo(({
  collapsed,
  onToggleCollapse,
  campus,
  preset,
  onSelectPreset,
  selectedIds,
  onTogglePoi,
  customPlan,
  fixedTelemetry,
  customTelemetry,
  isPlaying,
  onTogglePlay,
  onReset,
  speed,
  onSpeedChange,
  freeFlight,
  onToggleFreeFlight,
  onManualCapture,
  currentTime,
  totalDuration,
  onSeek,
  activePoiId,
  modelReady,
}) => {
  const distSavingPct = computeSavingPct(fixedTelemetry.distanceM, customTelemetry.distanceM)
  const timeSavingPct = computeSavingPct(fixedTelemetry.durationS, customTelemetry.durationS)
  const energySavingPct = computeSavingPct(fixedTelemetry.energyWh, customTelemetry.energyWh)

  const orderIndex = new Map<string, number>()
  customPlan.order.forEach((id, idx) => orderIndex.set(id, idx + 1))

  if (collapsed) {
    return (
      <div className="relative z-30 flex h-full shrink-0 flex-col items-center border-r border-[#DDD5C5] bg-[#FCFBF8] px-1.5 py-3">
        <button
          type="button"
          onClick={onToggleCollapse}
          className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#DDD5C5] bg-[#F6F3EC] text-[#1B4D3E] transition hover:bg-[#E6EFEA]"
          title="展开航线目录"
        >
          <ChevronRight className="h-4 w-4" />
        </button>
        <div className="mt-4 flex flex-col gap-2.5">
          <button
            type="button"
            onClick={onTogglePlay}
            className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#1B4D3E] text-[#FCFBF8] shadow-sm transition hover:bg-[#143B2F]"
            title={isPlaying ? '暂停' : '开始巡航'}
          >
            {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={onManualCapture}
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-[#B84A62]/40 bg-[#F8EAEE] text-[#B84A62] transition hover:bg-[#F2DCE2]"
            title="拍摄留影"
          >
            <Camera className="h-4 w-4" />
          </button>
        </div>
        <div className="mt-auto [writing-mode:vertical-rl] text-[10px] tracking-[0.22em] text-[#848C87]">
          航线目录
        </div>
      </div>
    )
  }

  return (
    <aside className="relative z-30 flex h-full w-[300px] shrink-0 flex-col border-r border-[#DDD5C5] bg-[#FCFBF8]">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-[#E8E1D3] px-4 py-2.5">
        <div className="flex items-center gap-2">
          <Route className="h-4 w-4 text-[#1B4D3E]" />
          <span className="font-serif text-[13px] font-semibold tracking-wide text-[#1E2421]">
            航线导览规划
          </span>
        </div>
        <button
          type="button"
          onClick={onToggleCollapse}
          className="rounded-md p-1 text-[#848C87] transition hover:bg-[#F1ECE1] hover:text-[#1E2421]"
          title="收起栏"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 space-y-3.5 overflow-y-auto px-3.5 py-3">
        {/* Preset Routes */}
        <section>
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-[11px] font-medium text-[#5A635E]">主题游线</span>
            <span className="text-[10px] text-[#9A7638]">智能优化排序</span>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {PRESETS.map((item) => {
              const active = preset === item.id
              const isSakura = item.id === 'sakura'
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectPreset(item.id)}
                  className={`flex flex-col items-start rounded-lg border px-2.5 py-1.5 text-left transition ${
                    active
                      ? isSakura
                        ? 'border-[#B84A62]/50 bg-[#F8EAEE] text-[#8E3247]'
                        : 'border-[#1B4D3E]/50 bg-[#E6EFEA] text-[#143B2F]'
                      : 'border-[#E3DBC9] bg-[#F6F3EC]/70 text-[#454D49] hover:border-[#C9BFA9] hover:bg-[#EFEADF]'
                  }`}
                >
                  <span className="text-[11.5px] font-semibold leading-tight">{item.label}</span>
                  <span className="mt-0.5 text-[10px] opacity-75">{item.desc}</span>
                </button>
              )
            })}
          </div>
        </section>

        {/* Landmark Selection */}
        <section>
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-[11px] font-medium text-[#5A635E]">
              珞珈地标（勾选即时重算）
            </span>
            <span className="font-mono text-[10px] text-[#5A635E] tabular-nums">
              已选 <b className="text-[#B84A62]">{selectedIds.length}</b>/{campus.pois.length}
            </span>
          </div>
          <div className="space-y-1">
            {campus.pois.map((poi) => {
              const checked = selectedIds.includes(poi.id)
              const visitIdx = orderIndex.get(poi.id)
              const isActive = activePoiId === poi.id
              const disableUncheck = checked && selectedIds.length <= 1
              return (
                <button
                  key={poi.id}
                  type="button"
                  disabled={disableUncheck}
                  onClick={() => onTogglePoi(poi.id)}
                  className={`flex w-full items-center gap-2.5 rounded-lg border px-2.5 py-1.5 text-left transition ${
                    isActive
                      ? 'border-[#B84A62] bg-[#F8EAEE]'
                      : checked
                        ? 'border-[#1B4D3E]/30 bg-[#F0F5F2] hover:border-[#1B4D3E]/55'
                        : 'border-[#EAE3D5] bg-transparent opacity-75 hover:bg-[#F6F3EC] hover:opacity-100'
                  } ${disableUncheck ? 'cursor-not-allowed' : ''}`}
                >
                  <span
                    className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition ${
                      checked
                        ? 'border-[#1B4D3E] bg-[#1B4D3E] text-[#FCFBF8]'
                        : 'border-[#C9BFA9] bg-[#FCFBF8] text-transparent'
                    }`}
                  >
                    <Check className="h-2.5 w-2.5" strokeWidth={3} />
                  </span>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="truncate text-xs font-medium text-[#1E2421]">
                        {poi.name}
                      </span>
                      {visitIdx !== undefined && (
                        <span className="shrink-0 rounded bg-[#F8EAEE] px-1 py-0 font-mono text-[9px] font-semibold text-[#B84A62] tabular-nums">
                          {visitIdx}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5">
                      {poi.themes.map((t) => (
                        <span
                          key={t}
                          className={`rounded px-1 py-0 text-[9px] ${
                            t === '樱花经典线'
                              ? 'bg-[#F8EAEE] text-[#B84A62]'
                              : 'bg-[#F5EFE2] text-[#9A7638]'
                          }`}
                        >
                          {t === '樱花经典线' ? '樱花' : '民国'}
                        </span>
                      ))}
                      <span className="font-mono text-[9px] text-[#848C87] tabular-nums">
                        {poi.elevation.toFixed(0)}m
                      </span>
                    </div>
                  </div>
                </button>
              )
            })}
          </div>
          <div className="mt-2 rounded-lg border border-[#E5DEC9] bg-[#F6F3EC] px-2.5 py-1.5 text-[10px] leading-relaxed text-[#5A635E]">
            <span className="font-medium text-[#1B4D3E]">巡航顺序：</span>
            {customPlan.order
              .map((id) => campus.pois.find((p) => p.id === id)?.name ?? id)
              .join(' → ')}
          </div>
        </section>

        {/* Efficiency Summary Card */}
        <section className="rounded-xl border border-[#DDD5C5] bg-[#F6F3EC] p-3">
          <div className="mb-2 flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <TrendingDown className="h-3.5 w-3.5 text-[#1B4D3E]" />
              <span className="text-[11px] font-semibold text-[#1E2421]">
                较全览基准效能对比
              </span>
            </div>
            <span className="rounded-full bg-[#E6EFEA] px-2 py-0.5 font-mono text-[9.5px] font-medium text-[#1B4D3E]">
              覆盖 {customTelemetry.coveragePct.toFixed(0)}%
            </span>
          </div>

          <div className="mb-2.5 flex items-baseline justify-between rounded-lg border border-[#1B4D3E]/20 bg-[#FCFBF8] px-3 py-2">
            <div>
              <div className="text-[10px] text-[#5A635E]">航程节省</div>
              <div className="font-mono text-xl font-bold leading-tight text-[#1B4D3E] tabular-nums">
                -{distSavingPct.toFixed(1)}%
              </div>
            </div>
            <div className="text-right font-mono text-[10px] text-[#5A635E] tabular-nums">
              <div>
                当前 <b className="text-[#1E2421]">{customTelemetry.distanceM.toFixed(0)} m</b>
              </div>
              <div className="text-[#848C87]">
                全览 {fixedTelemetry.distanceM.toFixed(0)} m
              </div>
            </div>
          </div>

          <div className="space-y-2 text-[10.5px]">
            <div>
              <div className="mb-1 flex items-center justify-between text-[#5A635E]">
                <span className="flex items-center gap-1">
                  <Clock className="h-3 w-3 text-[#1B4D3E]" /> 预计耗时
                </span>
                <span className="font-mono tabular-nums">
                  <b className="text-[#1E2421]">{formatDuration(customTelemetry.durationS)}</b>
                  <span className="ml-1 text-[#1B4D3E]">(-{timeSavingPct.toFixed(1)}%)</span>
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#E2DAC8]">
                <div
                  className="h-full rounded-full bg-[#1B4D3E] transition-all duration-300"
                  style={{
                    width: `${Math.min(100, (customTelemetry.durationS / fixedTelemetry.durationS) * 100)}%`,
                  }}
                />
              </div>
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between text-[#5A635E]">
                <span className="flex items-center gap-1">
                  <BatteryCharging className="h-3 w-3 text-[#B84A62]" /> 预计能耗
                </span>
                <span className="font-mono tabular-nums">
                  <b className="text-[#1E2421]">{customTelemetry.batteryPct.toFixed(1)}%</b>
                  <span className="ml-1 text-[#848C87]">
                    ({customTelemetry.energyWh.toFixed(1)}Wh)
                  </span>
                  <span className="ml-1 text-[#B84A62]">(-{energySavingPct.toFixed(1)}%)</span>
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#E2DAC8]">
                <div
                  className="h-full rounded-full bg-[#B84A62] transition-all duration-300"
                  style={{
                    width: `${Math.min(100, (customTelemetry.energyWh / fixedTelemetry.energyWh) * 100)}%`,
                  }}
                />
              </div>
            </div>
          </div>
        </section>

        {/* Playback Scrubber */}
        <section className="rounded-lg border border-[#E5DEC9] bg-[#F6F3EC] px-2.5 py-2">
          <div className="mb-1 flex items-center justify-between font-mono text-[10px] tabular-nums">
            <span className="text-[#5A635E]">巡航进度</span>
            <span className="text-[#1B4D3E]">
              {formatMMSS(currentTime)} / {formatMMSS(totalDuration)}
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={Math.max(1, totalDuration)}
            step={0.1}
            value={Math.min(currentTime, totalDuration)}
            onChange={(e) => onSeek(Number(e.target.value))}
            className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-[#D8D0C0] accent-[#1B4D3E]"
          />
          <div className="mt-2 flex items-center justify-between">
            <span className="text-[10px] text-[#848C87]">倍速</span>
            <div className="flex gap-1">
              {SPEEDS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => onSpeedChange(s)}
                  className={`rounded px-2 py-0.5 font-mono text-[10px] font-medium transition ${
                    speed === s
                      ? 'bg-[#1B4D3E] text-[#FCFBF8]'
                      : 'bg-[#EBE5D8] text-[#5A635E] hover:bg-[#DDD5C5]'
                  }`}
                >
                  {s}x
                </button>
              ))}
            </div>
          </div>
        </section>
      </div>

      {/* Action Footer */}
      <div className="space-y-2 border-t border-[#E3DBC9] bg-[#F8F5EE] p-3">
        <div className="flex gap-2">
          <button
            type="button"
            disabled={!modelReady}
            onClick={onTogglePlay}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg py-2.5 text-xs font-semibold transition ${
              isPlaying
                ? 'border border-[#9A7638] bg-[#F5EFE2] text-[#7A5B25] hover:bg-[#ECE2CE]'
                : 'bg-[#1B4D3E] text-[#FCFBF8] shadow-sm hover:bg-[#143B2F]'
            } disabled:cursor-not-allowed disabled:opacity-45`}
          >
            {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            <span>{isPlaying ? '暂停自动巡航' : '开始自动巡航'}</span>
          </button>
          <button
            type="button"
            onClick={onReset}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[#D4CBB8] bg-[#FCFBF8] text-[#5A635E] transition hover:border-[#1B4D3E]/50 hover:text-[#1B4D3E]"
            title="重置航线与视角"
          >
            <RotateCcw className="h-4 w-4" />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={onToggleFreeFlight}
            className={`flex items-center justify-center gap-1.5 rounded-lg border py-2 text-[11px] font-medium transition ${
              freeFlight
                ? 'border-[#1B4D3E] bg-[#E6EFEA] text-[#1B4D3E]'
                : 'border-[#D4CBB8] bg-[#FCFBF8] text-[#454D49] hover:border-[#1B4D3E]/40 hover:text-[#1B4D3E]'
            }`}
          >
            {freeFlight ? <Compass className="h-3.5 w-3.5" /> : <Navigation className="h-3.5 w-3.5" />}
            <span>{freeFlight ? '退出自由漫游' : '自由漫游'}</span>
          </button>

          <button
            type="button"
            onClick={onManualCapture}
            className="flex items-center justify-center gap-1.5 rounded-lg border border-[#B84A62]/40 bg-[#F8EAEE] py-2 text-[11px] font-medium text-[#B84A62] transition hover:border-[#B84A62]/70 hover:bg-[#F2DCE2]"
          >
            <Camera className="h-3.5 w-3.5" />
            <span>拍摄留影</span>
          </button>
        </div>
      </div>
    </aside>
  )
})
MissionPanel.displayName = 'MissionPanel'
