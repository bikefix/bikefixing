/**
 * Pure client-side image processor (zero server-side Cloud Functions required).
 * - Crops to a user-selected aspect ratio with adjustable focal point (focusX, focusY)
 * - Resizes down to a maximum width (default 1024px) without upscaling
 * - Optionally converts to black & white (Rec. 601 grayscale)
 * - Automatically generates a tiny blur-up loading thumbnail (default 24px wide)
 */

export const ASPECT_RATIO_PRESETS = [
  { id: 'original', label: 'Original' },
  { id: '16:9', label: '16:9 (Wide)' },
  { id: '4:3', label: '4:3 (Standard)' },
  { id: '3:2', label: '3:2 (Photo)' },
  { id: '1:1', label: '1:1 (Square)' },
  { id: '4:5', label: '4:5 (Portrait)' },
  { id: 'custom', label: 'Custom' }
]

function clamp01(v) {
  const n = Number(v)
  if (!Number.isFinite(n)) return 0.5
  return Math.max(0, Math.min(1, n))
}

export function parseAspectRatio(preset = 'original', customW = 16, customH = 9) {
  const p = String(preset || 'original').trim().toLowerCase()
  if (!p || p === 'original' || p === 'free') return null
  if (p === 'custom') {
    const w = Number(customW)
    const h = Number(customH)
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
      return w / h
    }
    return null
  }
  const m = p.match(/^(\d+(?:\.\d+)?)\s*[:/]\s*(\d+(?:\.\d+)?)$/)
  if (m) {
    const w = Number(m[1])
    const h = Number(m[2])
    if (w > 0 && h > 0) return w / h
  }
  const num = Number(p)
  return Number.isFinite(num) && num > 0 ? num : null
}

export function computeCropRect(srcWidth, srcHeight, targetAspect, focusX = 0.5, focusY = 0.5) {
  const w = Math.max(1, Math.round(Number(srcWidth) || 1))
  const h = Math.max(1, Math.round(Number(srcHeight) || 1))
  if (!targetAspect || !Number.isFinite(targetAspect) || targetAspect <= 0) {
    return { sx: 0, sy: 0, sw: w, sh: h }
  }
  const fx = clamp01(focusX)
  const fy = clamp01(focusY)
  const srcAspect = w / h

  if (srcAspect > targetAspect) {
    const sw = Math.max(1, Math.min(w, Math.round(h * targetAspect)))
    const sx = Math.round((w - sw) * fx)
    return { sx, sy: 0, sw, sh: h }
  }
  const sh = Math.max(1, Math.min(h, Math.round(w / targetAspect)))
  const sy = Math.round((h - sh) * fy)
  return { sx: 0, sy, sw: w, sh }
}

export function computeTargetDimensions(
  cropWidth,
  cropHeight,
  maxWidth = 1024,
  maxHeight = null
) {
  const cw = Math.max(1, Math.round(Number(cropWidth) || 1))
  const ch = Math.max(1, Math.round(Number(cropHeight) || 1))
  const limitW = Math.max(1, Math.round(Number(maxWidth) || 1024))
  const limitH =
    maxHeight !== null && maxHeight !== undefined && Number(maxHeight) > 0
      ? Math.max(1, Math.round(Number(maxHeight)))
      : null
  const scaleW = cw > limitW ? limitW / cw : 1
  const scaleH = limitH && ch > limitH ? limitH / ch : 1
  const scale = Math.min(scaleW, scaleH)
  if (scale >= 1) {
    return { width: cw, height: ch }
  }
  return {
    width: Math.max(1, Math.round(cw * scale)),
    height: Math.max(1, Math.round(ch * scale))
  }
}

export function applyGrayscaleToImageData(imageData) {
  if (!imageData || !imageData.data) return imageData
  const data = imageData.data
  for (let i = 0; i < data.length; i += 4) {
    const lum = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2])
    data[i] = lum
    data[i + 1] = lum
    data[i + 2] = lum
  }
  return imageData
}

export function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    if (!file) {
      reject(new Error('No file provided'))
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => reject(new Error('Could not decode image'))
      img.src = reader.result
    }
    reader.onerror = () => reject(new Error('Could not read file'))
    reader.readAsDataURL(file)
  })
}

function renderCanvas(img, cropRect, width, height, grayscale, mimeType, quality) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    throw new Error('Canvas 2D context is not available')
  }
  ctx.drawImage(
    img,
    cropRect.sx,
    cropRect.sy,
    cropRect.sw,
    cropRect.sh,
    0,
    0,
    width,
    height
  )
  if (grayscale) {
    const imgData = ctx.getImageData(0, 0, width, height)
    applyGrayscaleToImageData(imgData)
    ctx.putImageData(imgData, 0, 0)
  }
  const dataUrl = canvas.toDataURL(mimeType, quality)
  return { canvas, dataUrl }
}

function canvasToBlob(canvas, mimeType, quality) {
  return new Promise((resolve) => {
    if (typeof canvas.toBlob === 'function') {
      canvas.toBlob((blob) => resolve(blob), mimeType, quality)
    } else {
      resolve(null)
    }
  })
}

export async function processImageSource(img, options = {}) {
  const maxWidth = Math.min(1024, Math.max(1, Number(options.maxWidth) || 1024))
  const maxHeight =
    options.maxHeight !== undefined && options.maxHeight !== null && Number(options.maxHeight) > 0
      ? Math.min(1024, Math.max(1, Number(options.maxHeight)))
      : null
  const mediumMaxWidth = Math.min(maxWidth, Math.max(64, Number(options.mediumWidth) || 512))
  const thumbMaxWidth = Math.max(8, Math.min(64, Number(options.thumbWidth) || 20))
  const grayscale = Boolean(options.grayscale)
  const mimeType = options.mimeType || 'image/jpeg'
  const quality = Number.isFinite(Number(options.quality)) ? Number(options.quality) : 0.84
  const targetAspect = parseAspectRatio(
    options.aspectRatio,
    options.customRatioW,
    options.customRatioH
  )

  const srcWidth = img.naturalWidth || img.width || 1
  const srcHeight = img.naturalHeight || img.height || 1
  const cropRect = computeCropRect(
    srcWidth,
    srcHeight,
    targetAspect,
    options.focusX ?? 0.5,
    options.focusY ?? 0.5
  )
  const mainDims = computeTargetDimensions(cropRect.sw, cropRect.sh, maxWidth, maxHeight)
  const mediumDims = computeTargetDimensions(cropRect.sw, cropRect.sh, mediumMaxWidth, maxHeight)
  const thumbDims = computeTargetDimensions(cropRect.sw, cropRect.sh, thumbMaxWidth, thumbMaxWidth)

  const main = renderCanvas(
    img,
    cropRect,
    mainDims.width,
    mainDims.height,
    grayscale,
    mimeType,
    quality
  )
  const needsSeparateMedium = mediumDims.width < mainDims.width
  const medium = needsSeparateMedium
    ? renderCanvas(
        img,
        cropRect,
        mediumDims.width,
        mediumDims.height,
        grayscale,
        mimeType,
        quality
      )
    : main
  const thumb = renderCanvas(
    img,
    cropRect,
    thumbDims.width,
    thumbDims.height,
    grayscale,
    mimeType,
    0.45
  )
  const blob = await canvasToBlob(main.canvas, mimeType, quality)
  const blob512 = needsSeparateMedium ? await canvasToBlob(medium.canvas, mimeType, quality) : blob

  return {
    dataUrl: main.dataUrl,
    blob,
    dataUrl512: medium.dataUrl,
    blob512,
    thumbnailDataUrl: thumb.dataUrl,
    width: mainDims.width,
    height: mainDims.height,
    mediumWidth: mediumDims.width,
    mediumHeight: mediumDims.height,
    thumbWidth: thumbDims.width,
    thumbHeight: thumbDims.height,
    grayscale,
    aspectRatio: options.aspectRatio || 'original',
    cropRect
  }
}

export async function processImageFile(file, options = {}) {
  const img = await loadImageFromFile(file)
  return processImageSource(img, options)
}
