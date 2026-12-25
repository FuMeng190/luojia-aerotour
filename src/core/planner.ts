import type { CameraFrame, CampusData, FlightModel, Leg, Plan, POI, RouteMode, Vec3 } from './types'
import { activePolygons, catmullRom, detour, distance, mix, segmentIntersectsPolygon,
         smoothPath, toLocal } from './geometry'
import { computeTelemetry, DEFAULT_FLIGHT } from './telemetry'
export { activePolygons, catmullRom, detour, segmentIntersectsPolygon, toGeo, toLocal } from './geometry'

const tau = 2*Math.PI
const tolerance = 1e-7

// Closed TSP. A nearest-neighbour tour plus 2-opt supplies the incumbent for
// exact branch-and-bound on this small campus. Both directions use the same leg.
function optimize(ids: string[], cost: (a: string | null, b: string | null) => number): string[] {
  const length = (order: string[]) => order.reduce((sum, id, i) =>
    sum + cost(i ? order[i-1] : null, id), 0) + cost(order[order.length-1], null)
  const left = ids.slice()
  let best: string[] = []
  while (left.length) {
    const last = best[best.length-1] ?? null
    left.sort((a,b) => cost(last,a)-cost(last,b))
    best.push(left.shift()!)
  }
  let bound = length(best), improved = true
  while (improved) {
    improved = false
    for (let i=0; i<best.length-1; i++) {
      for (let j=i+1; j<best.length; j++) {
        const candidate = [...best.slice(0,i), ...best.slice(i,j+1).reverse(), ...best.slice(j+1)]
        const d = length(candidate)
        if (d < bound-tolerance) { best = candidate; bound = d; improved = true }
      }
    }
  }
  function visit(path: string[], remaining: string[], subtotal: number) {
    if (subtotal >= bound-tolerance) return
    const last = path[path.length-1] ?? null
    if (!remaining.length) {
      const d = subtotal+cost(last,null)
      if (d < bound-tolerance) { bound = d; best = path }
      return
    }
    for (const id of remaining) {
      visit([...path, id], remaining.filter(r => r !== id), subtotal+cost(last,id))
    }
  }
  if (ids.length <= 9) visit([], ids, 0)
  return best
}

function plan(data: CampusData, mode: RouteMode, selected: readonly string[]): Plan {
  const pois = new Map(data.pois.map(p => [p.id, p]))
  const requestedIds = [...new Set(selected)]
  if (!requestedIds.length || requestedIds.some(id => !pois.has(id))) throw new Error('请选择有效的景点')
  if (pois.size !== data.pois.length || data.fixedOrder.length !== pois.size ||
      new Set(data.fixedOrder).size !== pois.size || data.fixedOrder.some(id => !pois.has(id))) {
    throw new Error('景点 ID 或固定顺序错误')
  }
  const r = data.physicalOrbitRadiusM
  if (![r, data.flightAltitudeM, data.home.lng, data.home.lat, ...data.home.pos, ...data.home.lookAt,
        ...data.noFlyZones.flatMap(z => [...z.polygon.flat(), z.kind === 'HEIGHT_LIMIT' ? z.maxAltitudeM : 0])]
        .every(Number.isFinite) || r<=0) throw new Error('无效的飞行参数')
  const zones = activePolygons(data)
  const points = new Map<string | null, Vec3>([[null,[0, data.flightAltitudeM, 0]]])
  const chosen = data.fixedOrder.filter(id => mode==='FIXED' || requestedIds.includes(id))
  for (const id of chosen) {
    const p = pois.get(id)!
    if (![p.lat, p.lng, p.orbitRadius, p.orbitHeight, ...p.scenePos, ...p.lookAtOffset].every(Number.isFinite)
        || p.orbitRadius <= 0 || p.orbitHeight <= p.lookAtOffset[1]) throw new Error('无效的景点坐标或相机参数')
    const center = toLocal(p, data.home, data.flightAltitudeM)
    // Check the entire disk, not just a finite set of orbit samples.
    if (zones.some(poly => segmentIntersectsPolygon(center,center,poly,r+5))) {
      throw new Error(p.name + '的环绕范围与模拟限制区冲突')
    }
    points.set(id, [center[0]+r, center[1], center[2]])
  }

  const cache = new Map<string, Leg>()
  function getLeg(from: string | null, to: string | null): Leg {
    const key = JSON.stringify([from,to])
    if (!cache.has(key)) {
      // Canonical direction prevents tie-breaking in Dijkstra from changing costs across requests.
      const flip = to === null || (from !== null && from > to)
      const [a,b] = flip ? [to,from] : [from,to]
      const waypoints = detour(points.get(a)!, points.get(b)!, zones)
      const path = smoothPath(waypoints, zones)
      const distanceM = path.reduce((d,p,i) => i ? d + distance(path[i-1],p) : 0, 0)
      if (!Number.isFinite(distanceM) || distanceM <= tolerance) throw new Error('航点重合或距离无效')
      cache.set(JSON.stringify([a,b]), {from:a, to:b, phase:'CRUISE', waypoints, path, distanceM})
      cache.set(JSON.stringify([b,a]), {from:b, to:a, phase:a===null?'RTH':'CRUISE',
        waypoints: waypoints.slice().reverse(), path: path.slice().reverse(), distanceM})
    }
    return cache.get(key)!
  }
  const order = mode==='FIXED' ? chosen : optimize(chosen,(a,b) => getLeg(a,b).distanceM)
  const stops = [null, ...order, null]
  const legs = stops.slice(1).map((id,i) => getLeg(stops[i],id))
  return {mode, requestedIds, order, legs, campus:data}
}

export function planFixed(data: CampusData, selected: readonly string[] = data.fixedOrder): Plan {
  return plan(data, 'FIXED', selected)
}

export function planCustom(data: CampusData, selected: readonly string[]): Plan {
  return plan(data, 'CUSTOM', selected)
}

function orbit(p: POI, angle: number): { pos: Vec3; lookAt: Vec3 } {
  const [x,y,z] = p.scenePos, [dx,dy,dz] = p.lookAtOffset
  return { pos:[x+p.orbitRadius*Math.cos(angle), y+p.orbitHeight, z+p.orbitRadius*Math.sin(angle)],
           lookAt:[x+dx,y+dy,z+dz] }
}

// Two Catmull-Rom spans over the scene, with a raised midpoint and zero endpoint tangent.
function fly(a: Vec3, b: Vec3, u: number, lift: number): Vec3 {
  const mid = mix(a,b,.5)
  mid[1] += lift
  return u < .5 ? catmullRom(mid,a,mid,b,u*2) : catmullRom(a,mid,b,mid,u*2-1)
}

// Monotone arc-length cursor for the checked macro trajectory.
function along(leg: Leg) {
  const path = leg.path
  let i=1, accumulated=0
  return (u: number): Vec3 => {
    if (u>=1) return path[path.length-1]
    const s = leg.distanceM*u
    while (i < path.length-1 && accumulated+distance(path[i-1],path[i]) < s) {
      accumulated += distance(path[i-1],path[i])
      i++
    }
    return mix(path[i-1],path[i], (s-accumulated)/Math.max(1e-12,distance(path[i-1],path[i])))
  }
}

export function generateTrajectory(plan: Plan, fps = 30, model: FlightModel = DEFAULT_FLIGHT): CameraFrame[] {
  if (!Number.isFinite(fps) || fps < 1 || fps > 240) throw new RangeError('fps must be in [1,240]')
  const {campus} = plan
  const totals = computeTelemetry(plan, model)
  const frames: CameraFrame[] = []
  const byId = new Map(campus.pois.map(p => [p.id,p]))
  const at = (id: string | null) => id === null ? campus.home : orbit(byId.get(id)!,0)
  let time = 0
  function add(t: number, phase: CameraFrame['phase'], poiId: string | null, mapPos: Vec3,
               pos: Vec3, lookAt: Vec3) {
    const x=lookAt[0]-pos[0], y=lookAt[1]-pos[1], z=lookAt[2]-pos[2]
    const yaw = (Math.atan2(x,-z)*360/tau+360)%360
    const pitch = Math.atan2(y,Math.hypot(x,z))*360/tau
    frames.push({ t, phase, poiId, mapPos, pos, lookAt, yaw, pitch })
  }
  for (const leg of plan.legs) {
    const a = at(leg.from), b = at(leg.to), map = along(leg)
    const seconds = leg.distanceM/model.cruiseMps
    const count = Math.max(1, Math.ceil(seconds*fps))
    for (let i=0; i<count; i++) {
      const u = i/count
      add(time+seconds*u, leg.phase, leg.to, map(u), fly(a.pos,b.pos,u,1.9), fly(a.lookAt,b.lookAt,u,0))
    }
    time += seconds
    if (leg.to === null) {
      add(totals.durationS, 'RTH', null, map(1), b.pos, b.lookAt)
      continue
    }
    const poi = byId.get(leg.to)!
    const radius = campus.physicalOrbitRadiusM
    const center = toLocal(poi,campus.home,campus.flightAltitudeM)
    const duration = tau*radius/model.orbitMps
    const samples = Math.max(12, Math.ceil(duration*fps))
    // The exact 2π pose is shared with the first stationary capture frame.
    for (let i=0; i<samples; ++i) {
      const theta = tau*i/samples, pose = orbit(poi,theta)
      const location: Vec3 = [center[0]+radius*Math.cos(theta), center[1], center[2]+radius*Math.sin(theta)]
      add(time+duration*i/samples, 'ORBIT', poi.id, location, pose.pos, pose.lookAt)
    }
    time += duration
    const hold = Math.ceil(model.captureS*fps)
    for (let i=0; i<hold; i++) add(time+model.captureS*i/hold,'CAPTURE',poi.id,map(1),b.pos,b.lookAt)
    time += model.captureS
  }
  return frames
}
