import type { PhotoScore } from './types'

const percent = (x: number) => Math.max(0, Math.min(100, x*100))

/** RGBA in sRGB bytes. Edge saliency is a composition proxy, not object detection. */
export function evaluatePhoto(image: ImageData): PhotoScore {
  const {width:w, height:h, data} = image
  if (![w,h].every(n => Number.isInteger(n) && n>0) || data.length !== w*h*4) {
    throw new RangeError('无效的 RGBA 影像')
  }
  const luminance = new Float32Array(w*h)
  let sum = 0, clipped = 0
  for (let i=0; i<w*h; i++) {
    const j=i*4
    const v=(.2126*data[j]+.7152*data[j+1]+.0722*data[j+2])*data[j+3]/255
    luminance[i]=v
    sum+=v
    if (v<=8 || v>=247) clipped++
  }
  const exposure = percent((1-Math.abs(sum/(w*h)-127.5)/127.5)*(1-clipped/(w*h)))
  let count=0, lapSum=0, squares=0, saliency=0, cx=0, cy=0
  for (let y=1; y<h-1; y++) {
    for (let x=1; x<w-1; x++) {
      const i=y*w+x
      const lap=luminance[i-1]+luminance[i+1]+luminance[i-w]+luminance[i+w]-4*luminance[i]
      lapSum+=lap
      squares+=lap*lap
      count++
      const dx=luminance[i+1]-luminance[i-1], dy=luminance[i+w]-luminance[i-w]
      const edge=dx*dx+dy*dy
      saliency+=edge
      cx+=edge*(x+.5)
      cy+=edge*(y+.5)
    }
  }
  const laplacianVariance = count ? Math.max(0,squares/count-(lapSum/count)**2) : 0
  const sharpness = percent(laplacianVariance/(laplacianVariance+120))
  const third = (t:number) => Math.min(Math.abs(t-1/3), Math.abs(t-2/3))
  const d2=saliency ? third(cx/saliency/w)**2+third(cy/saliency/h)**2 : Infinity
  const composition=percent(Math.exp(-d2/(2*.17**2)))
  return {laplacianVariance, sharpness, exposure, composition,
    total: Math.min(100,.45*sharpness+.30*exposure+.25*composition)}
}
