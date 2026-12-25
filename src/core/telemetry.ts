import type { FlightModel, Plan, Telemetry } from './types'

export const DEFAULT_FLIGHT: Readonly<FlightModel> = Object.freeze({
  cruiseMps: 8, orbitMps: 3, captureS: 2,
  cruiseW: 165, orbitW: 185, hoverW: 175, batteryWh: 60
})

export function computeTelemetry(plan: Plan, model: FlightModel = DEFAULT_FLIGHT): Telemetry {
  for (const key of Object.keys(DEFAULT_FLIGHT) as (keyof FlightModel)[]) {
    if (!(Number.isFinite(model[key]) && model[key] > 0)) throw new RangeError(key)
  }
  const cruiseM = plan.legs.reduce((sum, l) => sum+l.distanceM, 0)
  const visited = new Set(plan.order)
  const orbitM = visited.size*2*Math.PI*plan.campus.physicalOrbitRadiusM
  const cruiseS = cruiseM/model.cruiseMps, orbitS = orbitM/model.orbitMps
  const captureS = visited.size*model.captureS
  const energyWh = (cruiseS*model.cruiseW + orbitS*model.orbitW + captureS*model.hoverW)/3600
  const coveragePct = 100 * plan.requestedIds.filter(id => visited.has(id)).length / plan.requestedIds.length
  return { cruiseM, orbitM, distanceM: cruiseM+orbitM, cruiseS, orbitS, captureS,
    durationS: cruiseS+orbitS+captureS, energyWh, batteryPct: 100*energyWh/model.batteryWh,
    coveragePct, campusCoveragePct: 100*visited.size/plan.campus.pois.length }
}
