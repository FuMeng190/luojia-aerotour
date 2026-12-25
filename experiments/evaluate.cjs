// Python owns enumeration/plotting. All route and metric calculations run in the TS library.
const {readFileSync} = require('node:fs')
const core = require('../tests/.build')
const {campus, combinations, example} = JSON.parse(readFileSync(0,'utf8'))
const xy = ([x,,z]) => [x,-z]
const project = (point) => xy(core.toLocal(point,campus.home,campus.flightAltitudeM))
const metric = plan => ({...core.computeTelemetry(plan),
  detours:plan.legs.reduce((n,l)=>n+l.waypoints.length-2,0),
  order:plan.order.join('|')})
const route = plan => plan.legs.map(l=>({
  to:l.to, from:l.from, path:l.path.map(xy), via:l.waypoints.map(xy)
}))
const results = combinations.map(ids=>{
  const fixed=core.planFixed(campus,ids), custom=core.planCustom(campus,ids)
  const sameSet=core.planFixed({...campus,pois:campus.pois.filter(p=>ids.includes(p.id)),
    fixedOrder:campus.fixedOrder.filter(id=>ids.includes(id))},ids)
  return {ids, fixed:metric(fixed),custom:metric(custom),retained:metric(sameSet)}
})
const map = { fixed:route(core.planFixed(campus,example)), custom:route(core.planCustom(campus,example)),
  spots:campus.pois.map(p=>({...p,xy:project(p)})),
  polygons:core.activePolygons(campus).map(poly=>poly.map(xy)),
  factors:project({lat:campus.home.lat+1,lng:campus.home.lng+1}) }
process.stdout.write(JSON.stringify({results,map,model:core.DEFAULT_FLIGHT}))
