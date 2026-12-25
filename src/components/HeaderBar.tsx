import React, { useEffect, useRef, useState } from 'react'
import {
  BarChart3,
  Check,
  ChevronDown,
  Compass,
  FolderOpen,
  Images,
  Layers,
  Map as MapIcon,
} from 'lucide-react'
import type { DrawerTab, ModelMeta, SceneCatalogItem, ViewportMode } from '../types/app'

interface HeaderBarProps {
  viewportMode: ViewportMode
  onViewportModeChange: (mode: ViewportMode) => void
  drawerTab: DrawerTab
  onDrawerTabChange: (tab: DrawerTab) => void
  albumCount: number
  modelMeta: ModelMeta | null
  scenesCatalog: SceneCatalogItem[]
  activeSceneId: string
  onSelectScene: (item: SceneCatalogItem) => void
  fps: number
  sabEnabled: boolean
  onImportModel: (file: File) => void
}

export const HeaderBar: React.FC<HeaderBarProps> = React.memo(({
  viewportMode,
  onViewportModeChange,
  drawerTab,
  onDrawerTabChange,
  albumCount,
  modelMeta,
  scenesCatalog,
  activeSceneId,
  onSelectScene,
  fps,
  onImportModel,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)

  useEffect(() => {
    if (!menuOpen) return
    const onOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false)
      }
    }
    window.addEventListener('mousedown', onOutside)
    return () => window.removeEventListener('mousedown', onOutside)
  }, [menuOpen])

  const activeScene = scenesCatalog.find((s) => s.id === activeSceneId) ?? null

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) {
      onImportModel(file)
      e.target.value = ''
    }
  }

  return (
    <header className="relative z-40 flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[#DDD5C5] bg-[#FCFBF8] px-4 shadow-[0_2px_10px_rgba(30,36,33,0.04)]">
      {/* Seal-style WHU Brand */}
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#1B4D3E]/25 bg-[#1B4D3E] text-[#FCFBF8] shadow-sm">
          <span className="font-serif text-base font-bold leading-none">珈</span>
        </div>
        <div className="min-w-0">
          <div className="flex items-baseline gap-2">
            <h1 className="truncate font-serif text-[17px] font-bold tracking-wider text-[#1E2421]">
              云游珞珈
            </h1>
            <span className="hidden text-[10px] font-medium tracking-[0.14em] text-[#9A7638] sm:inline-block">
              WUHAN UNIVERSITY
            </span>
          </div>
          <p className="hidden truncate text-[10.5px] text-[#5A635E] md:block">
            武汉大学低空文旅实景漫游与数字孪生平台
          </p>
        </div>
      </div>

      {/* Editorial Navigation Switcher */}
      <nav className="flex items-center gap-1 rounded-full border border-[#DDD5C5] bg-[#F1ECE1] p-1">
        <button
          type="button"
          onClick={() => {
            onViewportModeChange('3dgs')
            if (drawerTab !== 'none') onDrawerTabChange('none')
          }}
          className={`flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-all ${
            viewportMode === '3dgs' && drawerTab === 'none'
              ? 'bg-[#1B4D3E] text-[#FCFBF8] shadow-sm'
              : 'text-[#5A635E] hover:text-[#1E2421]'
          }`}
        >
          <Compass className="h-3.5 w-3.5" />
          <span>实景漫游</span>
        </button>

        <button
          type="button"
          onClick={() => {
            onViewportModeChange('map')
            if (drawerTab !== 'none') onDrawerTabChange('none')
          }}
          className={`flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-all ${
            viewportMode === 'map' && drawerTab === 'none'
              ? 'bg-[#1B4D3E] text-[#FCFBF8] shadow-sm'
              : 'text-[#5A635E] hover:text-[#1E2421]'
          }`}
        >
          <MapIcon className="h-3.5 w-3.5" />
          <span>珞珈舆图</span>
        </button>

        <span className="mx-0.5 h-4 w-px bg-[#D4CBB8]" />

        <button
          type="button"
          onClick={() => onDrawerTabChange(drawerTab === 'album' ? 'none' : 'album')}
          className={`flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-all ${
            drawerTab === 'album'
              ? 'bg-[#B84A62] text-[#FCFBF8] shadow-sm'
              : 'text-[#5A635E] hover:text-[#1E2421]'
          }`}
        >
          <Images className="h-3.5 w-3.5" />
          <span>航拍影集</span>
          <span
            className={`ml-0.5 rounded-full px-1.5 py-0 font-mono text-[10px] font-semibold tabular-nums ${
              drawerTab === 'album'
                ? 'bg-[#FCFBF8]/25 text-[#FCFBF8]'
                : albumCount > 0
                  ? 'bg-[#F8EAEE] text-[#B84A62]'
                  : 'bg-[#E3DBC9] text-[#5A635E]'
            }`}
          >
            {albumCount}
          </span>
        </button>

        <button
          type="button"
          onClick={() => onDrawerTabChange(drawerTab === 'benchmark' ? 'none' : 'benchmark')}
          className={`flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-all ${
            drawerTab === 'benchmark'
              ? 'bg-[#1B4D3E] text-[#FCFBF8] shadow-sm'
              : 'text-[#5A635E] hover:text-[#1E2421]'
          }`}
        >
          <BarChart3 className="h-3.5 w-3.5" />
          <span>实验报告</span>
        </button>
      </nav>

      {/* Right Stats & Scene Switcher */}
      <div className="flex items-center gap-2">
        <div className="hidden items-center gap-2.5 rounded-lg border border-[#DDD5C5] bg-[#F6F3EC] px-2.5 py-1 text-[11px] xl:flex">
          <span className="font-mono text-[#5A635E] tabular-nums">
            {modelMeta?.gaussianCount
              ? `${(modelMeta.gaussianCount / 10000).toFixed(1)}万${modelMeta.format === 'dsm_mesh' || modelMeta.format === 'rmesh' || modelMeta.format === 'glb' ? '面' : '点'}`
              : '--'}
          </span>
          <span className="h-3 w-px bg-[#D4CBB8]" />
          <span
            className={`font-mono font-semibold tabular-nums ${
              fps >= 45 ? 'text-[#1B4D3E]' : fps >= 24 ? 'text-[#9A7638]' : 'text-[#A64432]'
            }`}
          >
            {fps} FPS
          </span>
        </div>

        {scenesCatalog.length > 0 && (
          <div ref={menuRef} className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen((o) => !o)}
              className="flex shrink-0 items-center gap-1.5 rounded-lg border border-[#B84A62]/35 bg-[#F8EAEE] px-2.5 py-1.5 text-xs font-medium text-[#B84A62] transition hover:border-[#B84A62]/60 hover:bg-[#F2DCE2]"
              title="切换实测武大片区或参考 3DGS 场景"
            >
              <Layers className="h-3.5 w-3.5" />
              <span className="max-w-[96px] truncate">
                {modelMeta?.isLocalCustom
                  ? '本地模型'
                  : (activeScene?.shortLabel ?? '切换片区')}
              </span>
              <ChevronDown className={`h-3.5 w-3.5 transition ${menuOpen ? 'rotate-180' : ''}`} />
            </button>

            {menuOpen && (
              <div className="absolute right-0 top-[calc(100%+8px)] z-50 w-80 overflow-hidden rounded-xl border border-[#D4CBB8] bg-[#FCFBF8] p-1.5 shadow-[0_16px_44px_rgba(30,36,33,0.16)]">
                <div className="px-2.5 py-1.5 text-[10px] font-medium tracking-wider text-[#848C87]">
                  实测武大彩色点云 &amp; 参考 3DGS
                </div>
                <div className="space-y-1">
                  {scenesCatalog.map((item) => {
                    const selected = !modelMeta?.isLocalCustom && item.id === activeSceneId
                    const isWhu = Boolean(item.isWHU ?? item.dataset === 'whu_real')
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          setMenuOpen(false)
                          onSelectScene(item)
                        }}
                        className={`flex w-full items-start gap-2 rounded-lg border px-2.5 py-2 text-left transition ${
                          selected
                            ? 'border-[#1B4D3E]/40 bg-[#E6EFEA] text-[#1E2421]'
                            : 'border-transparent bg-transparent text-[#1E2421] hover:bg-[#F1ECE1]'
                        }`}
                      >
                        <span
                          className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                            selected
                              ? 'border-[#1B4D3E] bg-[#1B4D3E] text-[#FCFBF8]'
                              : 'border-[#C9BFA9] text-transparent'
                          }`}
                        >
                          <Check className="h-2.5 w-2.5" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-[11.5px] font-semibold">{item.label}</span>
                            <span className="shrink-0 font-mono text-[9.5px] text-[#848C87] tabular-nums">
                              {item.sizeMB.toFixed(1)} MB
                            </span>
                          </div>
                          <div className="mt-0.5 text-[10px] leading-snug text-[#5A635E]">
                            {item.description}
                          </div>
                          <div className="mt-1 flex items-center gap-1.5 text-[9.5px]">
                            <span
                              className={`rounded px-1.5 py-0 font-medium ${
                                isWhu
                                  ? 'bg-[#E6EFEA] text-[#1B4D3E]'
                                  : 'bg-[#F5EFE2] text-[#9A7638]'
                              }`}
                            >
                              {isWhu ? '武大实测' : '参考3DGS'}
                            </span>
                            <span className="font-mono text-[#848C87] tabular-nums">
                              {item.gaussianCount.toLocaleString()}{' '}
                              {item.format === 'dsm_mesh' || item.format === 'rmesh' || item.format === 'glb' ? '三角面' : '点'}
                            </span>
                          </div>
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept=".ply,.splat,.ksplat"
          onChange={handleFileChange}
          className="hidden"
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="flex shrink-0 items-center gap-1.5 rounded-lg border border-[#DDD5C5] bg-[#FCFBF8] px-2.5 py-1.5 text-xs font-medium text-[#1E2421] transition hover:border-[#1B4D3E]/50 hover:bg-[#E6EFEA] hover:text-[#1B4D3E]"
          title="导入本地 .ply / .splat / .ksplat 模型"
        >
          <FolderOpen className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">导入模型</span>
        </button>
      </div>
    </header>
  )
})
HeaderBar.displayName = 'HeaderBar'
