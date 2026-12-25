import type { CampusData, GeoPoint, LngLat, Vec3 } from './types'

const rad = Math.PI / 180
const eps = 1e-7
const clearance = 5

// Local linearization of the WGS84 ellipsoid at home (short campus routes).
function scales(origin: GeoPoint): [number, number] {
  const phi = origin.lat * rad, e2 = 6.69437999014e-3
  const k = 1 - e2 * Math.sin(phi) ** 2
  const a = 6378137 * rad
  return [a * Math.cos(phi) / Math.sqrt(k), a * (1 - e2) / k ** 1.5]
}

export function toLocal(point: GeoPoint, origin: GeoPoint, altitudeM: number): Vec3 {
  const [east, north] = scales(origin)
  return [(point.lng - origin.lng) * east, altitudeM, (origin.lat - point.lat) * north]
}

export function toGeo(p: Vec3, origin: GeoPoint): GeoPoint {
  const [east, north] = scales(origin)
  return { lng: origin.lng + p[0] / east, lat: origin.lat - p[2] / north }
}

export const distance = (a: Vec3, b: Vec3) =>
  Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])

export function mix(a: Vec3, b: Vec3, u: number): Vec3 {
  return [a[0]+(b[0]-a[0])*u, a[1]+(b[1]-a[1])*u, a[2]+(b[2]-a[2])*u]
}

export function catmullRom(a: Vec3, b: Vec3, c: Vec3, d: Vec3, t: number): Vec3 {
  const f = (i: number) => b[i] + t * .5 * (c[i] - a[i] + t *
    (2*a[i] - 5*b[i] + 4*c[i] - d[i] + t*(3*(b[i]-c[i]) + d[i]-a[i])))
  return [f(0), f(1), f(2)]
}

export function activePolygons(data: CampusData): Vec3[][] {
  return data.noFlyZones.filter(z => z.kind === 'NO_FLY' || data.flightAltitudeM > z.maxAltitudeM)
    .map(z => {
      if (z.polygon.length < 3) throw new Error('区域至少需要三个顶点')
      return z.polygon.map(([lng, lat]: LngLat) => toLocal({lng, lat}, data.home, data.flightAltitudeM))
    })
}

function pointEdge(p: Vec3, a: Vec3, b: Vec3): number {
  const x = b[0]-a[0], z = b[2]-a[2]
  const t = Math.max(0, Math.min(1, ((p[0]-a[0])*x + (p[2]-a[2])*z) / (x*x+z*z || 1)))
  return Math.hypot(p[0]-a[0]-x*t, p[2]-a[2]-z*t)
}

function side(a: Vec3, b: Vec3, p: Vec3) {
  return (b[0]-a[0])*(p[2]-a[2]) - (b[2]-a[2])*(p[0]-a[0])
}

// Closed boundaries, including collinear overlaps, containment and degenerate segments.
export function segmentIntersectsPolygon(a: Vec3, b: Vec3, poly: Vec3[], margin = 0): boolean {
  let inside = false
  for (let i = 0; i < poly.length; ++i) {
    const p = poly[i], q = poly[(i+1) % poly.length]
    if (side(a,b,p)*side(a,b,q) < 0 && side(p,q,a)*side(p,q,b) < 0) return true
    if (Math.min(pointEdge(a,p,q), pointEdge(b,p,q), pointEdge(p,a,b), pointEdge(q,a,b)) <= margin+eps) return true
    if ((p[2] > a[2]) !== (q[2] > a[2]) &&
        a[0] < p[0] + (q[0]-p[0])*(a[2]-p[2])/(q[2]-p[2])) inside = !inside
  }
  return inside
}

function blocked(a: Vec3, b: Vec3, zones: Vec3[][]) {
  return zones.some(poly => segmentIntersectsPolygon(a, b, poly, clearance))
}

// Visibility graph with external candidates at polygon corners. All arcs are
// tested against all active polygons, including the edges between detours.
export function detour(start: Vec3, end: Vec3, zones: Vec3[][]): Vec3[] {
  if (!blocked(start, end, zones)) return [start, end]
  if (blocked(start,start,zones) || blocked(end,end,zones)) throw new Error('航点在模拟限制区或缓冲带内')
  const nodes: Vec3[] = [start, end]
  for (const poly of zones) {
    for (const v of poly) {
      for (let j=0; j<8; j++) {
        const t = j*Math.PI/4
        const point: Vec3 = [v[0]+13*Math.cos(t), v[1], v[2]+13*Math.sin(t)]
        if (!blocked(point,point,zones)) nodes.push(point)
      }
    }
  }
  const cost = nodes.map(() => Infinity), prev = nodes.map(() => -1)
  const done = new Set<number>()
  cost[0] = 0
  while (true) {
    let i = -1
    for (let j=0; j<nodes.length; j++) {
      if (!done.has(j) && cost[j] < (i < 0 ? Infinity : cost[i])) i = j
    }
    if (i === -1) throw new Error('未找到可通行的绕飞路径')
    if (i === 1) break
    done.add(i)
    for (let j=0; j<nodes.length; j++) {
      if (done.has(j)) continue
      const next = cost[i] + distance(nodes[i], nodes[j])
      if (next < cost[j] && !blocked(nodes[i], nodes[j], zones)) {
        cost[j] = next
        prev[j] = i
      }
    }
  }
  const path: Vec3[] = []
  for (let i=1; i!==-1; i=prev[i]) path.push(nodes[i])
  return path.reverse()
}

// Sample the complete curve, then reduce curvature where overshoot would cut a corner.
// The planner and telemetry use this very polyline, including fallback segments.
export function smoothPath(points: Vec3[], zones: Vec3[][]): Vec3[] {
  if (points.length === 2) return points.slice()
  for (const weight of [1, .5, .25, .125]) {
    const result = [points[0]]
    let valid = true
    for (let i=0; i+1<points.length && valid; ++i) {
      const a = points[i-1] ?? points[i], b = points[i], c = points[i+1], d = points[i+2] ?? c
      const n = Math.max(12, Math.ceil((distance(a,b)+distance(b,c)+distance(c,d))/5))
      for (let k=1; k<=n; ++k) {
        const t = k/n
        const next = k === n ? c : mix(mix(b,c,t), catmullRom(a,b,c,d,t), weight)
        if (blocked(result[result.length-1], next, zones)) { valid = false; break }
        result.push(next)
      }
    }
    if (valid) return result
  }
  return points.slice()
}
