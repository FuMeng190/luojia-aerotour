declare module '@mkkellogg/gaussian-splats-3d' {
  import type * as THREE from 'three'

  export const SceneFormat: {
    readonly Splat: 0
    readonly KSplat: 1
    readonly Ply: 2
  }

  export const SceneRevealMode: {
    readonly Default: 0
    readonly Gradual: 1
    readonly Instant: 2
  }

  export const LogLevel: {
    readonly None: 0
    readonly Info: 1
    readonly Warning: 2
    readonly Error: 3
  }

  export type SceneFormatValue = (typeof SceneFormat)[keyof typeof SceneFormat]

  export interface DropInViewerOptions {
    gpuAcceleratedSort?: boolean
    sharedMemoryForWorkers?: boolean
    enableOptionalEffects?: boolean
    halfPrecisionCovariancesOnGPU?: boolean
    dynamicScene?: boolean
    webXRMode?: number
    renderMode?: number
    sceneRevealMode?: number
    antialiased?: boolean
    focalAdjustment?: number
    logLevel?: number
    sphericalHarmonicsDegree?: number
    ignoreDevicePixelRatio?: boolean
    integerBasedSort?: boolean
    inMemoryCompressionLevel?: number
    maxScreenSpaceSplatSize?: number
    splatScale?: number
    enableSIMDInSort?: boolean
    optimizeSplatData?: boolean
    freeIntermediateSplatData?: boolean
  }

  export interface AddSplatSceneOptions {
    splatAlphaRemovalThreshold?: number
    showLoadingUI?: boolean
    position?: [number, number, number]
    rotation?: [number, number, number, number]
    scale?: [number, number, number]
    format?: SceneFormatValue
    onProgress?: (percentComplete: number, percentCompleteLabel: string, loaderStatus: number) => void
  }

  export class DropInViewer extends THREE.Group {
    viewer: {
      kernel2DSize?: number
      splatMesh?: {
        getSplatCount?: () => number
      }
      dispose: () => Promise<void>
    }
    constructor(options?: DropInViewerOptions)
    addSplatScene(path: string, options?: AddSplatSceneOptions): Promise<void>
    removeSplatScene(index: number, showLoadingUI?: boolean): Promise<void>
    getSceneCount(): number
    dispose(): Promise<void>
  }
}
