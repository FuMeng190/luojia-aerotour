// Optional isolated GPU smoke test. No development server or changes to the application.
const puppeteer = require('puppeteer-core')
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '..')
const three = path.join(root, 'node_modules/three')
const model = process.argv[2] || path.join(root, 'public/models/whu_campus_blender_full.glb')
const meta = JSON.parse(fs.readFileSync(model.replace(/\.glb$/, '.json')))
async function check() {
  const browser = await puppeteer.launch({executablePath: '/usr/bin/google-chrome', headless: true,
    args: ['--enable-gpu', '--use-angle=gl', '--disable-background-networking', '--disable-component-update']})
  try {
    const page = await browser.newPage()
    await page.setViewport({width: 1920, height: 1080, deviceScaleFactor: 1})
    await page.setRequestInterception(true)
    page.on('request', req => {
      if (req.url().startsWith('blob:') || req.url().startsWith('data:')) return req.continue()
      const url = new URL(req.url())
      if (url.origin !== 'http://localhost') return req.abort()
      if (url.pathname === '/') return req.respond({contentType:'text/html',
        body:'<script type="importmap">{"imports":{"three":"/build/three.module.js"}}</script>'})
      if (url.pathname === '/campus.glb') return req.respond({contentType:'model/gltf-binary',body:fs.readFileSync(model)})
      const local = path.resolve(three,'.'+url.pathname)
      if (!local.startsWith(three+path.sep) || !fs.existsSync(local)) return req.abort()
      return req.respond({contentType:'application/javascript',body:fs.readFileSync(local)})
    })
    await page.goto('http://localhost')
    const stats = await page.evaluate(async (meta, low) => {
      const T = await import('three')
      const {GLTFLoader}=await import('/examples/jsm/loaders/GLTFLoader.js')
      const renderer = new T.WebGLRenderer({antialias:true})
      renderer.setSize(1920,1080)
      const gl = renderer.getContext()
      const ext = gl.getExtension('WEBGL_debug_renderer_info')
      const gpu = ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)
      const {scene} = await new GLTFLoader().loadAsync('/campus.glb')
      scene.updateMatrixWorld(true)
      const ray = new T.Raycaster()
      let maxError=0
      for (const p of meta.pois) {
        const marker=scene.getObjectByName(p.node)
        if (!marker || marker.position.distanceTo(new T.Vector3(...p.scenePos))*50>.001) throw Error('Anchor '+p.id)
        const [x,y,z] = p.surfaceScenePos
        ray.set(new T.Vector3(x,5,z),new T.Vector3(0,-1,0))
        const first=ray.intersectObject(scene,true)[0]
        if (!first) throw Error('No hit '+p.id)
        maxError=Math.max(maxError,Math.abs(first.point.y-y)*50)
      }
      const camera=new T.PerspectiveCamera(meta.initialView.fov,16/9,.02,130)
      const sun=new T.DirectionalLight(0xfff0d8,2.25)
      sun.position.set(-2,4,3)
      scene.add(new T.HemisphereLight(0xffffff,0x949798,1.8),sun)
      const target=new T.Vector3(...meta.initialView.lookAt)
      const start=new T.Vector3(...meta.initialView.position)
      camera.position.copy(start)
      camera.lookAt(target)
      camera.updateMatrixWorld()
      const v=new T.Vector3()
      const visible=meta.pois.filter(p=>{
        v.fromArray(p.labelScenePos).project(camera)
        return Math.max(Math.abs(v.x),Math.abs(v.y),Math.abs(v.z))<=1
      }).length
      const canopy=scene.getObjectByName('Canopy')
      if(!canopy || !canopy.material.map || !canopy.material.alphaTest ||
         !canopy.material.vertexColors || canopy.material.side!==T.DoubleSide) throw Error('Canopy setup')
      const times=[]
      if(low) {
        target.set(.50,.52,-3.80)
        start.set(-.2,.84,-1.8)
      }
      const up=new T.Vector3(0,1,0)
      for(let i=-30;i<=180;i++){
        await new Promise(resolve=>requestAnimationFrame(resolve))
        if (i>=0) times.push(performance.now())
        camera.position.copy(start).sub(target).applyAxisAngle(up,i*.0035).add(target)
        camera.lookAt(target)
        renderer.render(scene,camera)
      }
      const dt = times.slice(1).map((t,i)=>t-times[i]).sort((a,b)=>a-b)
      return {view:low?"grove":"campus",three:T.REVISION, gpu,visible,maxError, viewport:'1920x1080 MSAA',frames:times.length-1,
              fps:180000/(times.at(-1)-times[0]),p95ms:dt[Math.ceil(.95*dt.length)-1],
              calls:renderer.info.render.calls,triangles:renderer.info.render.triangles,glError:gl.getError()}
    },meta,process.argv.includes("--low"))
    console.log(JSON.stringify(stats,null,2))
    if (stats.visible!==10 || stats.maxError>.001 || stats.glError || (stats.view==="campus" && stats.triangles!==meta.triangles))
      throw Error('GPU checks failed')
  } finally { await browser.close() }
}
check().catch(e=>{console.error(e);process.exitCode=1})
