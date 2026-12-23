// Web Worker for parallel image resizing, quantization, and WebP/AVIF/JPEG/PNG encoding.
// Loaded as an ES module: new Worker('./worker.js', { type: 'module' })

let webpEncode = null;
let avifEncode = null;
let avifError = null;
let upngEncode = null;

const PNG_PALETTE_STEPS = [2, 4, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256];

async function loadWebp() {
  if (webpEncode !== null) return webpEncode;
  try {
    const mod = await import('https://esm.sh/@jsquash/webp@1.4.0');
    webpEncode = mod.encode;
  } catch {
    webpEncode = false;
  }
  return webpEncode;
}

async function loadAvif() {
  if (avifEncode !== null) return avifEncode;
  try {
    const mod = await import('https://esm.sh/@jsquash/avif@1.3.0');
    avifEncode = mod.encode;
  } catch (err) {
    avifError = err?.message || String(err);
    avifEncode = false;
  }
  return avifEncode;
}

async function loadUpng() {
  if (upngEncode !== null) return upngEncode;
  try {
    const mod = await import('https://esm.sh/upng-js@2.1.0');
    const enc = mod.encode || mod.default?.encode;
    upngEncode = typeof enc === 'function' ? enc : false;
  } catch {
    upngEncode = false;
  }
  return upngEncode;
}

function bytesToBase64(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function makeDataUri(bytes, fmt) {
  return `data:image/${fmt};base64,${bytesToBase64(bytes)}`;
}

function resizeImageData(imgData, scale) {
  const w = Math.max(1, Math.round(imgData.width * scale));
  const h = Math.max(1, Math.round(imgData.height * scale));
  if (w === imgData.width && h === imgData.height) return imgData;

  const src = new OffscreenCanvas(imgData.width, imgData.height);
  src.getContext('2d').putImageData(imgData, 0, 0);

  const dst = new OffscreenCanvas(w, h);
  const ctx = dst.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h);
}

function quantizeMonoAlpha(imgData, rgb, levels) {
  const out = new ImageData(new Uint8ClampedArray(imgData.data.length), imgData.width, imgData.height);
  const src = imgData.data;
  const dst = out.data;
  const step = 255 / (levels - 1);
  const [r, g, b] = rgb;
  for (let i = 0; i < src.length; i += 4) {
    const a = Math.round(Math.round(src[i + 3] / step) * step);
    dst[i] = r;
    dst[i + 1] = g;
    dst[i + 2] = b;
    dst[i + 3] = a;
  }
  return out;
}

// Encode only the alpha matte as an opaque grayscale image; an SVG filter
// recolours it to the constant ink colour and turns the luminance into alpha.
function alphaToMaskImageData(imgData) {
  const out = new ImageData(new Uint8ClampedArray(imgData.data.length), imgData.width, imgData.height);
  const src = imgData.data;
  const dst = out.data;
  for (let i = 0; i < src.length; i += 4) {
    const a = src[i + 3];
    dst[i] = a;
    dst[i + 1] = a;
    dst[i + 2] = a;
    dst[i + 3] = 255;
  }
  return out;
}

// Direct-color version of the ink mask for standalone PNG output (raster inputs).
function colorizeMonoMask(imgData, rgb) {
  const [r, g, b] = rgb || [0, 0, 0];
  const out = new ImageData(new Uint8ClampedArray(imgData.data.length), imgData.width, imgData.height);
  const src = imgData.data;
  const dst = out.data;
  for (let i = 0; i < src.length; i += 4) {
    dst[i] = r;
    dst[i + 1] = g;
    dst[i + 2] = b;
    dst[i + 3] = src[i + 3];
  }
  return out;
}

async function encodeCanvasBlob(imgData, mime, quality) {
  const c = new OffscreenCanvas(imgData.width, imgData.height);
  c.getContext('2d').putImageData(imgData, 0, 0);
  const blob = await c.convertToBlob({ type: mime, quality: quality / 100 });
  return new Uint8Array(await blob.arrayBuffer());
}

async function encodeWebp(imgData, quality, alphaQuality = 100, lossless = false) {
  const enc = await loadWebp();
  if (enc) {
    const buf = await enc(imgData, {
      quality,
      alpha_quality: alphaQuality,
      lossless: lossless ? 1 : 0,
      method: 4,
    });
    return new Uint8Array(buf);
  }
  // Fallback to native OffscreenCanvas WebP (lossy only)
  if (lossless) return null;
  return encodeCanvasBlob(imgData, 'image/webp', quality);
}

async function encodeAvif(imgData, quality) {
  const enc = await loadAvif();
  if (!enc) throw new Error('AVIF encoder failed to load: ' + (avifError || 'unavailable'));
  const buf = await enc(imgData, {
    cqLevel: Math.round(63 - (quality / 100) * 63),
    speed: STATE?.isMobile ? 8 : 6,
  });
  return new Uint8Array(buf);
}

async function encodeJpeg(imgData, quality) {
  // Flatten onto white just in case (only used for opaque images)
  return encodeCanvasBlob(imgData, 'image/jpeg', quality);
}

async function encodePng(imgData, cnum = 0) {
  const enc = await loadUpng();
  if (enc) {
    const buf = imgData.data.buffer.slice(
      imgData.data.byteOffset,
      imgData.data.byteOffset + imgData.data.byteLength
    );
    return new Uint8Array(enc([buf], imgData.width, imgData.height, cnum));
  }
  // Fallback to native OffscreenCanvas PNG (lossless only)
  if (cnum > 0) return null;
  return encodeCanvasBlob(imgData, 'image/png', 100);
}

// Worker state initialized once per job
let STATE = null;

function assemble(payloads, template = STATE.template) {
  let s = template;
  for (const [idx, { bytes, fmt }] of Object.entries(payloads)) {
    s = s.replace(`@@IMG_${idx}@@`, makeDataUri(bytes, fmt));
  }
  return s;
}

// For raster sources, PNG-mode results are delivered as standalone PNG files.
function rasterOutputOf(payloads, fmt = 'png', forceSvg = false) {
  if (!STATE.isRaster || forceSvg) return null;
  const vals = Object.values(payloads);
  if (vals.length !== 1 || vals[0].fmt !== fmt) return null;
  return vals[0].bytes;
}

self.onmessage = async (e) => {
  const msg = e.data;
  if (msg.type === 'init') {
    STATE = {
      template: msg.template,
      matteTemplate: msg.matteTemplate || msg.template,
      targetBytes: msg.targetBytes,
      fixedPayloads: msg.fixedPayloads,
      isMobile: !!msg.isMobile,
      isRaster: !!msg.isRaster,
    };
    self.postMessage({ type: 'ready' });
    return;
  }

  if (msg.type === 'task') {
    const { taskId, label, mode, scale, extra, imgs } = msg;
    try {
      const encoder = new TextEncoder();
      const resized = {};
      for (const d of imgs) {
        resized[d.idx] = new ImageData(new Uint8ClampedArray(d.rgba), d.width, d.height);
      }

      const kept = [];

      if (mode === 'mono_webp' || mode === 'mono_png') {
        const pl = { ...STATE.fixedPayloads };
        let ok = true;
        for (const d of imgs) {
          const qImg = quantizeMonoAlpha(resized[d.idx], d.monoRgb, extra.levels);
          const bytes = mode === 'mono_png'
            ? await encodePng(qImg, 0)
            : await encodeWebp(qImg, 100, 100, true);
          if (!bytes) { ok = false; break; }
          pl[d.idx] = { bytes, fmt: mode === 'mono_png' ? 'png' : 'webp' };
        }
        if (ok) {
          const svg = assemble(pl);
          const outBytes = mode === 'mono_png' ? rasterOutputOf(pl, 'png', extra.wrap) : null;
          const len = outBytes ? outBytes.length : encoder.encode(svg).length;
          if (len <= STATE.targetBytes) {
            kept.push({ params: `lossless N=${extra.levels}`, bytes: len, svg, outBytes });
          }
        }
      } else if (mode === 'mono_mask_webp' || mode === 'mono_mask_png') {
        const usePngPalette = mode === 'mono_mask_png';
        const rasterPng = usePngPalette && STATE.isRaster && imgs.length === 1 && !extra.wrap;
        let lo = usePngPalette ? 0 : 1;
        let hi = usePngPalette ? PNG_PALETTE_STEPS.length - 1 : 98;
        const fitPoints = [];
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          const q = mid, cnum = PNG_PALETTE_STEPS[mid];
          const pl = { ...STATE.fixedPayloads };
          let ok = true;
          for (const d of imgs) {
            const mask = rasterPng
              ? colorizeMonoMask(resized[d.idx], d.monoRgb)
              : alphaToMaskImageData(resized[d.idx]);
            const bytes = usePngPalette
              ? await encodePng(mask, cnum)
              : await encodeWebp(mask, q, 100, false);
            if (!bytes) { ok = false; break; }
            pl[d.idx] = { bytes, fmt: usePngPalette ? 'png' : 'webp' };
          }
          if (!ok) break;
          const svg = assemble(pl, STATE.matteTemplate);
          const outBytes = rasterPng ? rasterOutputOf(pl, 'png') : null;
          const len = outBytes ? outBytes.length : encoder.encode(svg).length;
          if (len <= STATE.targetBytes) {
            const params = usePngPalette ? `${cnum} alpha shades` : `q=${q}`;
            fitPoints.push({ bytes: len, params, svg, outBytes });
            lo = mid + 1;
          } else {
            hi = mid - 1;
          }
        }
        fitPoints.sort((a, b) => b.bytes - a.bytes);
        let lastBytes = Infinity;
        for (const p of fitPoints) {
          if (!kept.length || p.bytes <= lastBytes * 0.8) {
            kept.push(p);
            lastBytes = p.bytes;
          }
        }
      } else if (mode === 'png') {
        const rasterPng = STATE.isRaster && imgs.length === 1 && !extra.wrap;
        let losslessBytes = Infinity;
        {
          const pl = { ...STATE.fixedPayloads };
          let ok = true;
          for (const d of imgs) {
            const bytes = await encodePng(resized[d.idx], 0);
            if (!bytes) { ok = false; break; }
            pl[d.idx] = { bytes, fmt: 'png' };
          }
          if (ok) {
            const svg = assemble(pl);
            const outBytes = rasterPng ? rasterOutputOf(pl, 'png') : null;
            const len = outBytes ? outBytes.length : encoder.encode(svg).length;
            if (len <= STATE.targetBytes) {
              losslessBytes = len;
              kept.push({ bytes: len, params: 'lossless', svg, outBytes });
            }
          }
        }
        if (await loadUpng()) {
          // Binary search palette size; keep well-spaced smaller fitting points to map diminishing returns
          let lo = 0, hi = PNG_PALETTE_STEPS.length - 1;
          const fitPoints = [];
          while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            const cnum = PNG_PALETTE_STEPS[mid];
            const pl = { ...STATE.fixedPayloads };
            let ok = true;
            for (const d of imgs) {
              const bytes = await encodePng(resized[d.idx], cnum);
              if (!bytes) { ok = false; break; }
              pl[d.idx] = { bytes, fmt: 'png' };
            }
            if (!ok) break;
            const svg = assemble(pl);
            const outBytes = rasterPng ? rasterOutputOf(pl, 'png') : null;
            const len = outBytes ? outBytes.length : encoder.encode(svg).length;
            if (len <= STATE.targetBytes) {
              fitPoints.push({ bytes: len, params: `${cnum} colors`, svg, outBytes });
              lo = mid + 1;
            } else {
              hi = mid - 1;
            }
          }
          fitPoints.sort((a, b) => b.bytes - a.bytes);
          let lastBytes = losslessBytes;
          for (const p of fitPoints) {
            if (!kept.length || p.bytes <= lastBytes * 0.8) {
              kept.push(p);
              lastBytes = p.bytes;
            }
          }
        }
      } else {
        // Binary search quality 1..98; also keep well-spaced smaller fitting points to map diminishing returns
        let lo = 1, hi = 98;
        const fitPoints = [];
        while (lo <= hi) {
          const q = (lo + hi) >> 1;
          const pl = { ...STATE.fixedPayloads };
          let ok = true;
          for (const d of imgs) {
            let bytes = null;
            let fmt = mode;
            if (mode === 'webp') {
              bytes = await encodeWebp(resized[d.idx], q, extra.aq ?? 100, false);
            } else if (mode === 'avif') {
              bytes = await encodeAvif(resized[d.idx], q);
            } else if (mode === 'jpeg') {
              bytes = await encodeJpeg(resized[d.idx], q);
            }
            if (!bytes) { ok = false; break; }
            pl[d.idx] = { bytes, fmt };
          }
          if (!ok) break;
          const svg = assemble(pl);
          const outBytes = mode === 'jpeg' ? rasterOutputOf(pl, 'jpeg', extra.wrap) : null;
          const len = outBytes ? outBytes.length : encoder.encode(svg).length;
          if (len <= STATE.targetBytes) {
            const desc = `q=${q}` + (mode === 'webp' && (extra.aq ?? 100) < 100 ? ` aq=${extra.aq}` : '');
            fitPoints.push({ q, bytes: len, params: desc, svg, outBytes });
            lo = q + 1;
          } else {
            hi = q - 1;
          }
        }
        fitPoints.sort((a, b) => b.bytes - a.bytes);
        let lastBytes = Infinity;
        for (const p of fitPoints) {
          if (!kept.length || p.bytes <= lastBytes * 0.8) {
            kept.push(p);
            lastBytes = p.bytes;
          }
        }
      }

      const dims = imgs.map((d) => `${d.width}x${d.height}`).join(', ');
      const outFmt = mode === 'jpeg' ? 'jpeg' : 'png';

      self.postMessage({
        type: 'result',
        taskId,
        label,
        scale,
        candidates: kept.map((p) => ({
          label, scale, dims, params: p.params, bytes: p.bytes, svg: p.svg,
          ...(p.outBytes ? { outBytes: p.outBytes, outFmt } : {}),
        })),
      });
    } catch (err) {
      self.postMessage({ type: 'result', taskId, label, scale, candidates: [], error: String(err) });
    }
  }
};
