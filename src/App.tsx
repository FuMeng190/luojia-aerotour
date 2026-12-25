import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  computeTelemetry,
  DEFAULT_FLIGHT,
  generateTrajectory,
  planCustom,
  planFixed,
} from './core'
import type { CameraFrame } from './core'
import type {
  CapturedPhoto,
  DrawerTab,
  ModelMeta,
  PresetId,
  SceneCatalogItem,
  ViewportMode,
} from './types/app'
import {
  detectPreset,
  getPresetIds,
  njuDemoCampusData,
  stopNarration,
  whuRealCampusData,
} from './utils/campus'
import { HeaderBar } from './components/HeaderBar'
import { MissionPanel } from './components/MissionPanel'
import { SplatViewport, type SplatViewportHandle } from './components/SplatViewport'
import { MacroMapView } from './components/MacroMapView'
import { AlbumPanel } from './components/AlbumPanel'
import { BenchmarkLab } from './components/BenchmarkLab'
import { assetUrl } from './utils/assetUrl'

const FALLBACK_MODEL: ModelMeta = {
  id: 'whu_blender_full',
  dataset: 'whu_real',
  name: 'whu_campus_blender_full.glb',
  url: '/models/whu_campus_blender_full.glb',
  format: 'glb',
  gaussianCount: 432537,
  isLocalCustom: false,
  isWHU: true,
  sourceTitle: '珞珈十景全景 · 三维实景漫游',
  cameraUp: [0, 1, 0],
  initialView: {
    pos: [4.6, 31.6, 28.8],
    lookAt: [0.3, 0.54, -0.5],
    fov: 49,
  },
  useCustomInitialView: true,
}

const DEFAULT_SELECTED = ['gate', 'wanlin', 'library', 'admin', 'lingbo']

export default function App() {
  const splatRef = useRef<SplatViewportHandle>(null)
  const currentTimeRef = useRef(0)
  const customBlobUrlRef = useRef<string | null>(null)

  const [viewportMode, setViewportMode] = useState<ViewportMode>('3dgs')
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('none')
  const [panelCollapsed, setPanelCollapsed] = useState(false)

  const [selectedIds, setSelectedIds] = useState<string[]>(DEFAULT_SELECTED)
  const [preset, setPreset] = useState<PresetId>(() => detectPreset(DEFAULT_SELECTED))

  const [isPlaying, setIsPlaying] = useState(false)
  const [speed, setSpeed] = useState(2)
  const [freeFlight, setFreeFlight] = useState(false)
  const [muted, setMuted] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [currentFrame, setCurrentFrame] = useState<CameraFrame | null>(null)
  const [seekSignal, setSeekSignal] = useState({ time: 0, seq: 0 })

  const [modelMeta, setModelMeta] = useState<ModelMeta>(FALLBACK_MODEL)
  const [scenesCatalog, setScenesCatalog] = useState<SceneCatalogItem[]>([])
  const [activeSceneId, setActiveSceneId] = useState<string>('whu_blender_full')
  const [modelReady, setModelReady] = useState(false)
  const [fps, setFps] = useState(0)
  const [photos, setPhotos] = useState<CapturedPhoto[]>([])
  const [manifestError, setManifestError] = useState<string | null>(null)

  // Switch campus coordinate anchors cleanly between real WHU (1:1 georeferenced) and NJU reference 3DGS
  const activeCampus = useMemo(
    () => (modelMeta.dataset === 'nju_demo' ? njuDemoCampusData : whuRealCampusData),
    [modelMeta.dataset],
  )

  const sabEnabled = useMemo(
    () =>
      typeof window !== 'undefined' &&
      Boolean(window.crossOriginIsolated) &&
      typeof SharedArrayBuffer !== 'undefined',
    [],
  )

  // Fetch multi-scene / LOD catalog and verify Codex base manifest SHA-256
  useEffect(() => {
    let active = true
    Promise.all([
      fetch(assetUrl('/models/manifest.json')).then((res) => (res.ok ? res.json() : null)),
      fetch(assetUrl('/models/scenes_catalog.json')).then((res) => (res.ok ? res.json() : null)),
    ])
      .then(([manifest, catalog]: [{ sha256?: string } | null, SceneCatalogItem[] | null]) => {
        if (!active) return
        if (manifest?.sha256 && manifest.sha256 !== njuDemoCampusData.modelSha256) {
          setManifestError('警告：基础参考模型清单 SHA-256 与 whu_pois_extended.json 不一致，请核对版本。')
        }
        if (Array.isArray(catalog) && catalog.length > 0) {
          setScenesCatalog(catalog)
          const def = catalog.find((c) => c.isDefault) ?? catalog[0]
          setActiveSceneId(def.id)
          const isWhuScene = Boolean(def.isWHU ?? def.dataset === 'whu_real')
          setModelMeta({
            id: def.id,
            dataset: def.dataset ?? (isWhuScene ? 'whu_real' : 'nju_demo'),
            name: def.url.split('/').pop() ?? def.id,
            url: def.url,
            format: def.format,
            gaussianCount: def.gaussianCount,
            isLocalCustom: false,
            isWHU: isWhuScene,
            sourceTitle: def.label,
            cameraUp: def.cameraUp,
            initialView: def.initialView,
            useCustomInitialView:
              def.format === 'glb' ||
              def.format === 'rmesh' ||
              !['whu_campus_real', 'campus_250k', 'campus_600k'].includes(def.id),
          })
        }
      })
      .catch(() => {
        // Fallback real WHU metadata already loaded
      })

    return () => {
      active = false
      if (customBlobUrlRef.current) {
        URL.revokeObjectURL(customBlobUrlRef.current)
        customBlobUrlRef.current = null
      }
    }
  }, [])

  // Real-time route planning via Codex core algorithms
  const fixedPlan = useMemo(() => planFixed(activeCampus, selectedIds), [activeCampus, selectedIds])
  const customPlan = useMemo(() => planCustom(activeCampus, selectedIds), [activeCampus, selectedIds])
  const fixedTelemetry = useMemo(() => computeTelemetry(fixedPlan, DEFAULT_FLIGHT), [fixedPlan])
  const customTelemetry = useMemo(() => computeTelemetry(customPlan, DEFAULT_FLIGHT), [customPlan])
  const trajectory = useMemo(
    () => generateTrajectory(customPlan, 30, DEFAULT_FLIGHT),
    [customPlan],
  )

  // Reset playback clock smoothly when route changes
  const resetPlayback = useCallback((pause = true) => {
    if (pause) setIsPlaying(false)
    currentTimeRef.current = 0
    setCurrentTime(0)
    setSeekSignal((prev) => ({ time: 0, seq: prev.seq + 1 }))
    stopNarration()
  }, [])

  const handleSelectPreset = useCallback(
    (nextPreset: PresetId) => {
      setPreset(nextPreset)
      if (nextPreset === 'custom') return
      const ids = getPresetIds(nextPreset)
      setSelectedIds(ids)
      resetPlayback(true)
    },
    [modelMeta.format, modelMeta.url, resetPlayback],
  )

  const handleTogglePoi = useCallback(
    (id: string) => {
      setSelectedIds((prev) => {
        const exists = prev.includes(id)
        if (exists && prev.length <= 1) return prev
        const next = exists ? prev.filter((item) => item !== id) : [...prev, id]
        setPreset(detectPreset(next))
        return next
      })
      resetPlayback(true)
    },
    [modelMeta.format, modelMeta.url, resetPlayback],
  )

  const handleTogglePlay = useCallback(() => {
    if (freeFlight) {
      setFreeFlight(false)
    }
    if (currentTimeRef.current >= customTelemetry.durationS - 0.1) {
      currentTimeRef.current = 0
      setCurrentTime(0)
      setSeekSignal((prev) => ({ time: 0, seq: prev.seq + 1 }))
    }
    setIsPlaying((p) => {
      if (p) stopNarration()
      return !p
    })
  }, [freeFlight, customTelemetry.durationS])

  const handleReset = useCallback(() => {
    resetPlayback(true)
    setFreeFlight(false)
    splatRef.current?.resetView()
  }, [resetPlayback])

  const handleSeek = useCallback((t: number) => {
    currentTimeRef.current = t
    setCurrentTime(t)
    setSeekSignal((prev) => ({ time: t, seq: prev.seq + 1 }))
  }, [])

  const handleToggleFreeFlight = useCallback(() => {
    setFreeFlight((prev) => {
      const next = !prev
      if (next) {
        setIsPlaying(false)
        stopNarration()
      }
      return next
    })
  }, [])

  const handleManualCapture = useCallback(() => {
    if (viewportMode !== '3dgs' || drawerTab !== 'none') {
      setViewportMode('3dgs')
      setDrawerTab('none')
      window.setTimeout(() => splatRef.current?.manualCapture(), 180)
      return
    }
    splatRef.current?.manualCapture()
  }, [viewportMode, drawerTab])

  const handlePhotoCaptured = useCallback((photo: CapturedPhoto) => {
    setPhotos((prev) => [photo, ...prev])
  }, [])

  const handleDeletePhoto = useCallback((id: string) => {
    setPhotos((prev) => prev.filter((p) => p.id !== id))
  }, [])

  const handleClearPhotos = useCallback(() => {
    setPhotos([])
  }, [])

  const handleSelectScene = useCallback(
    (item: SceneCatalogItem) => {
      if (customBlobUrlRef.current) {
        URL.revokeObjectURL(customBlobUrlRef.current)
        customBlobUrlRef.current = null
      }
      const sameScene = item.url === modelMeta.url && item.format === modelMeta.format
      setActiveSceneId(item.id)
      if (!sameScene) setModelReady(false)
      setIsPlaying(false)
      setFreeFlight(false)
      setViewportMode('3dgs')
      setDrawerTab('none')
      resetPlayback(true)
      const isWhuScene = Boolean(item.isWHU ?? item.dataset === 'whu_real')
      const isSubZone =
        item.format === 'glb' ||
        item.format === 'rmesh' ||
        !['whu_campus_real', 'campus_250k', 'campus_600k'].includes(item.id)
      const nextCampus = isWhuScene ? whuRealCampusData : njuDemoCampusData
      if (isSubZone && item.recommendedPoiIds.length > 0) {
        setSelectedIds(item.recommendedPoiIds)
        setPreset(detectPreset(item.recommendedPoiIds, nextCampus))
      }
      setModelMeta({
        id: item.id,
        dataset: item.dataset ?? (isWhuScene ? 'whu_real' : 'nju_demo'),
        name: item.url.split('/').pop() ?? item.id,
        url: item.url,
        format: item.format,
        gaussianCount: item.gaussianCount,
        isLocalCustom: false,
        isWHU: isWhuScene,
        sourceTitle: item.label,
        cameraUp: item.cameraUp,
        initialView: item.initialView,
        useCustomInitialView: isSubZone,
      })
    },
    [modelMeta.format, modelMeta.url, resetPlayback],
  )

  const handleImportModel = useCallback(
    (file: File) => {
      const ext = file.name.split('.').pop()?.toLowerCase()
      const format: ModelMeta['format'] =
        ext === 'ply' ? 'ply' : ext === 'ksplat' ? 'ksplat' : 'splat'
      if (customBlobUrlRef.current) {
        URL.revokeObjectURL(customBlobUrlRef.current)
      }
      const url = URL.createObjectURL(file)
      customBlobUrlRef.current = url
      setModelReady(false)
      setIsPlaying(false)
      setViewportMode('3dgs')
      setDrawerTab('none')
      setModelMeta((prev) => ({
        ...prev,
        name: file.name,
        url,
        format,
        gaussianCount: format === 'splat' ? Math.floor(file.size / 32) : null,
        isLocalCustom: true,
        sourceTitle: file.name,
      }))
    },
    [],
  )

  const handleModelLoaded = useCallback((count: number | null) => {
    setModelReady(true)
    if (count && count > 0) {
      setModelMeta((prev) => ({ ...prev, gaussianCount: count }))
    }
  }, [])

  const handleTelemetryTick = useCallback((time: number, frame: CameraFrame) => {
    setCurrentTime(time)
    setCurrentFrame(frame)
  }, [])

  const handleMissionComplete = useCallback(() => {
    setIsPlaying(false)
  }, [])

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#F6F3EC] text-[#1E2421]">
      <HeaderBar
        viewportMode={viewportMode}
        onViewportModeChange={setViewportMode}
        drawerTab={drawerTab}
        onDrawerTabChange={setDrawerTab}
        albumCount={photos.length}
        modelMeta={modelMeta}
        scenesCatalog={scenesCatalog}
        activeSceneId={activeSceneId}
        onSelectScene={handleSelectScene}
        fps={fps}
        sabEnabled={sabEnabled}
        onImportModel={handleImportModel}
      />

      {manifestError && (
        <div className="shrink-0 border-b border-amber-500/40 bg-amber-950/70 px-4 py-1 text-center text-[11px] text-amber-200">
          {manifestError}
        </div>
      )}

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* Left Mission Planning Panel */}
        <MissionPanel
          collapsed={panelCollapsed}
          onToggleCollapse={() => setPanelCollapsed((c) => !c)}
          campus={activeCampus}
          preset={preset}
          onSelectPreset={handleSelectPreset}
          selectedIds={selectedIds}
          onTogglePoi={handleTogglePoi}
          customPlan={customPlan}
          fixedTelemetry={fixedTelemetry}
          customTelemetry={customTelemetry}
          isPlaying={isPlaying}
          onTogglePlay={handleTogglePlay}
          onReset={handleReset}
          speed={speed}
          onSpeedChange={setSpeed}
          freeFlight={freeFlight}
          onToggleFreeFlight={handleToggleFreeFlight}
          onManualCapture={handleManualCapture}
          currentTime={currentTime}
          totalDuration={customTelemetry.durationS}
          onSeek={handleSeek}
          activePoiId={currentFrame?.poiId ?? null}
          modelReady={modelReady}
        />

        {/* Central Main Viewport Container */}
        <main className="relative min-w-0 flex-1 overflow-hidden bg-[#161C19]">
          {/* Keep SplatViewport mounted so switching modes doesn't reload 600k Gaussians */}
          <div
            className={`absolute inset-0 ${
              viewportMode === '3dgs' ? 'visible opacity-100' : 'invisible opacity-0 pointer-events-none'
            }`}
          >
            <SplatViewport
              ref={splatRef}
              campus={activeCampus}
              modelMeta={modelMeta}
              trajectory={trajectory}
              selectedIds={selectedIds}
              isPlaying={isPlaying}
              speed={speed}
              freeFlight={freeFlight}
              currentTimeRef={currentTimeRef}
              totalDuration={customTelemetry.durationS}
              muted={muted}
              onToggleMute={() => setMuted((m) => !m)}
              onPhotoCaptured={handlePhotoCaptured}
              onModelLoaded={handleModelLoaded}
              onFpsUpdate={setFps}
              onTelemetryTick={handleTelemetryTick}
              onMissionComplete={handleMissionComplete}
              seekSignal={seekSignal}
              totalBatteryCostPct={customTelemetry.batteryPct}
              cruiseMps={DEFAULT_FLIGHT.cruiseMps}
              orbitMps={DEFAULT_FLIGHT.orbitMps}
            />
          </div>

          {/* Mode B: Macro Airspace & Route Comparison Map */}
          {viewportMode === 'map' && (
            <div className="absolute inset-0 z-10">
              <MacroMapView
                campus={activeCampus}
                fixedPlan={fixedPlan}
                customPlan={customPlan}
                fixedTelemetry={fixedTelemetry}
                customTelemetry={customTelemetry}
                currentFrame={currentFrame}
                activePoiId={currentFrame?.poiId ?? null}
                isWHU={modelMeta.isWHU}
                onSwitchTo3DGS={() => setViewportMode('3dgs')}
                onSelectPoi={(id) => {
                  const poi = activeCampus.pois.find((p) => p.id === id)
                  if (poi) {
                    setViewportMode('3dgs')
                    setFreeFlight(true)
                    setIsPlaying(false)
                    window.setTimeout(() => splatRef.current?.focusPoi(poi), 120)
                  }
                }}
              />
            </div>
          )}

          {/* Drawer / Overlay: Album */}
          {drawerTab === 'album' && (
            <div className="absolute inset-0 z-30">
              <AlbumPanel
                photos={photos}
                onDeletePhoto={handleDeletePhoto}
                onClearAll={handleClearPhotos}
                onClose={() => setDrawerTab('none')}
              />
            </div>
          )}

          {/* Drawer / Overlay: Benchmark Lab */}
          {drawerTab === 'benchmark' && (
            <div className="absolute inset-0 z-30">
              <BenchmarkLab
                selectedCount={selectedIds.length}
                fixedTelemetry={fixedTelemetry}
                customTelemetry={customTelemetry}
                onClose={() => setDrawerTab('none')}
              />
            </div>
          )}
        </main>
      </div>
    </div>
  )
}
