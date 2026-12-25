import React, { useEffect, useMemo, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { Compass, Info, Layers, ShieldAlert } from 'lucide-react'
import rawContext from '../../data/context.geojson?raw'
import { toGeo } from '../core'
import type { CameraFrame, CampusData, Plan, Telemetry } from '../core'

interface MacroMapViewProps {
  campus: CampusData
  fixedPlan: Plan
  customPlan: Plan
  fixedTelemetry: Telemetry
  customTelemetry: Telemetry
  currentFrame: CameraFrame | null
  activePoiId: string | null
  isWHU?: boolean
  onSwitchTo3DGS: () => void
  onSelectPoi?: (id: string) => void
}

interface GeoJsonFeature {
  type: 'Feature'
  properties?: { kind?: string; name?: string }
  geometry: {
    type: string
    coordinates: unknown
  }
}

interface GeoJsonCollection {
  type: 'FeatureCollection'
  features: GeoJsonFeature[]
}

const parsedContext = JSON.parse(rawContext) as GeoJsonCollection

/**
 * Offline rice-paper architectural cartography base tile layer (zero internet needed).
 */
function createPaperGridLayer(): L.GridLayer {
  const GridLayerClass = L.GridLayer.extend({
    createTile(coords: L.Coords) {
      const tile = document.createElement('canvas')
      const size = this.getTileSize()
      tile.width = size.x
      tile.height = size.y
      const ctx = tile.getContext('2d')
      if (!ctx) return tile

      ctx.fillStyle = '#F3EFE6'
      ctx.fillRect(0, 0, size.x, size.y)

      ctx.strokeStyle = 'rgba(130, 118, 96, 0.08)'
      ctx.lineWidth = 1
      const step = size.x / 4
      for (let i = 1; i < 4; i++) {
        const p = i * step
        ctx.beginPath()
        ctx.moveTo(p, 0)
        ctx.lineTo(p, size.y)
        ctx.stroke()
        ctx.beginPath()
        ctx.moveTo(0, p)
        ctx.lineTo(size.x, p)
        ctx.stroke()
      }

      ctx.strokeStyle = 'rgba(130, 118, 96, 0.16)'
      ctx.strokeRect(0, 0, size.x, size.y)

      ctx.fillStyle = 'rgba(132, 124, 108, 0.25)'
      ctx.font = '9px serif'
      ctx.fillText(`${coords.z}/${coords.x}/${coords.y}`, 8, 14)

      return tile
    },
  })
  return new (GridLayerClass as new (options?: L.GridLayerOptions) => L.GridLayer)({
    attribution: '离线珞珈舆图 · © OpenStreetMap contributors (ODbL)',
    maxZoom: 20,
    minZoom: 12,
  })
}

function planToLatLngs(plan: Plan): L.LatLngExpression[] {
  const pts: L.LatLngExpression[] = []
  for (const leg of plan.legs) {
    for (const p of leg.path) {
      const geo = toGeo(p, plan.campus.home)
      pts.push([geo.lat, geo.lng])
    }
  }
  return pts
}

export const MacroMapView: React.FC<MacroMapViewProps> = ({
  campus,
  fixedPlan,
  customPlan,
  fixedTelemetry,
  customTelemetry,
  currentFrame,
  activePoiId,
  isWHU = false,
  onSwitchTo3DGS,
  onSelectPoi,
}) => {
  const containerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const routeLayerRef = useRef<L.LayerGroup | null>(null)
  const droneMarkerRef = useRef<L.Marker | null>(null)

  const savingPct = useMemo(() => {
    if (fixedTelemetry.distanceM <= 0) return 0
    return ((fixedTelemetry.distanceM - customTelemetry.distanceM) / fixedTelemetry.distanceM) * 100
  }, [fixedTelemetry.distanceM, customTelemetry.distanceM])

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return

    const map = L.map(containerRef.current, {
      center: [30.5405, 114.3585],
      zoom: 15,
      zoomControl: true,
      preferCanvas: true,
    })

    createPaperGridLayer().addTo(map)

    const contextLayer = L.geoJSON(parsedContext as unknown as GeoJSON.GeoJsonObject, {
      style: (feature) => {
        const kind = (feature?.properties as { kind?: string } | undefined)?.kind
        if (kind === 'water') {
          return {
            color: '#9CBDB3',
            weight: 1,
            fillColor: '#C5DBD5',
            fillOpacity: 0.85,
          }
        }
        if (kind === 'building') {
          return {
            color: '#C7BDA9',
            weight: 0.8,
            fillColor: '#E1D9C9',
            fillOpacity: 0.92,
          }
        }
        return {
          color: '#BFB6A5',
          weight: 1.4,
          opacity: 0.85,
        }
      },
      interactive: false,
    })
    contextLayer.addTo(map)

    for (const zone of campus.noFlyZones) {
      const latlngs: L.LatLngExpression[] = zone.polygon.map(([lng, lat]) => [lat, lng])
      const isNoFly = zone.kind === 'NO_FLY'
      const poly = L.polygon(latlngs, {
        color: isNoFly ? '#A64432' : '#C47B2B',
        weight: 2,
        dashArray: isNoFly ? '6 4' : '4 4',
        fillColor: isNoFly ? '#A64432' : '#C47B2B',
        fillOpacity: isNoFly ? 0.18 : 0.14,
      }).addTo(map)

      const labelText =
        zone.kind === 'NO_FLY'
          ? `${zone.name}（禁飞）`
          : `${zone.name}（限高 ${zone.maxAltitudeM}m）`
      poly.bindTooltip(labelText, {
        permanent: true,
        direction: 'center',
        className: 'poi-map-tooltip',
      })
    }

    routeLayerRef.current = L.layerGroup().addTo(map)

    const boundsPoints: L.LatLngExpression[] = [
      [campus.home.lat, campus.home.lng],
      ...campus.pois.map((p) => [p.lat, p.lng] as L.LatLngExpression),
    ]
    map.fitBounds(L.latLngBounds(boundsPoints).pad(0.18))

    mapRef.current = map
    return () => {
      map.remove()
      mapRef.current = null
      routeLayerRef.current = null
      droneMarkerRef.current = null
    }
  }, [campus])

  useEffect(() => {
    const group = routeLayerRef.current
    if (!group) return
    group.clearLayers()

    // Fixed baseline route (dashed bronze-stone)
    const fixedPts = planToLatLngs(fixedPlan)
    if (fixedPts.length > 1) {
      L.polyline(fixedPts, {
        color: '#8C806E',
        weight: 2.2,
        opacity: 0.72,
        dashArray: '7 6',
      }).addTo(group)
    }

    // Custom optimized route (solid WHU jade green)
    const customPts = planToLatLngs(customPlan)
    if (customPts.length > 1) {
      L.polyline(customPts, {
        color: '#FCFBF8',
        weight: 6.5,
        opacity: 0.85,
        lineJoin: 'round',
      }).addTo(group)
      L.polyline(customPts, {
        color: '#1B4D3E',
        weight: 3.2,
        opacity: 0.96,
        lineJoin: 'round',
      }).addTo(group)
    }

    // Home marker
    L.circleMarker([campus.home.lat, campus.home.lng], {
      radius: 8,
      color: '#9A7638',
      weight: 2.5,
      fillColor: '#FCFBF8',
      fillOpacity: 1,
    })
      .bindTooltip('起降点', {
        permanent: true,
        direction: 'bottom',
        offset: [0, 8],
        className: 'poi-map-tooltip',
      })
      .addTo(group)

    const orderIndex = new Map<string, number>()
    customPlan.order.forEach((id, i) => orderIndex.set(id, i + 1))

    for (const poi of campus.pois) {
      const idx = orderIndex.get(poi.id)
      const selected = idx !== undefined
      const isCurrent = activePoiId === poi.id

      const html = `
        <div style="
          display:flex;align-items:center;justify-content:center;
          width:${isCurrent ? 28 : 24}px;height:${isCurrent ? 28 : 24}px;
          border-radius:9999px;
          background:${selected ? (isCurrent ? '#B84A62' : '#1B4D3E') : '#CFC6B4'};
          border:2px solid #FCFBF8;
          color:#FCFBF8;font-family:monospace;font-weight:700;font-size:11px;
          box-shadow:0 3px 10px rgba(30,36,33,0.22);
        ">${selected ? idx : '·'}</div>
      `
      const marker = L.marker([poi.lat, poi.lng], {
        icon: L.divIcon({
          html,
          className: '',
          iconSize: [28, 28],
          iconAnchor: [14, 14],
        }),
      })
      marker.bindTooltip(`${poi.name}${selected ? ` (${idx})` : ''}`, {
        permanent: true,
        direction: 'top',
        offset: [0, -14],
        className: 'poi-map-tooltip',
      })
      if (onSelectPoi) {
        marker.on('click', () => onSelectPoi(poi.id))
      }
      marker.addTo(group)
    }
  }, [campus, fixedPlan, customPlan, activePoiId, onSelectPoi])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const mapPos = currentFrame?.mapPos
    if (!mapPos) {
      if (droneMarkerRef.current) {
        droneMarkerRef.current.remove()
        droneMarkerRef.current = null
      }
      return
    }
    const geo = toGeo(mapPos, campus.home)
    const yaw = currentFrame?.yaw ?? 0
    const droneHtml = `
      <div style="
        transform: rotate(${yaw}deg);
        width:26px;height:26px;
        display:flex;align-items:center;justify-content:center;
        filter: drop-shadow(0 2px 4px rgba(30,36,33,0.35));
      ">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="#B84A62" stroke="#FCFBF8" stroke-width="1.8">
          <path d="M12 2L19 21L12 17L5 21L12 2Z" />
        </svg>
      </div>
    `
    if (!droneMarkerRef.current) {
      droneMarkerRef.current = L.marker([geo.lat, geo.lng], {
        zIndexOffset: 1000,
        icon: L.divIcon({
          html: droneHtml,
          className: '',
          iconSize: [26, 26],
          iconAnchor: [13, 13],
        }),
      }).addTo(map)
    } else {
      droneMarkerRef.current.setLatLng([geo.lat, geo.lng])
      droneMarkerRef.current.setIcon(
        L.divIcon({
          html: droneHtml,
          className: '',
          iconSize: [26, 26],
          iconAnchor: [13, 13],
        }),
      )
    }
  }, [campus.home, currentFrame])

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#F3EFE6]">
      <div ref={containerRef} className="h-full w-full" />

      {/* Top-left editorial legend */}
      <div className="paper-panel-strong pointer-events-auto absolute left-4 top-4 z-[500] max-w-xs rounded-xl p-3.5">
        <div className="mb-2 flex items-center gap-2">
          <Layers className="h-4 w-4 text-[#1B4D3E]" />
          <span className="font-serif text-[13px] font-bold text-[#1E2421]">
            武汉大学空域与航线对比图
          </span>
        </div>

        <div className="space-y-1.5 text-[11px]">
          <div className="flex items-center justify-between gap-4">
            <span className="flex items-center gap-2 text-[#1E2421]">
              <span className="inline-block h-[3px] w-6 rounded bg-[#1B4D3E]" />
              按需定制航线（实线）
            </span>
            <span className="font-mono font-semibold text-[#1B4D3E] tabular-nums">
              {customTelemetry.distanceM.toFixed(0)} m
            </span>
          </div>
          <div className="flex items-center justify-between gap-4">
            <span className="flex items-center gap-2 text-[#5A635E]">
              <span className="inline-block h-0 w-6 border-t-2 border-dashed border-[#8C806E]" />
              固定全览基线（虚线）
            </span>
            <span className="font-mono text-[#5A635E] tabular-nums">
              {fixedTelemetry.distanceM.toFixed(0)} m
            </span>
          </div>
          <div className="flex items-center gap-1.5 pt-0.5 text-[10px] text-[#A64432]">
            <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
            <span>朱砂：模拟禁飞区 · 赭石：80m 限高区（自动绕飞）</span>
          </div>
        </div>

        <div className="mt-2.5 flex items-center justify-between rounded-lg border border-[#1B4D3E]/20 bg-[#E6EFEA] px-2.5 py-1.5">
          <span className="text-[10.5px] font-medium text-[#143B2F]">当前节省航程</span>
          <span className="font-mono text-sm font-bold text-[#1B4D3E] tabular-nums">
            -{savingPct.toFixed(1)}%
          </span>
        </div>
      </div>

      {/* Top-right switch back to 3D view */}
      <button
        type="button"
        onClick={onSwitchTo3DGS}
        className="paper-panel-strong absolute right-4 top-4 z-[500] flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold text-[#1B4D3E] transition hover:bg-[#E6EFEA]"
      >
        <Compass className="h-4 w-4" />
        <span>返回实景漫游</span>
      </button>

      {/* Bottom-left provenance disclaimer */}
      <div className="pointer-events-none absolute bottom-4 left-4 z-[500] flex items-center gap-1.5 rounded-lg border border-[#D4CBB8] bg-[#FCFBF8]/95 px-3 py-1.5 text-[10.5px] text-[#5A635E] shadow-sm backdrop-blur-md">
        <Info className="h-3.5 w-3.5 shrink-0 text-[#1B4D3E]" />
        <span>
          {isWHU
            ? 'WGS84 真实地标与离线 OSM 路网 · 与 PortableSSD 武大实测彩色点云 1:1 地理配准（禁飞区仅供仿真）'
            : 'WGS84 真实地标与离线 OSM 建筑路网 · 禁飞区仅供仿真 · 当前参考 3DGS 仅按 ID 映射'}
        </span>
      </div>
    </div>
  )
}
