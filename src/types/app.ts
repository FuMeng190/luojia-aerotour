import type { GeoPoint, PhotoScore, Vec3 } from '../core'

export type PresetId = 'sakura' | 'historic' | 'fixed' | 'custom'
export type ViewportMode = '3dgs' | 'map'
export type DrawerTab = 'none' | 'album' | 'benchmark'
export type FlightStatus = 'STANDBY' | 'CRUISE' | 'ORBIT_SHOOT' | 'RTH' | 'FREE_FLIGHT'

export interface CapturedPhoto {
  id: string
  dataUrl: string
  poiId: string | null
  poiName: string
  mode: 'auto' | 'manual'
  capturedAt: string
  scenePos: Vec3
  geo: GeoPoint
  altitudeAglM: number
  pitch: number
  yaw: number
  score: PhotoScore
}

export interface DsmMeshMeta {
  id: string
  e0: number
  e1: number
  n0: number
  n1: number
  originE: number
  originN: number
  originZ: number
  worldScale: number
  gridW: number
  gridH: number
  texW: number
  texH: number
  heightUrl: string
  textureUrl: string
  buildingsUrl?: string
  fillRatio: number
  zMinM: number
  zMaxM: number
}

export interface BuildingFootprint {
  id: string
  e: number
  n: number
  baseY: number
  height: number
  heightM: number
  ring: [number, number][]
}

export interface ModelMeta {
  id?: string
  dataset?: 'whu_real' | 'nju_demo'
  name: string
  url: string
  format: 'splat' | 'ply' | 'ksplat' | 'dsm_mesh' | 'rmesh' | 'glb'
  gaussianCount: number | null
  isLocalCustom: boolean
  isWHU: boolean
  sourceTitle: string
  cameraUp: Vec3
  initialView: {
    pos: Vec3
    lookAt: Vec3
    fov: number
  }
  useCustomInitialView?: boolean
}

export interface SceneCatalogItem {
  id: string
  dataset?: 'whu_real' | 'nju_demo'
  isWHU?: boolean
  label: string
  shortLabel: string
  description: string
  url: string
  format: 'splat' | 'ply' | 'ksplat' | 'dsm_mesh' | 'rmesh' | 'glb'
  gaussianCount: number
  sizeMB: number
  cameraUp: Vec3
  initialView: {
    pos: Vec3
    lookAt: Vec3
    fov: number
  }
  recommendedPoiIds: string[]
  isDefault?: boolean
}

export interface BenchmarkGroupStats {
  n: number
  distanceM: MetricStats
  durationS: MetricStats
  energyWh: MetricStats
  batteryPct: MetricStats
}

export interface MetricStats {
  fixedMean: number
  customMean: number
  customMin: number
  customMax: number
  retainedMean: number
  savingPctMean: number
  reorderPctMean: number
}

export interface BenchmarkSummary {
  groups: Record<string, BenchmarkGroupStats>
  model: {
    cruiseMps: number
    orbitMps: number
    captureS: number
    cruiseW: number
    orbitW: number
    hoverW: number
    batteryWh: number
  }
  example: string
  figures: {
    route: { size: [number, number]; dpi: [number, number]; sha256: string }
    metrics: { size: [number, number]; dpi: [number, number]; sha256: string }
  }
}
