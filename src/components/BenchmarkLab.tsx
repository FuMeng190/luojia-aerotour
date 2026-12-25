import React, { useEffect, useMemo, useRef, useState } from 'react'
import * as echarts from 'echarts'
import { BarChart3, Download, FileSpreadsheet, Image as ImageIcon, Info, X } from 'lucide-react'
import rawSummary from '../../experiments/output/summary.json'
import rawCsv from '../../experiments/output/benchmark_results.csv?raw'
import rawSampleScores from '../../experiments/output/sample_scores.json'
import metricsPngUrl from '../../experiments/output/metrics_comparison.png'
import routePngUrl from '../../experiments/output/route_comparison.png'
import type { PhotoScore, SampleIndex, Telemetry } from '../core'
import type { BenchmarkSummary } from '../types/app'
import { assetUrl } from '../utils/assetUrl'

interface BenchmarkLabProps {
  selectedCount: number
  fixedTelemetry: Telemetry
  customTelemetry: Telemetry
  onClose: () => void
}

type MetricKey = 'distanceM' | 'durationS' | 'energyWh' | 'batteryPct'

const METRIC_META: Record<
  MetricKey,
  { label: string; unit: string; fixedName: string; customName: string }
> = {
  distanceM: { label: '总航程 (m)', unit: 'm', fixedName: '固定全览均值', customName: '定制优化均值' },
  durationS: { label: '总耗时 (s)', unit: 's', fixedName: '固定全览均值', customName: '定制优化均值' },
  energyWh: { label: '总能耗 (Wh)', unit: 'Wh', fixedName: '固定全览均值', customName: '定制优化均值' },
  batteryPct: { label: '电池消耗 (%)', unit: '%', fixedName: '固定全览均值', customName: '定制优化均值' },
}

const summary = rawSummary as unknown as BenchmarkSummary
const sampleScores = rawSampleScores as Record<string, PhotoScore>

export const BenchmarkLab: React.FC<BenchmarkLabProps> = ({
  selectedCount,
  fixedTelemetry,
  customTelemetry,
  onClose,
}) => {
  const [metric, setMetric] = useState<MetricKey>('distanceM')
  const [sampleIndex, setSampleIndex] = useState<SampleIndex | null>(null)
  const [lightboxImg, setLightboxImg] = useState<{ src: string; title: string } | null>(null)
  const chartContainerRef = useRef<HTMLDivElement>(null)
  const chartRef = useRef<echarts.ECharts | null>(null)

  const scales = useMemo(() => ['2', '3', '4', '5', '6'], [])

  useEffect(() => {
    fetch(assetUrl('/sample_aerial/index.json'))
      .then((res) => (res.ok ? res.json() : null))
      .then((data: SampleIndex | null) => {
        if (data) {
          setSampleIndex({
            ...data,
            images: data.images.map((img) => ({ ...img, url: assetUrl(img.url) })),
          })
        }
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    if (!chartContainerRef.current) return
    const chart = echarts.init(chartContainerRef.current, undefined, { renderer: 'canvas' })
    chartRef.current = chart
    const onResize = () => chart.resize()
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('resize', onResize)
      chart.dispose()
      chartRef.current = null
    }
  }, [])

  useEffect(() => {
    const chart = chartRef.current
    if (!chart) return

    const meta = METRIC_META[metric]
    const fixedValues = scales.map((k) => Number(summary.groups[k][metric].fixedMean.toFixed(2)))
    const customValues = scales.map((k) => Number(summary.groups[k][metric].customMean.toFixed(2)))
    const savings = scales.map((k) => Number(summary.groups[k][metric].savingPctMean.toFixed(2)))
    const reorderSavings = scales.map((k) =>
      Number(summary.groups[k][metric].reorderPctMean.toFixed(2)),
    )

    chart.setOption({
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        backgroundColor: '#FCFBF8',
        borderColor: '#D4CBB8',
        textStyle: { color: '#1E2421', fontSize: 12 },
      },
      legend: {
        top: 6,
        textStyle: { color: '#454D49', fontSize: 11 },
      },
      grid: { left: 56, right: 56, top: 48, bottom: 38 },
      xAxis: {
        type: 'category',
        data: scales.map((k) => `${k} 个景点\n(n=${summary.groups[k].n})`),
        axisLine: { lineStyle: { color: '#C9BFA9' } },
        axisLabel: { color: '#454D49', fontSize: 11 },
      },
      yAxis: [
        {
          type: 'value',
          name: meta.unit,
          nameTextStyle: { color: '#5A635E', fontSize: 11 },
          splitLine: { lineStyle: { color: '#EAE3D5' } },
          axisLabel: { color: '#5A635E', fontSize: 11 },
        },
        {
          type: 'value',
          name: '降幅 (%)',
          min: 0,
          max: 55,
          nameTextStyle: { color: '#1B4D3E', fontSize: 11 },
          splitLine: { show: false },
          axisLabel: { color: '#1B4D3E', fontSize: 11, formatter: '{value}%' },
        },
      ],
      series: [
        {
          name: meta.fixedName,
          type: 'bar',
          barMaxWidth: 28,
          itemStyle: { color: '#C2B9A7', borderRadius: [4, 4, 0, 0] },
          data: fixedValues,
        },
        {
          name: meta.customName,
          type: 'bar',
          barMaxWidth: 28,
          itemStyle: { color: '#1B4D3E', borderRadius: [4, 4, 0, 0] },
          data: customValues,
        },
        {
          name: '总体节省率 (%)',
          type: 'line',
          yAxisIndex: 1,
          smooth: true,
          symbol: 'circle',
          symbolSize: 7,
          lineStyle: { color: '#9A7638', width: 2.5 },
          itemStyle: { color: '#9A7638' },
          data: savings,
        },
        {
          name: '纯顺序优化贡献 (%)',
          type: 'line',
          yAxisIndex: 1,
          smooth: true,
          symbol: 'diamond',
          symbolSize: 6,
          lineStyle: { color: '#B84A62', width: 2, type: 'dashed' },
          itemStyle: { color: '#B84A62' },
          data: reorderSavings,
        },
      ],
    })
  }, [metric, scales])

  const handleExportChartPng = () => {
    const chart = chartRef.current
    if (!chart) return
    const url = chart.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: '#FCFBF8' })
    const a = document.createElement('a')
    a.href = url
    a.download = `luojia_benchmark_${metric}.png`
    a.click()
  }

  const handleExportCsv = () => {
    const blob = new Blob([rawCsv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'benchmark_results.csv'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 2000)
  }

  const allStats = summary.groups.all

  return (
    <div className="relative flex h-full w-full flex-col bg-[#F6F3EC]">
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between border-b border-[#DDD5C5] bg-[#FCFBF8] px-6 py-3.5">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-[#1B4D3E]/25 bg-[#E6EFEA] text-[#1B4D3E]">
            <BarChart3 className="h-4 w-4" />
          </div>
          <div>
            <h2 className="font-serif text-base font-bold tracking-wide text-[#1E2421]">
              实验验证与数据分析
            </h2>
            <p className="text-[11px] text-[#5A635E]">
              Codex 6 景点基线实验 · 全量 57 组非空组合（2–6 景点）对比数据（实时规划已扩展至 10 景点）
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleExportChartPng}
            className="flex items-center gap-1.5 rounded-lg border border-[#1B4D3E]/30 bg-[#E6EFEA] px-3 py-1.5 text-xs font-medium text-[#1B4D3E] transition hover:bg-[#1B4D3E] hover:text-[#FCFBF8]"
          >
            <Download className="h-3.5 w-3.5" />
            <span>导出图表 PNG</span>
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="flex items-center gap-1.5 rounded-lg border border-[#D4CBB8] bg-[#FCFBF8] px-3 py-1.5 text-xs font-medium text-[#1E2421] transition hover:bg-[#EBE5D8]"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" />
            <span>导出 CSV</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[#D4CBB8] bg-[#FCFBF8] p-1.5 text-[#5A635E] transition hover:bg-[#EBE5D8] hover:text-[#1E2421]"
            title="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 space-y-6 overflow-y-auto p-6">
        {/* KPI Row */}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          {[
            {
              label: '57组平均航程降低',
              val: `-${allStats.distanceM.savingPctMean.toFixed(2)}%`,
              sub: `${allStats.distanceM.fixedMean.toFixed(0)} → ${allStats.distanceM.customMean.toFixed(0)} m`,
              color: 'text-[#1B4D3E]',
              wrap: 'border-[#DDD5C5] bg-[#FCFBF8]',
            },
            {
              label: '57组平均耗时降低',
              val: `-${allStats.durationS.savingPctMean.toFixed(2)}%`,
              sub: `${allStats.durationS.fixedMean.toFixed(0)} → ${allStats.durationS.customMean.toFixed(0)} s`,
              color: 'text-[#1B4D3E]',
              wrap: 'border-[#DDD5C5] bg-[#FCFBF8]',
            },
            {
              label: '57组平均能耗降低',
              val: `-${allStats.energyWh.savingPctMean.toFixed(2)}%`,
              sub: `${allStats.energyWh.fixedMean.toFixed(1)} → ${allStats.energyWh.customMean.toFixed(1)} Wh`,
              color: 'text-[#B84A62]',
              wrap: 'border-[#DDD5C5] bg-[#FCFBF8]',
            },
            {
              label: '纯顺序优化贡献（同选点）',
              val: `-${allStats.distanceM.reorderPctMean.toFixed(2)}%`,
              sub: '全选6点仍省 6.43%',
              color: 'text-[#9A7638]',
              wrap: 'border-[#DDD5C5] bg-[#FCFBF8]',
            },
            {
              label: `当前勾选 (${selectedCount} 景点)`,
              val: `-${(((fixedTelemetry.distanceM - customTelemetry.distanceM) / fixedTelemetry.distanceM) * 100).toFixed(1)}%`,
              sub: `${customTelemetry.distanceM.toFixed(0)} m / 电量 ${customTelemetry.batteryPct.toFixed(1)}%`,
              color: 'text-[#1B4D3E]',
              wrap: 'border-[#1B4D3E]/35 bg-[#E6EFEA]',
            },
          ].map((card) => (
            <div key={card.label} className={`rounded-xl border px-4 py-3.5 shadow-sm ${card.wrap}`}>
              <div className="text-[10.5px] text-[#5A635E]">{card.label}</div>
              <div className={`mt-1 font-mono text-2xl font-bold tabular-nums ${card.color}`}>
                {card.val}
              </div>
              <div className="mt-0.5 font-mono text-[10px] text-[#848C87] tabular-nums">{card.sub}</div>
            </div>
          ))}
        </div>

        {/* ECharts Card */}
        <section className="rounded-2xl border border-[#DDD5C5] bg-[#FCFBF8] p-5 shadow-sm">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-serif text-sm font-bold text-[#1E2421]">
                固定航线 vs 定制航线 · 景点规模对比（2–6 处）
              </h3>
              <p className="mt-0.5 text-[11px] text-[#5A635E]">
                柱高为绝对均值，折线区分总体节省率与保持选点不变的纯访问顺序优化贡献
              </p>
            </div>
            <div className="flex rounded-full border border-[#DDD5C5] bg-[#F1ECE1] p-0.5">
              {(Object.keys(METRIC_META) as MetricKey[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setMetric(key)}
                  className={`rounded-full px-3 py-1 text-[11px] font-medium transition ${
                    metric === key
                      ? 'bg-[#1B4D3E] text-[#FCFBF8]'
                      : 'text-[#5A635E] hover:text-[#1E2421]'
                  }`}
                >
                  {METRIC_META[key].label}
                </button>
              ))}
            </div>
          </div>
          <div ref={chartContainerRef} className="h-[320px] w-full" />
        </section>

        {/* Paper Figures */}
        <section>
          <div className="mb-3 flex items-center justify-between">
            <h3 className="font-serif text-sm font-bold text-[#1E2421]">
              300 DPI 科研对比附图（experiments/output/）
            </h3>
            <span className="text-[11px] text-[#848C87]">点击放大阅览</span>
          </div>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {[
              { src: metricsPngUrl, title: 'metrics_comparison.png — 多规模指标汇总对比' },
              { src: routePngUrl, title: 'route_comparison.png — 武大航线绕飞与轨迹对比' },
            ].map((fig) => (
              <div
                key={fig.title}
                className="overflow-hidden rounded-xl border border-[#DDD5C5] bg-[#FCFBF8] shadow-sm"
              >
                <div
                  className="cursor-pointer bg-white p-3 transition hover:opacity-95"
                  onClick={() => setLightboxImg(fig)}
                >
                  <img src={fig.src} alt={fig.title} className="h-[260px] w-full object-contain" />
                </div>
                <div className="flex items-center justify-between border-t border-[#EAE3D5] px-4 py-2.5 text-[11px]">
                  <span className="truncate text-[#454D49]">{fig.title}</span>
                  <a
                    href={fig.src}
                    download={fig.title.split(' ')[0]}
                    className="flex shrink-0 items-center gap-1 font-medium text-[#1B4D3E] hover:underline"
                  >
                    <Download className="h-3 w-3" /> 下载
                  </a>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Real Aerial Samples */}
        <section>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ImageIcon className="h-4 w-4 text-[#B84A62]" />
              <h3 className="font-serif text-sm font-bold text-[#1E2421]">
                真实航拍基准样片与质量评分
              </h3>
            </div>
            <div className="flex items-center gap-1.5 rounded-full border border-[#9A7638]/30 bg-[#F5EFE2] px-3 py-1 text-[10.5px] text-[#7A5B25]">
              <Info className="h-3 w-3" />
              <span>Sheffield Cross 数据集（DJI FC300S 原图，用于评分算法校验）</span>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {(sampleIndex?.images ?? []).map((img) => {
              const score = sampleScores[img.file]
              return (
                <div
                  key={img.file}
                  className="overflow-hidden rounded-xl border border-[#DDD5C5] bg-[#FCFBF8] shadow-sm"
                >
                  <div
                    className="relative aspect-[4/3] cursor-pointer overflow-hidden bg-[#1E2421]"
                    onClick={() =>
                      setLightboxImg({ src: img.url, title: `${img.file} · ${img.camera} · ${img.takenAt}` })
                    }
                  >
                    <img
                      src={img.url}
                      alt={img.file}
                      loading="lazy"
                      className="h-full w-full object-cover transition hover:scale-105"
                    />
                    {score && (
                      <div className="absolute right-2 top-2 rounded-md bg-[#FCFBF8]/95 px-1.5 py-0.5 font-mono text-[10.5px] font-bold text-[#1B4D3E] shadow-sm">
                        {score.total.toFixed(1)}
                      </div>
                    )}
                  </div>
                  <div className="space-y-1 p-2.5 text-[10px]">
                    <div className="flex items-center justify-between font-mono font-medium text-[#1E2421]">
                      <span>{img.file}</span>
                      <span className="text-[#848C87]">
                        {img.width}×{img.height}
                      </span>
                    </div>
                    <div className="text-[#5A635E]">{img.camera} · {img.takenAt}</div>
                    {score && (
                      <div className="flex justify-between pt-0.5 font-mono text-[9.5px] text-[#5A635E]">
                        <span>清 {score.sharpness.toFixed(0)}</span>
                        <span>曝 {score.exposure.toFixed(0)}</span>
                        <span>构 {score.composition.toFixed(0)}</span>
                      </div>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </section>
      </div>

      {lightboxImg && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#1E2421]/80 p-6 backdrop-blur-sm"
          onClick={() => setLightboxImg(null)}
        >
          <div
            className="max-w-5xl overflow-hidden rounded-2xl border border-[#DDD5C5] bg-[#FCFBF8] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <img
              src={lightboxImg.src}
              alt={lightboxImg.title}
              className="max-h-[78vh] w-full bg-white object-contain"
            />
            <div className="flex items-center justify-between border-t border-[#EAE3D5] px-5 py-3 text-xs text-[#1E2421]">
              <span>{lightboxImg.title}</span>
              <button
                type="button"
                onClick={() => setLightboxImg(null)}
                className="rounded-lg bg-[#1B4D3E] px-3.5 py-1.5 text-[#FCFBF8] hover:bg-[#143B2F]"
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
