import React, { useEffect, useImperativeHandle, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { DropInViewer, LogLevel, SceneFormat, SceneRevealMode } from '@mkkellogg/gaussian-splats-3d'
import { AlertTriangle, Loader2 } from 'lucide-react'
import { toGeo } from '../core'
import type { CameraFrame, CampusData, MissionPhase, POI, Vec3 } from '../core'
import type { BuildingFootprint, CapturedPhoto, DsmMeshMeta, FlightStatus, ModelMeta } from '../types/app'
import { phaseToStatus, sampleFrameAt, speakNarration, stopNarration } from '../utils/campus'
import { captureCanvasPhoto } from '../utils/capture'
import { assetUrl } from '../utils/assetUrl'
import { TelemetryHud } from './TelemetryHud'

export interface SplatViewportHandle {
  manualCapture: () => void
  focusPoi: (poi: POI) => void
  resetView: () => void
}

interface SplatViewportProps {
  campus: CampusData
  modelMeta: ModelMeta
  trajectory: CameraFrame[]
  selectedIds: string[]
  isPlaying: boolean
  speed: number
  freeFlight: boolean
  currentTimeRef: React.MutableRefObject<number>
  totalDuration: number
  muted: boolean
  onToggleMute: () => void
  onPhotoCaptured: (photo: CapturedPhoto) => void
  onModelLoaded: (gaussianCount: number | null) => void
  onFpsUpdate: (fps: number) => void
  onTelemetryTick: (time: number, frame: CameraFrame) => void
  onMissionComplete: () => void
  seekSignal: { time: number; seq: number }
  totalBatteryCostPct: number
  cruiseMps: number
  orbitMps: number
}

function resolveFormat(format: ModelMeta['format']) {
  if (format === 'ply') return SceneFormat.Ply
  if (format === 'ksplat') return SceneFormat.KSplat
  return SceneFormat.Splat
}

function computeDistance3(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

const POINT_VERTEX_SHADER = `
  attribute float aRadius;
  attribute vec3 aColor;
  varying vec3 vColor;
  uniform float uProjScale;
  uniform float uSizeMult;
  uniform float uMinPx;
  uniform float uMaxPx;
  uniform float uContrast;

  void main() {
    // Gentle tonal lift for crisp architectural readability without washing out highlights
    vec3 c = pow(max(aColor, 0.0), vec3(0.95));
    c = clamp((c - 0.5) * uContrast + 0.52, 0.0, 1.0);
    vColor = c;

    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    float dist = max(0.35, -mvPosition.z);
    float px = (aRadius * 2.0 * uSizeMult * uProjScale) / dist;
    gl_PointSize = clamp(px, uMinPx, uMaxPx);
    gl_Position = projectionMatrix * mvPosition;
  }
`

const POINT_FRAGMENT_SHADER = `
  varying vec3 vColor;

  void main() {
    vec2 uv = gl_PointCoord - vec2(0.5);
    float d = length(uv);
    if (d > 0.5) discard;
    // Crisp antialiased solid disc instead of blurry Gaussian haze
    float alpha = 1.0 - smoothstep(0.42, 0.50, d);
    if (alpha < 0.25) discard;
    // Subtle micro-shading so dense roofs retain depth definition
    float rim = 1.0 - 0.08 * smoothstep(0.28, 0.50, d);
    gl_FragColor = vec4(vColor * rim, 1.0);
  }
`

const POINT_SCALE_MAP: Record<'crisp' | 'balanced' | 'dense', number> = {
  crisp: 0.92,
  balanced: 1.18,
  dense: 1.52,
}

const SRGB_TO_LINEAR = new Float32Array(256)
for (let i = 0; i < 256; i++) {
  const c = i / 255
  SRGB_TO_LINEAR[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

const SKY_SUN_DIR = new THREE.Vector3(-0.52, 0.72, 0.46).normalize()

function createSkyDome(isInk: boolean) {
  const geo = new THREE.SphereGeometry(210, 32, 20)
  const uniforms = {
    uTopColor: { value: new THREE.Color(isInk ? 0x162228 : 0x5c8ea4) },
    uMidColor: { value: new THREE.Color(isInk ? 0x243336 : 0xa9c5cf) },
    uHorizonColor: { value: new THREE.Color(isInk ? 0x2d3735 : 0xe0e8ea) },
    uSunColor: { value: new THREE.Color(isInk ? 0xc29e74 : 0xfff5e3) },
    uSunDir: { value: SKY_SUN_DIR.clone() },
  }
  const mat = new THREE.ShaderMaterial({
    uniforms,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 uTopColor;
      uniform vec3 uMidColor;
      uniform vec3 uHorizonColor;
      uniform vec3 uSunColor;
      uniform vec3 uSunDir;
      varying vec3 vWorldDir;
      void main() {
        vec3 d = normalize(vWorldDir);
        float h = clamp(d.y, 0.0, 1.0);
        vec3 col = mix(uHorizonColor, uMidColor, smoothstep(0.0, 0.24, h));
        col = mix(col, uTopColor, smoothstep(0.20, 0.78, h));
        float sunAmt = max(dot(d, normalize(uSunDir)), 0.0);
        col += uSunColor * (0.14 * pow(sunAmt, 16.0) + 0.06 * pow(sunAmt, 4.0));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  })
  const mesh = new THREE.Mesh(geo, mat)
  mesh.frustumCulled = false
  mesh.renderOrder = -10
  return { mesh, geo, mat, uniforms }
}

export const SplatViewport = React.forwardRef<SplatViewportHandle, SplatViewportProps>(
  (
    {
      campus,
      modelMeta,
      trajectory,
      selectedIds,
      isPlaying,
      speed,
      freeFlight,
      currentTimeRef,
      totalDuration,
      muted,
      onToggleMute,
      onPhotoCaptured,
      onModelLoaded,
      onFpsUpdate,
      onTelemetryTick,
      onMissionComplete,
      seekSignal,
      totalBatteryCostPct,
      cruiseMps,
      orbitMps,
    },
    ref,
  ) => {
    const containerRef = useRef<HTMLDivElement>(null)
    const rendererRef = useRef<THREE.WebGLRenderer | null>(null)
    const sceneRef = useRef<THREE.Scene | null>(null)
    const cameraRef = useRef<THREE.PerspectiveCamera | null>(null)
    const controlsRef = useRef<OrbitControls | null>(null)
    const overlayGroupRef = useRef<THREE.Group | null>(null)
    const routeTubeRef = useRef<THREE.Mesh | null>(null)
    const routeLineRef = useRef<THREE.Line | null>(null)
    const labelRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
    const droneMarkerRef = useRef<THREE.Mesh | null>(null)
    const pointMaterialRef = useRef<THREE.ShaderMaterial | null>(null)
    const hemiLightRef = useRef<THREE.HemisphereLight | null>(null)
    const sunLightRef = useRef<THREE.DirectionalLight | null>(null)
    const skyUniformsRef = useRef<ReturnType<typeof createSkyDome>['uniforms'] | null>(null)
    const glbPoiAnchorsRef = useRef<Map<string, { surfaceScenePos: Vec3; labelScenePos: Vec3 }>>(
      new Map(),
    )
    const keysRef = useRef<Set<string>>(new Set())

    // Mutable refs for animation loop
    const campusRef = useRef(campus)
    const isPlayingRef = useRef(isPlaying)
    const speedRef = useRef(speed)
    const freeFlightRef = useRef(freeFlight)
    const trajectoryRef = useRef(trajectory)
    const totalDurationRef = useRef(totalDuration)
    const mutedRef = useRef(muted)
    const selectedIdsRef = useRef(selectedIds)
    const onPhotoCapturedRef = useRef(onPhotoCaptured)
    const onTelemetryTickRef = useRef(onTelemetryTick)
    const onMissionCompleteRef = useRef(onMissionComplete)
    const onFpsUpdateRef = useRef(onFpsUpdate)
    const onModelLoadedRef = useRef(onModelLoaded)
    const lastOrbitPoiRef = useRef<string | null>(null)
    const lastCaptureKeyRef = useRef<string | null>(null)
    const currentFrameRef = useRef<CameraFrame | null>(null)
    const modelMetaRef = useRef(modelMeta)

    const [loading, setLoading] = useState(true)
    const [loadPct, setLoadPct] = useState(0)
    const [loadError, setLoadError] = useState<string | null>(null)
    const [flashKey, setFlashKey] = useState(0)
    const [hudFrame, setHudFrame] = useState<CameraFrame | null>(null)
    const [hudStatus, setHudStatus] = useState<FlightStatus>('STANDBY')
    const [hudSpeed, setHudSpeed] = useState(0)
    const [activePoi, setActivePoi] = useState<POI | null>(null)
    const [narrationText, setNarrationText] = useState<string | null>(null)
    const [toastText, setToastText] = useState<string | null>(null)
    const [pointDensity, setPointDensity] = useState<'crisp' | 'balanced' | 'dense'>('balanced')
    const [canvasTheme, setCanvasTheme] = useState<'ink' | 'mist'>('mist')
    const [qualityMode, setQualityMode] = useState<'smooth' | 'sharp'>('sharp')

    const isGlbEngine = modelMeta.format === 'glb' && !modelMeta.isLocalCustom
    const isRmeshEngine = modelMeta.format === 'rmesh' && !modelMeta.isLocalCustom
    const isDsmMeshEngine =
      (modelMeta.format === 'dsm_mesh' || modelMeta.format === 'rmesh' || modelMeta.format === 'glb') &&
      !modelMeta.isLocalCustom
    const isPointCloudEngine = false

    useEffect(() => {
      campusRef.current = campus
    }, [campus])
    useEffect(() => {
      if (pointMaterialRef.current) {
        pointMaterialRef.current.uniforms.uSizeMult.value = POINT_SCALE_MAP[pointDensity]
      }
    }, [pointDensity])
    useEffect(() => {
      const scene = sceneRef.current
      const renderer = rendererRef.current
      const isInk = canvasTheme === 'ink'
      const bgHex = isInk ? 0x161c19 : 0xdde5e2
      if (scene) {
        scene.background = new THREE.Color(bgHex)
        scene.fog = isDsmMeshEngine
          ? new THREE.FogExp2(bgHex, isGlbEngine ? 0.0018 : isRmeshEngine ? 0.0024 : isInk ? 0.0062 : 0.0048)
          : null
      }
      if (renderer) {
        renderer.setClearColor(bgHex, 1)
        renderer.toneMapping = isDsmMeshEngine ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping
        renderer.toneMappingExposure = isGlbEngine ? 0.98 : isDsmMeshEngine ? 1.04 : 1.0
      }
      if (skyUniformsRef.current) {
        skyUniformsRef.current.uTopColor.value.setHex(isInk ? 0x162228 : 0x5c8ea4)
        skyUniformsRef.current.uMidColor.value.setHex(isInk ? 0x243336 : 0xa9c5cf)
        skyUniformsRef.current.uHorizonColor.value.setHex(isInk ? 0x2d3735 : 0xe0e8ea)
        skyUniformsRef.current.uSunColor.value.setHex(isInk ? 0xc29e74 : 0xfff5e3)
      }
      if (hemiLightRef.current && sunLightRef.current) {
        if (isGlbEngine) {
          // Match Codex scripts/check_whu_glb.cjs calibrated lighting for Blender glTF PBR
          hemiLightRef.current.color.setHex(0xffffff)
          hemiLightRef.current.groundColor.setHex(0x949798)
          hemiLightRef.current.intensity = isInk ? 1.15 : 1.8
          sunLightRef.current.color.setHex(0xfff0d8)
          sunLightRef.current.intensity = isInk ? 1.25 : 2.25
          sunLightRef.current.position.set(-20, 40, 30)
        } else if (isRmeshEngine) {
          // Soft daylight fill suppresses residual Poisson roof micro-facet shading noise
          hemiLightRef.current.color.setHex(0xfefcf6)
          hemiLightRef.current.groundColor.setHex(0x9aa29a)
          hemiLightRef.current.intensity = isInk ? 0.92 : 1.42
          sunLightRef.current.color.setHex(0xfff5e0)
          sunLightRef.current.intensity = isInk ? 0.56 : 0.72
          sunLightRef.current.position.set(-16, 22, 16)
        } else {
          hemiLightRef.current.color.setHex(0xfefcf6)
          hemiLightRef.current.groundColor.setHex(0x7e857e)
          hemiLightRef.current.intensity = 1.22
          sunLightRef.current.color.setHex(0xfff4dc)
          sunLightRef.current.intensity = 0.98
          sunLightRef.current.position.set(-16, 22, 16)
        }
      }
    }, [canvasTheme, isDsmMeshEngine, isGlbEngine, isRmeshEngine])
    useEffect(() => {
      const renderer = rendererRef.current
      if (!renderer) return
      const cap = isDsmMeshEngine || isPointCloudEngine ? 2.0 : qualityMode === 'smooth' ? 1.0 : 1.5
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, cap))
      if (pointMaterialRef.current && cameraRef.current) {
        const size = new THREE.Vector2()
        renderer.getDrawingBufferSize(size)
        const fovRad = THREE.MathUtils.degToRad(cameraRef.current.fov)
        pointMaterialRef.current.uniforms.uProjScale.value = size.y / (2 * Math.tan(fovRad / 2))
      }
    }, [qualityMode, isPointCloudEngine])
    useEffect(() => {
      isPlayingRef.current = isPlaying
    }, [isPlaying])
    useEffect(() => {
      speedRef.current = speed
    }, [speed])
    useEffect(() => {
      freeFlightRef.current = freeFlight
      if (controlsRef.current) {
        controlsRef.current.enabled = freeFlight
      }
      if (cameraRef.current && controlsRef.current && trajectoryRef.current.length > 0) {
        const frame = sampleFrameAt(trajectoryRef.current, currentTimeRef.current)
        if (!freeFlight) {
          cameraRef.current.position.set(frame.pos[0], frame.pos[1], frame.pos[2])
          cameraRef.current.lookAt(frame.lookAt[0], frame.lookAt[1], frame.lookAt[2])
        }
        controlsRef.current.target.set(frame.lookAt[0], frame.lookAt[1], frame.lookAt[2])
        controlsRef.current.update()
      }
    }, [freeFlight, currentTimeRef])
    useEffect(() => {
      trajectoryRef.current = trajectory
      if (trajectory.length > 0 && currentTimeRef.current <= 0.001) {
        lastOrbitPoiRef.current = null
        lastCaptureKeyRef.current = null
        const initial = sampleFrameAt(trajectory, 0)
        currentFrameRef.current = initial
        setHudFrame(initial)
      }
    }, [trajectory, currentTimeRef])
    useEffect(() => {
      totalDurationRef.current = totalDuration
    }, [totalDuration])
    useEffect(() => {
      mutedRef.current = muted
      if (muted) stopNarration()
    }, [muted])
    useEffect(() => {
      selectedIdsRef.current = selectedIds
    }, [selectedIds])
    useEffect(() => {
      onPhotoCapturedRef.current = onPhotoCaptured
    }, [onPhotoCaptured])
    useEffect(() => {
      onTelemetryTickRef.current = onTelemetryTick
    }, [onTelemetryTick])
    useEffect(() => {
      onMissionCompleteRef.current = onMissionComplete
    }, [onMissionComplete])
    useEffect(() => {
      onFpsUpdateRef.current = onFpsUpdate
    }, [onFpsUpdate])
    useEffect(() => {
      onModelLoadedRef.current = onModelLoaded
    }, [onModelLoaded])
    useEffect(() => {
      modelMetaRef.current = modelMeta
    }, [modelMeta])

    const showToast = (msg: string) => {
      setToastText(msg)
      window.setTimeout(() => {
        setToastText((prev) => (prev === msg ? null : prev))
      }, 2400)
    }

    const performCapture = (mode: 'auto' | 'manual', forcedPoiId?: string | null) => {
      const renderer = rendererRef.current
      const scene = sceneRef.current
      const camera = cameraRef.current
      if (!renderer || !scene || !camera) return

      // Hide 3D route/anchor overlays during shutter readback for clean photography
      const overlay = overlayGroupRef.current
      const drone = droneMarkerRef.current
      const prevOverlayVis = overlay ? overlay.visible : false
      const prevDroneVis = drone ? drone.visible : false
      if (overlay) overlay.visible = false
      if (drone) drone.visible = false

      renderer.render(scene, camera)
      const result = captureCanvasPhoto(renderer.domElement)

      if (overlay) overlay.visible = prevOverlayVis
      if (drone) drone.visible = prevDroneVis

      setFlashKey((k) => k + 1)

      const frame = currentFrameRef.current
      const activeCampus = campusRef.current
      const poiId = forcedPoiId ?? frame?.poiId ?? null
      const poi = poiId ? activeCampus.pois.find((p) => p.id === poiId) ?? null : null
      const camPos: Vec3 = [camera.position.x, camera.position.y, camera.position.z]
      const lookDir = new THREE.Vector3()
      camera.getWorldDirection(lookDir)
      const yaw = ((Math.atan2(lookDir.x, -lookDir.z) * 180) / Math.PI + 360) % 360
      const pitch = (Math.atan2(lookDir.y, Math.hypot(lookDir.x, lookDir.z)) * 180) / Math.PI
      const geo = frame
        ? toGeo(frame.mapPos, activeCampus.home)
        : { lat: activeCampus.home.lat, lng: activeCampus.home.lng }
      const alt = frame ? frame.mapPos[1] : activeCampus.flightAltitudeM

      const photo: CapturedPhoto = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        dataUrl: result.dataUrl,
        poiId: poi?.id ?? null,
        poiName: poi ? poi.name : mode === 'manual' ? '自由视角抓拍' : '校园巡航快照',
        mode,
        capturedAt: new Date().toISOString(),
        scenePos: camPos,
        geo,
        altitudeAglM: alt,
        pitch,
        yaw,
        score: result.score,
      }
      onPhotoCapturedRef.current(photo)
      showToast(
        `${mode === 'auto' ? '自动出片' : '已抓拍'} · ${photo.poiName}（综合 ${photo.score.total.toFixed(1)} 分）`,
      )
    }

    const performCaptureRef = useRef(performCapture)
    performCaptureRef.current = performCapture

    useImperativeHandle(ref, () => ({
      manualCapture: () => performCaptureRef.current('manual'),
      focusPoi: (poi: POI) => {
        const camera = cameraRef.current
        const controls = controlsRef.current
        if (!camera || !controls) return
        const [x, y, z] = poi.scenePos
        const [dx, dy, dz] = poi.lookAtOffset
        camera.position.set(
          x + poi.orbitRadius * 0.9,
          y + poi.orbitHeight,
          z + poi.orbitRadius * 0.9,
        )
        controls.target.set(x + dx, y + dy, z + dz)
        camera.lookAt(x + dx, y + dy, z + dz)
        controls.update()
      },
      resetView: () => {
        const camera = cameraRef.current
        const controls = controlsRef.current
        if (!camera || !controls) return
        const init = modelMetaRef.current.initialView
        camera.position.set(init.pos[0], init.pos[1], init.pos[2])
        controls.target.set(init.lookAt[0], init.lookAt[1], init.lookAt[2])
        camera.lookAt(init.lookAt[0], init.lookAt[1], init.lookAt[2])
        controls.update()
        lastOrbitPoiRef.current = null
        lastCaptureKeyRef.current = null
        setNarrationText(null)
        setActivePoi(null)
        stopNarration()
      },
    }))

    useEffect(() => {
      if (seekSignal.seq === 0) return
      const traj = trajectoryRef.current
      if (traj.length === 0) return
      const clamped = Math.max(0, Math.min(totalDurationRef.current, seekSignal.time))
      currentTimeRef.current = clamped
      const frame = sampleFrameAt(traj, clamped)
      currentFrameRef.current = frame
      setHudFrame(frame)
      if (cameraRef.current && controlsRef.current && !freeFlightRef.current) {
        cameraRef.current.position.set(frame.pos[0], frame.pos[1], frame.pos[2])
        cameraRef.current.lookAt(frame.lookAt[0], frame.lookAt[1], frame.lookAt[2])
        controlsRef.current.target.set(frame.lookAt[0], frame.lookAt[1], frame.lookAt[2])
        controlsRef.current.update()
      }
      if (clamped < 0.05) {
        lastOrbitPoiRef.current = null
        lastCaptureKeyRef.current = null
        setNarrationText(null)
        setActivePoi(null)
        stopNarration()
      }
    }, [seekSignal, currentTimeRef])

    useEffect(() => {
      const onKeyDown = (e: KeyboardEvent) => {
        if (!freeFlightRef.current) return
        const tag = (e.target as HTMLElement | null)?.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA') return
        keysRef.current.add(e.key.toLowerCase())
      }
      const onKeyUp = (e: KeyboardEvent) => {
        keysRef.current.delete(e.key.toLowerCase())
      }
      window.addEventListener('keydown', onKeyDown)
      window.addEventListener('keyup', onKeyUp)
      return () => {
        window.removeEventListener('keydown', onKeyDown)
        window.removeEventListener('keyup', onKeyUp)
      }
    }, [])

    // Initialize Three.js renderer, scene, camera, controls & loop
    useEffect(() => {
      const container = containerRef.current
      if (!container) return

      const width = container.clientWidth || 1280
      const height = container.clientHeight || 720

      const renderer = new THREE.WebGLRenderer({
        antialias: true,
        preserveDrawingBuffer: true,
        powerPreference: 'high-performance',
      })
      renderer.outputColorSpace = THREE.SRGBColorSpace
      renderer.toneMapping = THREE.NoToneMapping
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2.0))
      renderer.setSize(width, height)
      const bgHex = canvasTheme === 'mist' ? 0xdde5e2 : 0x161c19
      renderer.setClearColor(bgHex, 1)
      container.appendChild(renderer.domElement)
      rendererRef.current = renderer

      const scene = new THREE.Scene()
      scene.background = new THREE.Color(bgHex)
      scene.fog = new THREE.FogExp2(bgHex, 0.011)
      sceneRef.current = scene

      // Natural spring-morning daylight rig with balanced sky fill to avoid harsh roof facet speckle
      const hemiLight = new THREE.HemisphereLight(0xfefcf6, 0x9aa29a, 1.38)
      scene.add(hemiLight)
      hemiLightRef.current = hemiLight
      const sunLight = new THREE.DirectionalLight(0xfff5e0, 0.72)
      sunLight.position.set(-16, 22, 16)
      scene.add(sunLight)
      sunLightRef.current = sunLight

      const init = modelMetaRef.current.initialView
      const up = modelMetaRef.current.cameraUp
      const camera = new THREE.PerspectiveCamera(init.fov || 50, width / height, 0.02, 160)
      camera.up.set(up[0], up[1], up[2])
      camera.position.set(init.pos[0], init.pos[1], init.pos[2])
      camera.lookAt(init.lookAt[0], init.lookAt[1], init.lookAt[2])
      cameraRef.current = camera

      const controls = new OrbitControls(camera, renderer.domElement)
      controls.enableDamping = true
      controls.dampingFactor = 0.08
      controls.target.set(init.lookAt[0], init.lookAt[1], init.lookAt[2])
      controls.enabled = freeFlightRef.current
      controls.minDistance = 0.3
      controls.maxDistance = 55
      controls.update()
      controlsRef.current = controls

      const overlayGroup = new THREE.Group()
      scene.add(overlayGroup)
      overlayGroupRef.current = overlayGroup

      const droneGeo = new THREE.SphereGeometry(0.1, 14, 14)
      const droneMat = new THREE.MeshBasicMaterial({ color: 0xb84a62 })
      const droneMarker = new THREE.Mesh(droneGeo, droneMat)
      droneMarker.visible = false
      scene.add(droneMarker)
      droneMarkerRef.current = droneMarker

      const drawBuf = new THREE.Vector2()
      const resizeObserver = new ResizeObserver(() => {
        if (!container) return
        const w = container.clientWidth
        const h = container.clientHeight
        if (w <= 0 || h <= 0) return
        camera.aspect = w / h
        camera.updateProjectionMatrix()
        renderer.setSize(w, h)
        if (pointMaterialRef.current) {
          renderer.getDrawingBufferSize(drawBuf)
          const fovRad = THREE.MathUtils.degToRad(camera.fov)
          pointMaterialRef.current.uniforms.uProjScale.value =
            drawBuf.y / (2 * Math.tan(fovRad / 2))
        }
      })
      resizeObserver.observe(container)

      let rafId = 0
      let prevNow = performance.now()
      let fpsFrames = 0
      let fpsAccum = 0
      let hudAccum = 0
      let parentTickAccum = 0
      let lastPhase: MissionPhase | null = null
      const projVec = new THREE.Vector3()
      const forward = new THREE.Vector3()
      const right = new THREE.Vector3()
      const upVec = new THREE.Vector3(0, 1, 0)

      const animate = (now: number) => {
        rafId = requestAnimationFrame(animate)
        const dt = Math.min(0.1, (now - prevNow) / 1000)
        prevNow = now

        fpsFrames++
        fpsAccum += dt
        if (fpsAccum >= 0.5) {
          onFpsUpdateRef.current(Math.round(fpsFrames / fpsAccum))
          fpsFrames = 0
          fpsAccum = 0
        }

        const traj = trajectoryRef.current
        const curCampus = campusRef.current

        if (freeFlightRef.current) {
          const keys = keysRef.current
          if (keys.size > 0) {
            const moveSpeed = 3.8 * dt
            camera.getWorldDirection(forward).normalize()
            right.crossVectors(forward, upVec).normalize()
            const delta = new THREE.Vector3()
            if (keys.has('w')) delta.addScaledVector(forward, moveSpeed)
            if (keys.has('s')) delta.addScaledVector(forward, -moveSpeed)
            if (keys.has('d')) delta.addScaledVector(right, moveSpeed)
            if (keys.has('a')) delta.addScaledVector(right, -moveSpeed)
            if (keys.has('e')) delta.y += moveSpeed
            if (keys.has('q')) delta.y -= moveSpeed
            if (delta.lengthSq() > 0) {
              camera.position.add(delta)
              controls.target.add(delta)
            }
          }
          controls.update()
          if (droneMarkerRef.current && currentFrameRef.current) {
            const p = currentFrameRef.current.pos
            droneMarkerRef.current.visible = true
            droneMarkerRef.current.position.set(p[0], p[1], p[2])
          }
        } else if (traj.length > 0) {
          if (droneMarkerRef.current) droneMarkerRef.current.visible = false
          if (isPlayingRef.current) {
            let nextT = currentTimeRef.current + dt * speedRef.current
            if (nextT >= totalDurationRef.current) {
              nextT = totalDurationRef.current
              currentTimeRef.current = nextT
              const endFrame = sampleFrameAt(traj, nextT)
              currentFrameRef.current = endFrame
              camera.position.set(endFrame.pos[0], endFrame.pos[1], endFrame.pos[2])
              camera.lookAt(endFrame.lookAt[0], endFrame.lookAt[1], endFrame.lookAt[2])
              controls.target.set(endFrame.lookAt[0], endFrame.lookAt[1], endFrame.lookAt[2])
              onTelemetryTickRef.current(nextT, endFrame)
              setHudFrame(endFrame)
              setHudStatus('STANDBY')
              setHudSpeed(0)
              setNarrationText(null)
              setActivePoi(null)
              stopNarration()
              onMissionCompleteRef.current()
            } else {
              currentTimeRef.current = nextT
              const frame = sampleFrameAt(traj, nextT)
              currentFrameRef.current = frame
              camera.position.set(frame.pos[0], frame.pos[1], frame.pos[2])
              camera.lookAt(frame.lookAt[0], frame.lookAt[1], frame.lookAt[2])

              if (frame.phase === 'ORBIT' && frame.poiId) {
                if (lastOrbitPoiRef.current !== frame.poiId) {
                  lastOrbitPoiRef.current = frame.poiId
                  const poi = curCampus.pois.find((p) => p.id === frame.poiId) ?? null
                  setActivePoi(poi)
                  if (poi) {
                    setNarrationText(poi.narration)
                    speakNarration(poi.narration, mutedRef.current, poi.id)
                  }
                }
              } else if (frame.phase === 'CRUISE' || frame.phase === 'RTH') {
                if (lastPhase === 'CAPTURE' || lastPhase === 'ORBIT') {
                  lastOrbitPoiRef.current = null
                  setNarrationText(null)
                  setActivePoi(null)
                }
              }

              if (frame.phase === 'CAPTURE' && frame.poiId) {
                const capKey = `${frame.poiId}`
                if (lastCaptureKeyRef.current !== capKey) {
                  lastCaptureKeyRef.current = capKey
                  const capturedPoiId = frame.poiId
                  window.setTimeout(() => performCaptureRef.current('auto', capturedPoiId), 0)
                }
              }

              lastPhase = frame.phase
            }
          } else {
            const frame = sampleFrameAt(traj, currentTimeRef.current)
            currentFrameRef.current = frame
            if (currentTimeRef.current <= 0.001 && modelMetaRef.current.useCustomInitialView) {
              const initView = modelMetaRef.current.initialView
              camera.position.set(initView.pos[0], initView.pos[1], initView.pos[2])
              camera.lookAt(initView.lookAt[0], initView.lookAt[1], initView.lookAt[2])
            } else {
              camera.position.set(frame.pos[0], frame.pos[1], frame.pos[2])
              camera.lookAt(frame.lookAt[0], frame.lookAt[1], frame.lookAt[2])
            }
          }
        }

        if (routeTubeRef.current) routeTubeRef.current.visible = freeFlightRef.current
        if (routeLineRef.current) {
          routeLineRef.current.visible = !freeFlightRef.current && !isPlayingRef.current
        }

        renderer.render(scene, camera)

        const cw = container.clientWidth
        const ch = container.clientHeight
        const labelOffsetY = modelMetaRef.current.isWHU ? 0.28 : 0.42
        for (const poi of curCampus.pois) {
          const el = labelRefs.current.get(poi.id)
          if (!el) continue
          const glbAnchor = glbPoiAnchorsRef.current.get(poi.id)
          if (glbAnchor) {
            // Blender GLB JSON already provides labelScenePos (+0.30m above surface); do not add extra +0.28
            projVec.set(
              glbAnchor.labelScenePos[0],
              glbAnchor.labelScenePos[1],
              glbAnchor.labelScenePos[2],
            )
          } else {
            projVec.set(poi.scenePos[0], poi.scenePos[1] + labelOffsetY, poi.scenePos[2])
          }
          projVec.project(camera)
          if (projVec.z < -1 || projVec.z > 1) {
            el.style.opacity = '0'
            el.style.pointerEvents = 'none'
            continue
          }
          const sx = (projVec.x * 0.5 + 0.5) * cw
          const sy = (-projVec.y * 0.5 + 0.5) * ch
          const inView = sx > 44 && sx < cw - 44 && sy > 60 && sy < ch - 60
          el.style.transform = `translate3d(${sx}px, ${sy}px, 0) translate(-50%, -100%)`
          el.style.opacity = inView ? '1' : '0'
          el.style.pointerEvents = inView && freeFlightRef.current ? 'auto' : 'none'
        }

        hudAccum += dt
        parentTickAccum += dt
        if (hudAccum >= 0.1) {
          hudAccum = 0
          const frame = currentFrameRef.current
          if (frame) {
            setHudFrame(frame)
            setHudStatus(
              phaseToStatus(frame.phase, freeFlightRef.current, isPlayingRef.current, currentTimeRef.current),
            )
            if (freeFlightRef.current || !isPlayingRef.current || frame.phase === 'CAPTURE') {
              setHudSpeed(0)
            } else if (frame.phase === 'ORBIT') {
              setHudSpeed(orbitMps)
            } else {
              setHudSpeed(cruiseMps)
            }
          }
        }
        if (parentTickAccum >= 0.3) {
          parentTickAccum = 0
          const frame = currentFrameRef.current
          if (frame) {
            onTelemetryTickRef.current(currentTimeRef.current, frame)
          }
        }
      }

      rafId = requestAnimationFrame(animate)

      return () => {
        cancelAnimationFrame(rafId)
        resizeObserver.disconnect()
        controls.dispose()
        stopNarration()
        renderer.dispose()
        if (renderer.domElement.parentNode === container) {
          container.removeChild(renderer.domElement)
        }
        rendererRef.current = null
        sceneRef.current = null
        cameraRef.current = null
        controlsRef.current = null
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cruiseMps, orbitMps])

    const modelLoadKey = `${modelMeta.url}|${modelMeta.format}|${modelMeta.dataset ?? ''}|${modelMeta.isLocalCustom ? 'local' : 'builtin'}`

    // Dual-engine loader:
    // Engine A (whu_real): Crisp hardware depth-buffered THREE.Points shader (no Gaussian haze, 60 FPS everywhere)
    // Engine B (nju_demo / local import): @mkkellogg/gaussian-splats-3d DropInViewer
    useEffect(() => {
      const scene = sceneRef.current
      const renderer = rendererRef.current
      const camera = cameraRef.current
      if (!scene || !renderer || !camera) return

      let cancelled = false
      const abortCtrl = new AbortController()
      setLoading(true)
      setLoadPct(0)
      setLoadError(null)

      const meta = modelMetaRef.current
      const useGlb = meta.format === 'glb' && !meta.isLocalCustom
      const useRmesh = meta.format === 'rmesh' && !meta.isLocalCustom
      const useDsmMesh = meta.format === 'dsm_mesh' && !meta.isLocalCustom
      const usePointCloud = !useGlb && !useRmesh && !useDsmMesh && meta.dataset === 'whu_real' && !meta.isLocalCustom

      const snapToInitialView = () => {
        const init = modelMetaRef.current.initialView
        const up = modelMetaRef.current.cameraUp
        if (cameraRef.current && controlsRef.current) {
          cameraRef.current.up.set(up[0], up[1], up[2])
          cameraRef.current.position.set(init.pos[0], init.pos[1], init.pos[2])
          cameraRef.current.lookAt(init.lookAt[0], init.lookAt[1], init.lookAt[2])
          controlsRef.current.target.set(init.lookAt[0], init.lookAt[1], init.lookAt[2])
          controlsRef.current.update()
        }
      }

      if (useGlb) {
        let rootGroup: THREE.Group | null = null
        let gltfScene: THREE.Object3D | null = null
        let sky: ReturnType<typeof createSkyDome> | null = null
        const gltfLoader = new GLTFLoader()

        const modelUrl = assetUrl(meta.url)
        const metaUrl = modelUrl.replace(/\.glb$/i, '.json')
        const anchorsPromise = fetch(metaUrl, { signal: abortCtrl.signal })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null)

        const glbPromise = new Promise<{ scene: THREE.Group }>((resolve, reject) => {
          gltfLoader.load(
            modelUrl,
            (gltf) => resolve(gltf),
            (evt) => {
              if (!cancelled && evt.total > 0) {
                setLoadPct(Math.min(96, Math.round((evt.loaded / evt.total) * 96)))
              }
            },
            (err) => reject(err),
          )
        })

        Promise.all([glbPromise, anchorsPromise])
          .then(([gltf, glbMeta]) => {
            if (cancelled || abortCtrl.signal.aborted) return

            // Populate exact surface/label anchors from whu_campus_blender_full.json
            const anchorMap = new Map<string, { surfaceScenePos: Vec3; labelScenePos: Vec3 }>()
            if (glbMeta && Array.isArray(glbMeta.pois)) {
              for (const p of glbMeta.pois as Array<{
                id?: string
                surfaceScenePos?: Vec3
                labelScenePos?: Vec3
              }>) {
                if (p.id && p.surfaceScenePos && p.labelScenePos) {
                  anchorMap.set(p.id, {
                    surfaceScenePos: p.surfaceScenePos,
                    labelScenePos: p.labelScenePos,
                  })
                }
              }
            }
            glbPoiAnchorsRef.current = anchorMap

            // Mount GLTFLoader scene directly: zero scale, rotation, recentering or color conversion
            gltfScene = gltf.scene
            rootGroup = new THREE.Group()
            sky = createSkyDome(canvasTheme === 'ink')
            skyUniformsRef.current = sky.uniforms
            rootGroup.add(sky.mesh)
            rootGroup.add(gltfScene)
            scene.add(rootGroup)

            let triCount = 0
            gltfScene.traverse((obj) => {
              const mesh = obj as THREE.Mesh
              if (!mesh.isMesh || !mesh.geometry) return
              const geo = mesh.geometry
              if (geo.index) triCount += geo.index.count / 3
              else if (geo.attributes.position) triCount += geo.attributes.position.count / 3
            })

            setLoading(false)
            setLoadPct(100)
            onModelLoadedRef.current(Math.round(triCount) || modelMetaRef.current.gaussianCount || null)
            snapToInitialView()
          })
          .catch((err: unknown) => {
            if (cancelled || abortCtrl.signal.aborted) return
            const msg = err instanceof Error ? err.message : String(err)
            setLoadError(`武大全景模型加载失败：${msg}`)
            setLoading(false)
          })

        return () => {
          cancelled = true
          abortCtrl.abort()
          skyUniformsRef.current = null
          glbPoiAnchorsRef.current = new Map()
          if (rootGroup) scene.remove(rootGroup)
          sky?.geo.dispose()
          sky?.mat.dispose()
          if (gltfScene) {
            gltfScene.traverse((obj) => {
              const mesh = obj as THREE.Mesh
              if (!mesh.isMesh) return
              mesh.geometry?.dispose()
              const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
              for (const mat of mats) {
                if (!mat) continue
                const std = mat as THREE.MeshStandardMaterial
                std.map?.dispose()
                std.normalMap?.dispose()
                std.roughnessMap?.dispose()
                std.metalnessMap?.dispose()
                std.aoMap?.dispose()
                std.emissiveMap?.dispose()
                mat.dispose()
              }
            })
          }
        }
      }

      if (useRmesh) {
        let rootGroup: THREE.Group | null = null
        let geometry: THREE.BufferGeometry | null = null
        let material: THREE.MeshStandardMaterial | null = null
        let orthoTex: THREE.Texture | null = null
        let sky: ReturnType<typeof createSkyDome> | null = null

        const loadOrtho = async (signal: AbortSignal) => {
          let bounds: [number, number, number, number] = [-14.0, 14.6, -12.6, 11.6]
          const res = await fetch(assetUrl('/models/whu_core_ortho.json'), { signal })
          if (!res.ok) return { tex: null as THREE.Texture | null, bounds }
          const info = (await res.json()) as {
            e0: number
            e1: number
            n0: number
            n1: number
            originE: number
            originN: number
            worldScale: number
            textureUrl: string
          }
          bounds = [
            (info.e0 - info.originE) / info.worldScale,
            (info.e1 - info.originE) / info.worldScale,
            -(info.n1 - info.originN) / info.worldScale,
            -(info.n0 - info.originN) / info.worldScale,
          ]
          const loader = new THREE.TextureLoader()
          const tex = await new Promise<THREE.Texture>((resolve, reject) => {
            loader.load(
              assetUrl(info.textureUrl),
              (t) => resolve(t),
              undefined,
              (err) => reject(err),
            )
          })
          tex.colorSpace = THREE.SRGBColorSpace
          tex.generateMipmaps = true
          tex.minFilter = THREE.LinearMipmapLinearFilter
          tex.magFilter = THREE.LinearFilter
          tex.anisotropy = Math.min(16, renderer.capabilities.getMaxAnisotropy())
          tex.needsUpdate = true
          return { tex, bounds }
        }

        const loadMesh = async () => {
          const res = await fetch(assetUrl(meta.url), { signal: abortCtrl.signal })
          if (!res.ok) throw new Error(`RMESH HTTP ${res.status}`)
          const total = Number(res.headers.get('content-length') || 0)
          let bytes: Uint8Array
          if (!res.body || total <= 0) {
            bytes = new Uint8Array(await res.arrayBuffer())
            if (!cancelled) setLoadPct(80)
          } else {
            const reader = res.body.getReader()
            const chunks: Uint8Array[] = []
            let received = 0
            while (true) {
              const { done, value } = await reader.read()
              if (done) break
              chunks.push(value)
              received += value.byteLength
              if (!cancelled) {
                setLoadPct(Math.min(82, Math.round((received / total) * 82)))
              }
            }
            bytes = new Uint8Array(received)
            let offset = 0
            for (const c of chunks) {
              bytes.set(c, offset)
              offset += c.byteLength
            }
          }
          if (cancelled || abortCtrl.signal.aborted) return

          const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
          const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3])
          if (magic !== 'RMSH') throw new Error(`无效的实景三维网格文件头: ${magic}`)

          const nVerts = view.getUint32(4, true)
          const nIndices = view.getUint32(8, true)
          const posBytes = nVerts * 12
          const rgbBytes = nVerts * 3
          const idxBytes = nIndices * 4
          const posOff = 16
          const rgbOff = posOff + posBytes
          const idxOff = rgbOff + rgbBytes

          const positions = new Float32Array(
            bytes.buffer.slice(bytes.byteOffset + posOff, bytes.byteOffset + posOff + posBytes),
          )
          const rgbRaw = bytes.subarray(rgbOff, rgbOff + rgbBytes)
          const colors = new Float32Array(nVerts * 3)
          for (let i = 0; i < nVerts * 3; i++) {
            colors[i] = SRGB_TO_LINEAR[rgbRaw[i]]
          }
          const indices = new Uint32Array(
            bytes.buffer.slice(bytes.byteOffset + idxOff, bytes.byteOffset + idxOff + idxBytes),
          )

          if (!cancelled) setLoadPct(92)

          geometry = new THREE.BufferGeometry()
          geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
          geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
          geometry.setIndex(new THREE.BufferAttribute(indices, 1))
          geometry.computeVertexNormals()
          geometry.computeBoundingSphere()

          let orthoBounds: [number, number, number, number] = [-14.0, 14.6, -12.6, 11.6]
          try {
            const loaded = await loadOrtho(abortCtrl.signal)
            if (cancelled) {
              loaded.tex?.dispose()
              return
            }
            orthoTex = loaded.tex
            orthoBounds = loaded.bounds
          } catch {
            // Gracefully fall back to denoised vertex colors if ortho image is unavailable
          }

          material = new THREE.MeshStandardMaterial({
            vertexColors: true,
            roughness: 0.96,
            metalness: 0.0,
            side: THREE.DoubleSide,
          })

          if (orthoTex) {
            const [minX, maxX, minZ, maxZ] = orthoBounds
            material.onBeforeCompile = (shader) => {
              shader.uniforms.uOrthoMap = { value: orthoTex }
              shader.uniforms.uOrthoBounds = { value: new THREE.Vector4(minX, maxX, minZ, maxZ) }

              shader.vertexShader = shader.vertexShader
                .replace(
                  '#include <common>',
                  `#include <common>
                  varying vec3 vRealWorldPos;
                  varying vec3 vRealWorldNorm;
                  varying vec3 vViewUp;`,
                )
                .replace(
                  '#include <begin_vertex>',
                  `#include <begin_vertex>
                  vec4 rwPos = modelMatrix * vec4(transformed, 1.0);
                  vRealWorldPos = rwPos.xyz;
                  vRealWorldNorm = normalize(mat3(modelMatrix) * objectNormal);
                  vViewUp = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);`,
                )

              shader.fragmentShader = shader.fragmentShader
                .replace(
                  '#include <common>',
                  `#include <common>
                  uniform sampler2D uOrthoMap;
                  uniform vec4 uOrthoBounds;
                  varying vec3 vRealWorldPos;
                  varying vec3 vRealWorldNorm;
                  varying vec3 vViewUp;`,
                )
                .replace(
                  '#include <color_fragment>',
                  `#include <color_fragment>
                  vec2 oUv = vec2(
                    (vRealWorldPos.x - uOrthoBounds.x) / max(1e-5, uOrthoBounds.y - uOrthoBounds.x),
                    (uOrthoBounds.w - vRealWorldPos.z) / max(1e-5, uOrthoBounds.w - uOrthoBounds.z)
                  );
                  if (oUv.x >= 0.0 && oUv.x <= 1.0 && oUv.y >= 0.0 && oUv.y <= 1.0) {
                    // uOrthoMap uses SRGBColorSpace so WebGL2 already decodes sRGB -> linear (no double gamma!)
                    vec3 orthoCol = texture2D(uOrthoMap, oUv).rgb;
                    float absNy = abs(vRealWorldNorm.y);
                    // Cover flat & pitched roofs almost 100% with crisp 4K ortho so raw LiDAR RGB speckle cannot leak through
                    float upFactor = smoothstep(0.14, 0.36, absNy);
                    diffuseColor.rgb = mix(diffuseColor.rgb, orthoCol, upFactor * 0.98);
                  }`,
                )
                .replace(
                  '#include <normal_fragment_begin>',
                  `#include <normal_fragment_begin>
                  // Prevent tiny self-intersecting roof slivers from shading as dark undersides facing the ground
                  float roofAbsNy = abs(vRealWorldNorm.y);
                  if (dot(normal, vViewUp) < 0.0 && roofAbsNy > 0.22) {
                    normal = normalize(reflect(normal, vViewUp));
                    if (dot(normal, vViewUp) < 0.0) normal = vViewUp;
                  }
                  // Gently calm residual micro-ripples on roofs while keeping gable/hip slopes and crisp walls
                  float roofSmooth = smoothstep(0.45, 0.88, roofAbsNy) * 0.65;
                  normal = normalize(mix(normal, vViewUp, roofSmooth));`,
                )
            }
            material.customProgramCacheKey = () => 'whu-real-poisson-ortho-clean-v3'
          }

          rootGroup = new THREE.Group()
          sky = createSkyDome(canvasTheme === 'ink')
          skyUniformsRef.current = sky.uniforms
          rootGroup.add(sky.mesh)

          const meshObj = new THREE.Mesh(geometry, material)
          meshObj.castShadow = false
          meshObj.receiveShadow = false
          rootGroup.add(meshObj)
          scene.add(rootGroup)

          setLoading(false)
          setLoadPct(100)
          onModelLoadedRef.current(Math.floor(nIndices / 3))
          snapToInitialView()
        }

        loadMesh().catch((err: unknown) => {
          if (cancelled || abortCtrl.signal.aborted) return
          const msg = err instanceof Error ? err.message : String(err)
          setLoadError(`武大实景三维网格加载失败：${msg}`)
          setLoading(false)
        })

        return () => {
          cancelled = true
          abortCtrl.abort()
          skyUniformsRef.current = null
          if (rootGroup) scene.remove(rootGroup)
          sky?.geo.dispose()
          sky?.mat.dispose()
          geometry?.dispose()
          material?.dispose()
          orthoTex?.dispose()
        }
      }

      if (useDsmMesh) {
        let meshObj: THREE.Mesh | null = null
        let buildingsGroup: THREE.Group | null = null
        let geometry: THREE.PlaneGeometry | null = null
        let material: THREE.MeshStandardMaterial | null = null
        let roofMaterial: THREE.MeshStandardMaterial | null = null
        let wallMaterial: THREE.MeshStandardMaterial | null = null
        let wallTexture: THREE.CanvasTexture | null = null
        let edgeMaterial: THREE.LineBasicMaterial | null = null
        let texture: THREE.Texture | null = null
        const buildingGeos: THREE.BufferGeometry[] = []

        const createFacadeTexture = () => {
          const c = document.createElement('canvas')
          c.width = 256
          c.height = 256
          const ctx = c.getContext('2d')
          if (!ctx) return null
          // Warm historic WHU limestone base
          ctx.fillStyle = '#E5DEC9'
          ctx.fillRect(0, 0, 256, 256)
          // Subtle masonry bands & 4 floors of restrained architectural windows
          for (let row = 0; row < 4; row++) {
            const y = row * 64
            // Horizontal cornice band
            ctx.fillStyle = '#D6CEB8'
            ctx.fillRect(0, y, 256, 4)
            ctx.fillStyle = '#EFE9DA'
            ctx.fillRect(0, y + 4, 256, 2)
            // Muted sage-slate windows
            for (let col = 0; col < 6; col++) {
              const x = col * 42 + 11
              ctx.fillStyle = '#B8B09E'
              ctx.fillRect(x - 1, y + 17, 22, 32)
              ctx.fillStyle = '#73827C'
              ctx.fillRect(x, y + 18, 20, 30)
              // Window mullion highlight
              ctx.fillStyle = '#D8D1C0'
              ctx.fillRect(x + 9, y + 18, 2, 30)
              ctx.fillRect(x, y + 32, 20, 2)
            }
          }
          const tex = new THREE.CanvasTexture(c)
          tex.colorSpace = THREE.SRGBColorSpace
          tex.wrapS = THREE.RepeatWrapping
          tex.wrapT = THREE.RepeatWrapping
          tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy())
          return tex
        }

        const texLoader = new THREE.TextureLoader()
        fetch(assetUrl(meta.url), { signal: abortCtrl.signal })
          .then(async (res) => {
            if (!res.ok) throw new Error(`HTTP ${res.status}`)
            return (await res.json()) as DsmMeshMeta
          })
          .then(async (meshMeta) => {
            if (cancelled) return
            setLoadPct(25)
            const [heightBuf, loadedTex, buildingsList] = await Promise.all([
              fetch(assetUrl(meshMeta.heightUrl), { signal: abortCtrl.signal }).then(async (r) => {
                if (!r.ok) throw new Error(`DSM HTTP ${r.status}`)
                return new Float32Array(await r.arrayBuffer())
              }),
              new Promise<THREE.Texture>((resolve, reject) => {
                texLoader.load(
                  assetUrl(meshMeta.textureUrl),
                  (t) => resolve(t),
                  undefined,
                  (err) => reject(err),
                )
              }),
              meshMeta.buildingsUrl
                ? fetch(assetUrl(meshMeta.buildingsUrl), { signal: abortCtrl.signal })
                    .then((r) => (r.ok ? (r.json() as Promise<BuildingFootprint[]>) : []))
                    .catch(() => [] as BuildingFootprint[])
                : Promise.resolve([] as BuildingFootprint[]),
            ])
            if (cancelled) {
              loadedTex.dispose()
              return
            }
            setLoadPct(85)

            texture = loadedTex
            texture.colorSpace = THREE.SRGBColorSpace
            texture.generateMipmaps = true
            texture.minFilter = THREE.LinearMipmapLinearFilter
            texture.magFilter = THREE.LinearFilter
            texture.anisotropy = Math.min(16, renderer.capabilities.getMaxAnisotropy())
            texture.needsUpdate = true

            const worldW = (meshMeta.e1 - meshMeta.e0) / meshMeta.worldScale
            const worldD = (meshMeta.n1 - meshMeta.n0) / meshMeta.worldScale
            const minX = (meshMeta.e0 - meshMeta.originE) / meshMeta.worldScale
            const maxX = (meshMeta.e1 - meshMeta.originE) / meshMeta.worldScale
            const minZ = -(meshMeta.n1 - meshMeta.originN) / meshMeta.worldScale // North (v = 1)
            const maxZ = -(meshMeta.n0 - meshMeta.originN) / meshMeta.worldScale // South (v = 0)
            const centerX = (minX + maxX) * 0.5
            const centerZ = (minZ + maxZ) * 0.5

            // 1. Smooth bare-earth DTM terrain (zero tent-roof stretching!)
            geometry = new THREE.PlaneGeometry(worldW, worldD, meshMeta.gridW - 1, meshMeta.gridH - 1)
            geometry.rotateX(-Math.PI / 2)

            const posAttr = geometry.attributes.position as THREE.BufferAttribute
            const expected = meshMeta.gridW * meshMeta.gridH
            if (heightBuf.length >= expected) {
              for (let i = 0; i < expected; i++) {
                posAttr.setY(i, (heightBuf[i] - meshMeta.originZ) / meshMeta.worldScale)
              }
              posAttr.needsUpdate = true
            }
            geometry.computeVertexNormals()

            material = new THREE.MeshStandardMaterial({
              map: texture,
              roughness: 0.96,
              metalness: 0.0,
              side: THREE.DoubleSide,
            })

            meshObj = new THREE.Mesh(geometry, material)
            meshObj.position.set(centerX, 0, centerZ)
            scene.add(meshObj)

            // 2. 90-degree vertical extruded WHU buildings with exact orthophoto roof UVs & clean limestone facades
            if (buildingsList.length > 0) {
              buildingsGroup = new THREE.Group()
              roofMaterial = new THREE.MeshStandardMaterial({
                map: texture,
                roughness: 0.9,
                metalness: 0.0,
              })
              wallTexture = createFacadeTexture()
              wallMaterial = new THREE.MeshStandardMaterial({
                color: 0xffffff,
                map: wallTexture ?? undefined,
                roughness: 0.92,
                metalness: 0.0,
                side: THREE.DoubleSide,
              })
              edgeMaterial = new THREE.LineBasicMaterial({
                color: 0x8f8574,
                transparent: true,
                opacity: 0.32,
              })
              const mats = [roofMaterial, wallMaterial]
              const spanX = Math.max(1e-6, maxX - minX)
              const spanZ = Math.max(1e-6, maxZ - minZ)

              for (const b of buildingsList) {
                if (
                  b.e < meshMeta.e0 ||
                  b.e > meshMeta.e1 ||
                  b.n < meshMeta.n0 ||
                  b.n > meshMeta.n1 ||
                  !b.ring ||
                  b.ring.length < 3
                ) {
                  continue
                }
                try {
                  const shape = new THREE.Shape()
                  // Map world (x, z) -> 2D shape (x, -z) so rotateX(-PI/2) restores exact (x, y, z)
                  shape.moveTo(b.ring[0][0], -b.ring[0][1])
                  for (let i = 1; i < b.ring.length; i++) {
                    shape.lineTo(b.ring[i][0], -b.ring[i][1])
                  }
                  shape.closePath()

                  const sink = 0.08 // Embed slightly into sloped bare earth (zero floating gaps)
                  const extrudeH = b.height + sink
                  const bGeo = new THREE.ExtrudeGeometry(shape, {
                    depth: extrudeH,
                    bevelEnabled: false,
                    steps: 1,
                  })
                  bGeo.rotateX(-Math.PI / 2)
                  bGeo.translate(0, b.baseY - sink, 0)

                  // Preserve ExtrudeGeometry's crisp per-face normals!
                  // Project ONLY roof cap UVs onto exact orthophoto pixels; give walls clean world-scale floor UVs
                  const pAttr = bGeo.attributes.position as THREE.BufferAttribute
                  const nAttr = bGeo.attributes.normal as THREE.BufferAttribute
                  const uvAttr = bGeo.attributes.uv as THREE.BufferAttribute
                  for (let i = 0; i < pAttr.count; i++) {
                    const vx = pAttr.getX(i)
                    const vy = pAttr.getY(i)
                    const vz = pAttr.getZ(i)
                    const ny = Math.abs(nAttr.getY(i))
                    if (ny > 0.5) {
                      uvAttr.setXY(i, (vx - minX) / spanX, (maxZ - vz) / spanZ)
                    } else {
                      const horiz = Math.abs(nAttr.getX(i)) > Math.abs(nAttr.getZ(i)) ? vz : vx
                      uvAttr.setXY(i, horiz * 2.2, (vy - (b.baseY - sink)) * 2.6)
                    }
                  }
                  uvAttr.needsUpdate = true

                  const bEdges = new THREE.EdgesGeometry(bGeo, 30)
                  buildingGeos.push(bGeo, bEdges)
                  buildingsGroup.add(new THREE.Mesh(bGeo, mats))
                  buildingsGroup.add(new THREE.LineSegments(bEdges, edgeMaterial))
                } catch {
                  // Gracefully skip rare self-intersecting OSM footprints
                }
              }
              scene.add(buildingsGroup)
            }

            setLoading(false)
            setLoadPct(100)
            onModelLoadedRef.current(meshMeta.gridW * meshMeta.gridH * 2)
            snapToInitialView()
          })
          .catch((err: unknown) => {
            if (cancelled || abortCtrl.signal.aborted) return
            const msg = err instanceof Error ? err.message : String(err)
            setLoadError(`武大实景三维模型加载失败：${msg}`)
            setLoading(false)
          })

        return () => {
          cancelled = true
          abortCtrl.abort()
          if (meshObj) scene.remove(meshObj)
          if (buildingsGroup) scene.remove(buildingsGroup)
          buildingGeos.forEach((g) => g.dispose())
          geometry?.dispose()
          material?.dispose()
          roofMaterial?.dispose()
          wallMaterial?.dispose()
          wallTexture?.dispose()
          edgeMaterial?.dispose()
          texture?.dispose()
        }
      }

      if (usePointCloud) {
        let pointsObj: THREE.Points | null = null
        let geometry: THREE.BufferGeometry | null = null
        let material: THREE.ShaderMaterial | null = null

        fetch(assetUrl(meta.url), { signal: abortCtrl.signal })
          .then(async (res) => {
            if (!res.ok) throw new Error(`HTTP ${res.status}`)
            const total = Number(res.headers.get('content-length') || 0)
            if (!res.body || total <= 0) {
              return new Uint8Array(await res.arrayBuffer())
            }
            const reader = res.body.getReader()
            const chunks: Uint8Array[] = []
            let received = 0
            while (true) {
              const { done, value } = await reader.read()
              if (done) break
              chunks.push(value)
              received += value.byteLength
              if (!cancelled) {
                setLoadPct(Math.min(99, Math.round((received / total) * 100)))
              }
            }
            const merged = new Uint8Array(received)
            let offset = 0
            for (const c of chunks) {
              merged.set(c, offset)
              offset += c.byteLength
            }
            return merged
          })
          .then((bytes) => {
            if (cancelled) return
            const recordCount = Math.floor(bytes.byteLength / 32)
            const view = new DataView(bytes.buffer, bytes.byteOffset, recordCount * 32)
            const positions = new Float32Array(recordCount * 3)
            const radii = new Float32Array(recordCount)
            const colors = new Float32Array(recordCount * 3)

            for (let i = 0; i < recordCount; i++) {
              const off = i * 32
              positions[i * 3] = view.getFloat32(off, true)
              positions[i * 3 + 1] = view.getFloat32(off + 4, true)
              positions[i * 3 + 2] = view.getFloat32(off + 8, true)
              radii[i] = view.getFloat32(off + 12, true)
              colors[i * 3] = bytes[off + 24] / 255
              colors[i * 3 + 1] = bytes[off + 25] / 255
              colors[i * 3 + 2] = bytes[off + 26] / 255
            }

            geometry = new THREE.BufferGeometry()
            geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
            geometry.setAttribute('aRadius', new THREE.BufferAttribute(radii, 1))
            geometry.setAttribute('aColor', new THREE.BufferAttribute(colors, 3))

            const drawBuf = new THREE.Vector2()
            renderer.getDrawingBufferSize(drawBuf)
            const fovRad = THREE.MathUtils.degToRad(camera.fov)
            const projScale = drawBuf.y / (2 * Math.tan(fovRad / 2))

            material = new THREE.ShaderMaterial({
              vertexShader: POINT_VERTEX_SHADER,
              fragmentShader: POINT_FRAGMENT_SHADER,
              uniforms: {
                uProjScale: { value: projScale },
                uSizeMult: { value: POINT_SCALE_MAP[pointDensity] },
                uMinPx: { value: 1.4 },
                uMaxPx: { value: 9.5 },
                uContrast: { value: 1.08 },
              },
              depthTest: true,
              depthWrite: true,
              transparent: false,
            })
            pointMaterialRef.current = material

            pointsObj = new THREE.Points(geometry, material)
            pointsObj.frustumCulled = false
            scene.add(pointsObj)

            setLoading(false)
            setLoadPct(100)
            onModelLoadedRef.current(recordCount)
            snapToInitialView()
          })
          .catch((err: unknown) => {
            if (cancelled || abortCtrl.signal.aborted) return
            const msg = err instanceof Error ? err.message : String(err)
            setLoadError(`武大实测点云加载失败：${msg}`)
            setLoading(false)
          })

        return () => {
          cancelled = true
          abortCtrl.abort()
          pointMaterialRef.current = null
          if (pointsObj) scene.remove(pointsObj)
          geometry?.dispose()
          material?.dispose()
        }
      }

      // Engine B: 3DGS Gaussian Splatting viewer for NJU reference / local imported models
      const sabSupported =
        typeof window !== 'undefined' &&
        Boolean(window.crossOriginIsolated) &&
        typeof SharedArrayBuffer !== 'undefined'

      const viewer = new DropInViewer({
        sharedMemoryForWorkers: sabSupported,
        gpuAcceleratedSort: false,
        halfPrecisionCovariancesOnGPU: true,
        ignoreDevicePixelRatio: true,
        maxScreenSpaceSplatSize: 512,
        enableSIMDInSort: true,
        optimizeSplatData: true,
        antialiased: false,
        dynamicScene: false,
        sceneRevealMode: SceneRevealMode.Instant,
        logLevel: LogLevel.None,
      })
      viewer.viewer.kernel2DSize = 0.25
      scene.add(viewer)

      viewer
        .addSplatScene(assetUrl(meta.url), {
          splatAlphaRemovalThreshold: 12,
          showLoadingUI: false,
          format: resolveFormat(meta.format),
          onProgress: (percentComplete: number) => {
            if (!cancelled) setLoadPct(Math.round(percentComplete))
          },
        })
        .then(() => {
          if (cancelled) return
          const count =
            viewer.viewer?.splatMesh?.getSplatCount?.() ?? modelMetaRef.current.gaussianCount ?? null
          setLoading(false)
          setLoadPct(100)
          onModelLoadedRef.current(count)
          snapToInitialView()
        })
        .catch((err: unknown) => {
          if (cancelled) return
          const msg = err instanceof Error ? err.message : String(err)
          setLoadError(`3DGS 模型加载失败：${msg}`)
          setLoading(false)
        })

      return () => {
        cancelled = true
        scene.remove(viewer)
        viewer.dispose().catch(() => {
          // Ignore dispose errors during hot-swap
        })
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [modelLoadKey])

    // Rebuild elegant WHU Jade & Sakura Rose route lines and anchor markers
    useEffect(() => {
      const group = overlayGroupRef.current
      if (!group) return

      while (group.children.length > 0) {
        const child = group.children[0]
        group.remove(child)
        child.traverse((obj) => {
          const mesh = obj as THREE.Mesh
          if (mesh.geometry) mesh.geometry.dispose()
          if (mesh.material) {
            if (Array.isArray(mesh.material)) mesh.material.forEach((m) => m.dispose())
            else mesh.material.dispose()
          }
        })
      }

      routeTubeRef.current = null
      routeLineRef.current = null
      const routeColor = 0x5ea88d // Warm jade tint readable on both dark pine & mist backgrounds
      const selectedPinColor = 0xc95a74 // Refined sakura rose
      const idlePinColor = 0x8ea39a

      if (trajectory.length > 2) {
        const pts: THREE.Vector3[] = []
        const stride = Math.max(1, Math.floor(trajectory.length / 180))
        for (let i = 0; i < trajectory.length; i += stride) {
          const p = trajectory[i].pos
          if (
            pts.length === 0 ||
            computeDistance3(p, [
              pts[pts.length - 1].x,
              pts[pts.length - 1].y + 0.15,
              pts[pts.length - 1].z,
            ]) > 0.12
          ) {
            pts.push(new THREE.Vector3(p[0], p[1] - 0.15, p[2]))
          }
        }
        const last = trajectory[trajectory.length - 1].pos
        pts.push(new THREE.Vector3(last[0], last[1] - 0.15, last[2]))

        if (pts.length >= 2) {
          const curve = new THREE.CatmullRomCurve3(pts)
          const tubeGeo = new THREE.TubeGeometry(curve, Math.min(280, pts.length * 3), 0.025, 6, false)
          const tubeMat = new THREE.MeshBasicMaterial({
            color: routeColor,
            transparent: true,
            opacity: 0.78,
            depthTest: true,
          })
          const tubeMesh = new THREE.Mesh(tubeGeo, tubeMat)
          tubeMesh.visible = freeFlightRef.current
          group.add(tubeMesh)
          routeTubeRef.current = tubeMesh

          const lineGeo = new THREE.BufferGeometry().setFromPoints(
            curve.getPoints(Math.min(300, pts.length * 4)),
          )
          const lineMat = new THREE.LineBasicMaterial({
            color: routeColor,
            transparent: true,
            opacity: 0.85,
          })
          const lineObj = new THREE.Line(lineGeo, lineMat)
          lineObj.visible = !freeFlightRef.current && !isPlayingRef.current
          group.add(lineObj)
          routeLineRef.current = lineObj
        }
      }

      const selectedSet = new Set(selectedIds)
      for (const poi of campus.pois) {
        const isSelected = selectedSet.has(poi.id)
        const color = isSelected ? selectedPinColor : idlePinColor
        const [x, y, z] = poi.scenePos

        const ringGeo = new THREE.RingGeometry(
          poi.orbitRadius * 0.988,
          poi.orbitRadius * 1.004,
          48,
        )
        ringGeo.rotateX(-Math.PI / 2)
        const ringMat = new THREE.MeshBasicMaterial({
          color,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: isSelected ? 0.34 : 0.12,
          depthWrite: false,
        })
        const ring = new THREE.Mesh(ringGeo, ringMat)
        ring.position.set(x, y + 0.06, z)
        group.add(ring)

        const dotGeo = new THREE.SphereGeometry(isSelected ? 0.055 : 0.036, 12, 12)
        const dotMat = new THREE.MeshBasicMaterial({ color })
        const dot = new THREE.Mesh(dotGeo, dotMat)
        dot.position.set(x, y + 0.08, z)
        group.add(dot)

        const pillarH = isSelected ? 0.42 : 0.22
        const pillarGeo = new THREE.CylinderGeometry(0.006, 0.012, pillarH, 8, 1, true)
        const pillarMat = new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: isSelected ? 0.38 : 0.16,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
        const pillar = new THREE.Mesh(pillarGeo, pillarMat)
        pillar.position.set(x, y + pillarH / 2 + 0.08, z)
        group.add(pillar)
      }
    }, [trajectory, selectedIds, campus.pois])

    const progress = totalDuration > 0 ? Math.min(1, currentTimeRef.current / totalDuration) : 0
    const remainingBatteryPct = Math.max(0, 100 - progress * totalBatteryCostPct)

    return (
      <div className={`relative h-full w-full overflow-hidden ${canvasTheme === 'mist' ? 'bg-[#DDE3DE]' : 'bg-[#161C19]'}`}>
        <div ref={containerRef} className="h-full w-full" />

        {/* Editorial floating landmark plaques */}
        <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
          {campus.pois.map((poi) => {
            const isSelected = selectedIds.includes(poi.id)
            const isCurrent = activePoi?.id === poi.id
            return (
              <button
                key={poi.id}
                type="button"
                ref={(el) => {
                  if (el) labelRefs.current.set(poi.id, el)
                  else labelRefs.current.delete(poi.id)
                }}
                onClick={() => {
                  const camera = cameraRef.current
                  const controls = controlsRef.current
                  if (!camera || !controls || !freeFlightRef.current) return
                  const [x, y, z] = poi.scenePos
                  const [dx, dy, dz] = poi.lookAtOffset
                  camera.position.set(
                    x + poi.orbitRadius * 0.9,
                    y + poi.orbitHeight,
                    z + poi.orbitRadius * 0.9,
                  )
                  controls.target.set(x + dx, y + dy, z + dz)
                  camera.lookAt(x + dx, y + dy, z + dz)
                  controls.update()
                }}
                style={{ opacity: 0, willChange: 'transform' }}
                className={`absolute left-0 top-0 flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium shadow-sm backdrop-blur-md transition-opacity ${
                  isCurrent
                    ? 'border-[#B84A62] bg-[#B84A62] text-[#FCFBF8]'
                    : isSelected
                      ? 'border-[#D4CBB8] bg-[#FCFBF8]/95 text-[#1E2421]'
                      : 'border-[#C8C2B4]/70 bg-[#FCFBF8]/80 text-[#5A635E]'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    isCurrent ? 'bg-[#FCFBF8]' : isSelected ? 'bg-[#B84A62]' : 'bg-[#8EA39A]'
                  }`}
                />
                <span className="whitespace-nowrap">{poi.name}</span>
              </button>
            )
          })}
        </div>

        <TelemetryHud
          frame={hudFrame}
          status={hudStatus}
          speedMps={hudSpeed}
          remainingBatteryPct={remainingBatteryPct}
          altitudeAglM={hudFrame ? hudFrame.mapPos[1] : campus.flightAltitudeM}
          activePoi={activePoi}
          narrationText={narrationText}
          muted={muted}
          onToggleMute={onToggleMute}
          isLocalCustom={modelMeta.isLocalCustom}
          isWHU={modelMeta.isWHU}
          sourceTitle={modelMeta.sourceTitle}
          freeFlight={freeFlight}
          qualityMode={qualityMode}
          onQualityModeChange={setQualityMode}
          isPointCloudEngine={isPointCloudEngine}
          isDsmMeshEngine={isDsmMeshEngine}
          pointDensity={pointDensity}
          onPointDensityChange={setPointDensity}
          canvasTheme={canvasTheme}
          onCanvasThemeChange={setCanvasTheme}
        />

        {flashKey > 0 && (
          <div
            key={flashKey}
            className="animate-shutter-flash pointer-events-none absolute inset-0 z-30 bg-[#FCFBF8]"
          />
        )}

        {toastText && (
          <div className="pointer-events-none absolute left-1/2 top-[92px] z-30 -translate-x-1/2 rounded-full border border-[#D4CBB8] bg-[#FCFBF8]/95 px-4 py-1.5 text-xs font-medium text-[#1E2421] shadow-[0_8px_24px_rgba(30,36,33,0.14)] backdrop-blur-md">
            {toastText}
          </div>
        )}

        {loading && (
          <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-[#F6F3EC]/95 backdrop-blur-md">
            <Loader2 className="mb-3 h-8 w-8 animate-spin text-[#1B4D3E]" />
            <div className="font-serif text-base font-semibold tracking-wide text-[#1E2421]">
              正在铺展珞珈实景画卷…
            </div>
            <div className="mt-1 font-mono text-xs text-[#5A635E] tabular-nums">
              {modelMeta.name} · {loadPct}%
            </div>
            <div className="mt-3 h-1 w-56 overflow-hidden rounded-full bg-[#DDD5C5]">
              <div
                className="h-full rounded-full bg-[#1B4D3E] transition-all duration-200"
                style={{ width: `${Math.max(4, loadPct)}%` }}
              />
            </div>
          </div>
        )}

        {loadError && (
          <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-[#F6F3EC]/95 p-6 text-center backdrop-blur-md">
            <AlertTriangle className="mb-3 h-9 w-9 text-[#A64432]" />
            <div className="text-sm font-semibold text-[#A64432]">{loadError}</div>
            <p className="mt-1 max-w-md text-xs text-[#5A635E]">
              请确认模型文件存在且浏览器支持 WebGL2，或点击右上角切换其他片区/导入本地模型。
            </p>
          </div>
        )}
      </div>
    )
  },
)

SplatViewport.displayName = 'SplatViewport'
