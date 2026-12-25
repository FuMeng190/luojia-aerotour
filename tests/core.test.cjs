const test = require('node:test')
const assert = require('node:assert/strict')
const {readFileSync} = require('node:fs')
const {createHash} = require('node:crypto')
const path = require('node:path')
const {planFixed,planCustom,generateTrajectory,activePolygons,detour,segmentIntersectsPolygon,
  catmullRom,toLocal,toGeo,computeTelemetry,DEFAULT_FLIGHT,evaluatePhoto} = require('./.build')
const data = require('../data/whu_pois.json')
const manifest = require('../public/models/manifest.json')
const ids = data.fixedOrder
const subsets = Array.from({length:63},(_,i) => ids.filter((_,j) => (i+1)&(1<<j)))
const fixed = planFixed(data)
const base = computeTelemetry(fixed)
const plans = subsets.map(s => planCustom(data,s))
const near = (a,b,tol=1e-6) => assert.ok(Math.abs(a-b)<tol, a+' vs '+b)
const gap = (a,b) => Math.hypot(...a.map((v,i) => v-b[i]))
const allFinite = x => assert.ok(Object.values(x).every(Number.isFinite))
const zones = activePolygons(data)

test('实际二进制、清单、锚点、POI 与样图一致', () => {
  const bytes = readFileSync(path.join(__dirname,'../public/models/scene.splat'))
  assert.equal(bytes.length,manifest.sizeBytes)
  assert.equal(bytes.length,manifest.gaussianCount*32)
  assert.equal(createHash('sha256').update(bytes).digest('hex'),manifest.sha256)
  assert.equal(data.modelSha256,manifest.sha256)
  assert.ok(bytes.length>=15e6 && bytes.length<=80e6)
  assert.equal(manifest.anchors.length,6)
  const lo=[Infinity,Infinity,Infinity],hi=lo.map(x=>-x)
  for(let i=0;i<bytes.length;i+=32) {
    for(let j=0;j<3;j++) {
      const v = bytes.readFloatLE(i+4*j), scale=bytes.readFloatLE(i+12+4*j)
      lo[j]=Math.min(lo[j],v); hi[j]=Math.max(hi[j],v)
      assert.ok(Number.isFinite(v) && Number.isFinite(scale) && scale>0)
    }
  }
  assert.deepEqual(lo,manifest.bounds.min)
  assert.deepEqual(hi,manifest.bounds.max)
  for(const a of manifest.anchors) {
    const p=data.pois.find(p=>p.id===a.id)
    for (const key of Object.keys(a)) assert.deepEqual(a[key],p[key])
    assert.ok(a.scenePos.every((x,j)=>x>=lo[j] && x<=hi[j]))
    assert.ok(p.narrationSeconds>=15 && p.narrationSeconds<=20)
    assert.ok(a.nearbyGaussians>1000)
  }
  const imgs=require('../public/sample_aerial/index.json').images
  assert.ok(imgs.length>=4 && imgs.length<=6)
  for (const img of imgs) {
    const raw=readFileSync(path.join(__dirname,'../public/sample_aerial',img.file))
    assert.equal(createHash('sha256').update(raw).digest('hex'),img.sha256)
  }
})

test('局部投影往返与地理单位',()=>{
  for (const p of data.pois) {
    const q=toGeo(toLocal(p,data.home,108),data.home)
    near(q.lat,p.lat,1e-10); near(q.lng,p.lng,1e-10)
  }
  near(toLocal({lat:data.home.lat,lng:data.home.lng+.001},data.home,0)[0],96, .2)
})

test('交叉、贴边、顶点、共线、点包含、零长和不相交',()=>{
  const p=[[0,0,0],[10,0,0],[10,0,10],[0,0,10]]
  const hit=(a,b) => segmentIntersectsPolygon([a[0],9,a[1]],[b[0],9,b[1]],p)
  assert.ok(hit([-1,1],[12,1]) && hit([1,1],[2,2]) && hit([-1,-1],[0,0]))
  assert.ok(hit([-1,0],[7,0]) && hit([0,3],[0,3]) && !hit([12,10],[13,10]))
  assert.ok(!hit([11,0],[11,9]))
})

test('绕飞多障碍、限高阈值与不可达情况',()=>{
  const boxes=[10,45].map(x=>[[x,0,-7],[x+12,0,-7],[x+12,0,7],[x,0,7]])
  const w=detour([0,0,0],[80,0,0],boxes)
  assert.ok(w.length>2)
  w.slice(1).forEach((p,i)=>boxes.forEach(poly=>assert.ok(!segmentIntersectsPolygon(w[i],p,poly,5))))
  assert.equal(activePolygons({...data,flightAltitudeM:80}).length,1)
  assert.equal(zones.length,2)
  assert.throws(()=>detour([12,0,0],[80,0,0],boxes))
  assert.throws(()=>planCustom({...data,physicalOrbitRadiusM:900},ids))
})

test('三维 Catmull-Rom 端点和中点',()=>{
  const a=[0,0,0],b=[1,3,2],c=[2,3,4],d=[3,0,6]
  assert.deepEqual(catmullRom(a,b,c,d,0),b)
  assert.deepEqual(catmullRom(a,b,c,d,1),c)
  assert.deepEqual(catmullRom(a,b,c,d,.5),[1.5,3.375,3])
})

test('全部 62 个非空真子集严格缩短，全选不劣，覆盖全部需求',()=>{
  assert.deepEqual(fixed.order,ids)
  assert.deepEqual(planFixed(data,[ids[1]]).order,ids)
  assert.equal(plans.length,63)
  plans.forEach((plan,i)=>{
    const m=computeTelemetry(plan)
    allFinite(m)
    assert.equal(m.coveragePct,100)
    near(m.campusCoveragePct,100*subsets[i].length/6)
    assert.deepEqual(new Set(plan.order),new Set(subsets[i]))
    for (const key of ['distanceM','durationS','energyWh','batteryPct']) {
      assert.ok(i===62 ? m[key]<=base[key] : m[key]<base[key])
    }
  })
})

test('全选 TSP 对照穷举 720 种闭合顺序',()=>{
  const costs = new Map()
  for(const plan of plans) for(const leg of plan.legs) {
    costs.set([leg.from,leg.to].join(),leg.distanceM)
    costs.set([leg.to,leg.from].join(),leg.distanceM)
  }
  let best=Infinity,n=0
  function visit(last,left,total) {
    if(!left.length){ n++;best=Math.min(best,total+costs.get([last,null].join()));return }
    for(const p of left)visit(p,left.filter(id=>id!==p),total+costs.get([last,p].join()))
  }
  visit(null,ids,0)
  assert.equal(n,720)
  near(computeTelemetry(plans[62]).cruiseM,best)
})

test('固定与全部定制航线的绕飞、平滑、环绕和返航无穿区或 NaN',()=>{
  assert.ok(fixed.legs.some(l=>l.waypoints.length>2 && l.path.length>l.waypoints.length))
  for (const plan of [fixed,...plans]) {
    for (const leg of plan.legs) {
      for(let j=1;j<leg.path.length;j++) for(const z of zones) {
        assert.ok(!segmentIntersectsPolygon(leg.path[j-1],leg.path[j],z,5))
      }
    }
    const frames=generateTrajectory(plan,3)
    assert.deepEqual(new Set(frames.map(f=>f.phase)),new Set(['CRUISE','ORBIT','CAPTURE','RTH']))
    near(frames.at(-1).t,computeTelemetry(plan).durationS)
    assert.deepEqual(frames.at(-1).pos,data.home.pos)
    assert.deepEqual(frames.at(-1).mapPos,[0,108,0])
    frames.forEach((f,i)=>{
      assert.ok([f.t,f.yaw,f.pitch,...f.mapPos,...f.lookAt,...f.pos].every(Number.isFinite))
      assert.ok(f.pitch<0 && f.pitch>=-90 && f.yaw>=0 && f.yaw<360)
      if(!i)return
      const prev=frames[i-1]
      assert.ok(f.t>prev.t)
      for(const z of zones)assert.ok(!segmentIntersectsPolygon(prev.mapPos,f.mapPos,z))
    })
  }
})

test('真实时标下相机连续，360° 对准锚点并定点拍照',()=>{
  const frames=generateTrajectory(fixed,30)
  frames.slice(1).forEach((f,i)=>assert.ok(gap(f.pos,frames[i].pos)<.1))
  for(const p of data.pois) {
    const orbit=frames.filter(f=>f.phase==='ORBIT' && f.poiId===p.id)
    const capture=frames.filter(f=>f.phase==='CAPTURE' && f.poiId===p.id)
    near(capture.length,60)
    near(gap(orbit[0].pos,capture[0].pos),0)
    let degrees=0
    orbit.forEach((f,i)=>{
      const x=f.pos[0]-p.scenePos[0],z=f.pos[2]-p.scenePos[2]
      near(Math.hypot(x,z),p.orbitRadius)
      near(f.pos[1]-p.scenePos[1],p.orbitHeight)
      near(f.lookAt[1],p.scenePos[1]+p.lookAtOffset[1])
      degrees+=((orbit[i+1]??capture[0]).yaw-f.yaw+360)%360
    })
    near(degrees,360)
  }
})

test('功率积分、返航、悬停、容量换算及非默认速度',()=>{
  allFinite(base)
  near(base.orbitM,6*2*Math.PI*12)
  near(base.durationS,base.cruiseM/8+base.orbitM/3+12)
  near(base.energyWh,(165*base.cruiseS+185*base.orbitS+175*12)/3600)
  near(base.batteryPct,100*base.energyWh/60)
  const model={...DEFAULT_FLIGHT,cruiseMps:6,orbitMps:2,captureS:1.75}
  near(generateTrajectory(fixed,5,model).at(-1).t,computeTelemetry(fixed,model).durationS)
})

test('拒绝坏输入，重复 ID 去重',()=>{
  assert.throws(()=>planCustom(data,[]))
  assert.throws(()=>planCustom(data,['unknown']))
  assert.throws(()=>computeTelemetry(fixed,{...DEFAULT_FLIGHT,orbitMps:0}))
  assert.throws(()=>generateTrajectory(fixed,NaN))
  assert.deepEqual(planCustom(data,['gate','gate']).order,['gate'])
})

test('照片评分覆盖曝光、锐度、构图及极小图',()=>{
  function photo(w,h,fn) {
    const data=new Uint8ClampedArray(w*h*4)
    for (let y=0;y<h;y++)for(let x=0;x<w;x++) {
      const c=fn(x,y)
      data.set([c,c,c,255],4*(y*w+x))
    }
    return evaluatePhoto({data,width:w,height:h})
  }
  const dark=photo(1,1,()=>0), flat=photo(40,40,()=>128)
  const box=c=>photo(120,120,(x,y)=>Math.abs(x-c)<10 && Math.abs(y-c)<10 ? 230 : 110)
  allFinite(dark);allFinite(flat);allFinite(box(40))
  assert.equal(dark.total,0)
  assert.equal(flat.sharpness,0)
  assert.ok(flat.exposure>99 && box(40).sharpness>flat.sharpness)
  assert.ok(box(40).composition>box(60).composition)
  for(const k of ['exposure','sharpness','total','composition'])assert.ok(box(40)[k]>=0 && box(40)[k]<=100)
  assert.throws(()=>evaluatePhoto({width:1,height:2,data:[]}))
})
