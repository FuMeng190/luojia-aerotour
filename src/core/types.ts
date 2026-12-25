// Public API. The macro map and the independent 3DGS scene use separate units.
export type Vec3 = [number, number, number]
export type LngLat = [number, number]
export interface GeoPoint { lng: number; lat: number }
export type Theme = '樱花经典线' | '民国建筑线'
export interface SceneAnchor {
  id: string
  scenePos: Vec3
  orbitRadius: number
  orbitHeight: number
  lookAtOffset: Vec3
  nearbyGaussians: number
}
export interface InitialView { pos: Vec3; lookAt: Vec3; fov: number }
export interface SceneManifest {
  file: string
  url: string
  format: 'splat'
  gaussianCount: number
  sizeBytes: number
  sha256: string
  cameraUp: Vec3
  bounds: { min: Vec3; max: Vec3; center: Vec3; radius: number }
  initialView: InitialView
  anchors: SceneAnchor[]
  isWHU: boolean
  source: { title: string; repo: string; url: string; revision: string; license: string
    sourceVertices: number; sourceRange: [number, number]; extractSha256: string }
  preprocessing: { inputCount: number; afterCrop: number; groundNormal: Vec3; groundPoint: Vec3
    quantiles: [number, number]; clipMin: Vec3; clipMax: Vec3; inliers: number; tolerance: number
    clipSlopeX: number; scale: number; rotation: [Vec3, Vec3, Vec3]; offset: Vec3 }
}
export interface SampleIndex {
  dataset: string; site: string; isWHU: boolean; isModelInput: boolean; license: string
  images: { file: string; url: string; source: string; width: number; height: number
    sha256: string; bytes: number; camera: string; takenAt: string }[]
}
export interface POI extends SceneAnchor, GeoPoint {
  name: string
  elevation: number
  narration: string
  narrationSeconds: number
  themes: Theme[]
}
export type NoFlyZone = { id: string; name: string; polygon: LngLat[] } & (
  { kind: 'NO_FLY' } | { kind: 'HEIGHT_LIMIT'; maxAltitudeM: number }
)
export interface CampusData {
  schemaVersion: 1
  crs: 'WGS84'
  simulationOnly: true
  attribution: string
  modelSha256: string
  home: GeoPoint & Pick<InitialView, 'pos' | 'lookAt'>
  flightAltitudeM: number
  physicalOrbitRadiusM: number
  pois: POI[]
  noFlyZones: NoFlyZone[]
  fixedOrder: string[]
}
export type MissionPhase = 'CRUISE' | 'ORBIT' | 'CAPTURE' | 'RTH'
export type RouteMode = 'FIXED' | 'CUSTOM'
export interface FlightModel {
  cruiseMps: number; orbitMps: number; captureS: number
  cruiseW: number; orbitW: number; hoverW: number; batteryWh: number
}
export interface Leg {
  from: string | null
  to: string | null
  phase: 'CRUISE' | 'RTH'
  // All geographic path tuples are [east, altitude, south] in metres about home.
  waypoints: Vec3[]
  path: Vec3[]
  distanceM: number
}
export interface Plan {
  mode: RouteMode
  requestedIds: string[]
  order: string[]
  legs: Leg[]
  campus: CampusData
}
export interface CameraFrame {
  t: number
  phase: MissionPhase
  poiId: string | null
  pos: Vec3
  lookAt: Vec3
  pitch: number
  yaw: number
  mapPos: Vec3
}
export interface Telemetry {
  cruiseM: number; orbitM: number; distanceM: number
  cruiseS: number; orbitS: number; captureS: number; durationS: number
  energyWh: number; batteryPct: number; coveragePct: number; campusCoveragePct: number
}
export interface PhotoScore {
  laplacianVariance: number
  sharpness: number
  exposure: number
  composition: number
  total: number
}
