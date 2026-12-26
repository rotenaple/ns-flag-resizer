// microfont.js — minimal legible 5x7 1-bit ASCII bitmap font + tiny encoders.
//
// 95 printable ASCII glyphs (0x20-0x7E), 5x7 pixels each, 1px inter-character
// gap, packed row-major at 35 bits per glyph: 3325 bits = 416 bytes total.
// 1-bit, monochrome, no antialiasing, no font dependencies.
//
// 5x7 is the smallest cell that keeps 0/O, 1/I/l, 2/Z, 5/S, 8/B and upper/
// lower case unambiguous in hex and base64 strings. Glyph shapes derived from
// the public-domain "Misc Fixed 5x7" bitmap font (Markus Kuhn / 5x7.bdf).

export const FONT = Object.freeze({
  width: 5,
  height: 7,
  gap: 1,
  lineGap: 1,
  advance: 6,
  lineHeight: 8,
  first: 0x20,
  last: 0x7e,
  glyphCount: 0x7e - 0x20 + 1,
  tableBytes: 416,
});

// 95 glyphs x 7 rows x 5 bits, MSB-first, packed into 416 bytes.
const TABLE_B64 =
  'AAAAAAQhCAIBSlAAAAFfV9QAOo4rgQkREhAAiiKKAQhAAAAiEIQQCCEIRAAKI4igAIT5CAAAADEQAAPAAAAAAYwABERAACKUpRAEYQhHAZIREeB4TBSYAjKeIQHocFJgGQ5KTAeEQiEAZJkpMAyUnCYADGAYwAGMAxEACIgggAB4HgAAggiIARQiAIBkrWgwDJS9KQOS5KXAMlCEmA5KUpcB6HIQ8D0OQhADJQtJwJS9KUgOIQhHAEIQpMBKmMUkCEIQh4EvelKQJa1a0gMlKUmA5KXIQAyUpaYLkpcpIDJIJJgHEIQhASlKUmAlKUmMBKUvekCUmMlIClKIQgPCIiHgOQhCHABBBBAA4QhCcAigAAAAAAADwEEAAAAAA6VlAhDkpcAADIQYAQnSk4AAMthgCKRxCAAA6TIOhDkpSAQDCEcAQBCEokIUxSQGEIQjgABT0pAADkpSAADJSYAAOSlyAAOlJwgA5KEAAA7BuAQjiEGAAEpScAAFKUQAASl7wAAkxkgABKSiIADxEeAIjCEEAhCEIQCCGIRAFUAAAAA=';

function decodeTable() {
  const bin = atob(TABLE_B64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);

  const rows = new Uint8Array(FONT.glyphCount * FONT.height);
  let bit = 0;
  for (let g = 0; g < FONT.glyphCount; g++) {
    for (let y = 0; y < FONT.height; y++) {
      let row = 0;
      for (let x = 0; x < FONT.width; x++) {
        const byte = bytes[bit >> 3];
        row = (row << 1) | ((byte >> (7 - (bit & 7))) & 1);
        bit++;
      }
      rows[g * FONT.height + y] = row;
    }
  }
  return rows;
}

const GLYPHS = decodeTable();

// Returns the 7 row masks (bit 4 = left pixel ... bit 0 = right pixel)
// for an ASCII code or single-character string, or null if unsupported.
export function glyphRows(code) {
  if (typeof code === 'string') code = code.codePointAt(0);
  const g = code - FONT.first;
  if (!Number.isInteger(g) || g < 0 || g >= FONT.glyphCount) return null;
  return Array.from(GLYPHS.subarray(g * FONT.height, (g + 1) * FONT.height));
}

function normalizeLines(text) {
  const lines = [];
  let line = '';
  text = String(text);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 10) {
      lines.push(line);
      line = '';
      continue;
    }
    if (code === 13) continue;
    if (code === 9) {
      const stop = (line.length + 4) & ~3;
      line += ' '.repeat(stop - line.length);
      continue;
    }
    if (code >= 0x20 && code <= 0x7e) {
      line += String.fromCharCode(code);
      continue;
    }
    // Non-ASCII or control character: one replacement glyph per code point.
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i++;
    }
    line += '?';
  }
  lines.push(line);
  return lines;
}

// Renders text to an unpacked 1-bit raster. bits[y * width + x] is 1 for
// black ink and 0 for white background.
//
// Options:
//   scale   integer pixel magnification (default 1)
//   padding white border in output pixels (default 0)
//   lineGap blank rows between lines in font pixels (default 1)
//   \n starts a new line; \t expands to 4-column tab stops; unsupported
//   code points render as '?'.
export function renderText(text, options = {}) {
  const { scale = 1, padding = 0, lineGap = FONT.lineGap } = options;
  if (!Number.isInteger(scale) || scale < 1) throw new RangeError('scale must be a positive integer');
  if (!Number.isInteger(padding) || padding < 0) throw new RangeError('padding must be a non-negative integer');
  if (!Number.isInteger(lineGap) || lineGap < 0) throw new RangeError('lineGap must be a non-negative integer');

  const lines = normalizeLines(text);
  let maxLen = 1;
  for (const line of lines) if (line.length > maxLen) maxLen = line.length;

  const logicalWidth = maxLen * FONT.advance - FONT.gap;
  const logicalHeight = (lines.length - 1) * (FONT.height + lineGap) + FONT.height;
  const width = logicalWidth * scale + padding * 2;
  const height = logicalHeight * scale + padding * 2;
  const bits = new Uint8Array(width * height);

  let baseY = padding;
  for (const line of lines) {
    for (let ci = 0; ci < line.length; ci++) {
      const g = line.charCodeAt(ci) - FONT.first;
      if (g < 0 || g >= FONT.glyphCount) continue;
      const baseX = padding + ci * FONT.advance * scale;
      for (let gy = 0; gy < FONT.height; gy++) {
        const row = GLYPHS[g * FONT.height + gy];
        if (!row) continue;
        for (let gx = 0; gx < FONT.width; gx++) {
          if (!(row & (1 << (FONT.width - 1 - gx)))) continue;
          const x = baseX + gx * scale;
          for (let sy = 0; sy < scale; sy++) {
            const start = (baseY + gy * scale + sy) * width + x;
            bits.fill(1, start, start + scale);
          }
        }
      }
    }
    baseY += (FONT.height + lineGap) * scale;
  }

  return { width, height, bits };
}

// Packs unpacked bits into row-major 1-bit rows (MSB first, 1 = ink).
export function pack1Bit({ width, height, bits }) {
  const rowBytes = (width + 7) >> 3;
  const data = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (bits[y * width + x]) data[y * rowBytes + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return { width, height, rowBytes, data };
}

// -- Minimal 1-bit image encoders -------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes, start, end) {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out, 4, 8 + data.length), false);
  return out;
}

const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

function reverseBits(value, count) {
  let out = 0;
  for (let i = 0; i < count; i++) {
    out = (out << 1) | (value & 1);
    value >>>= 1;
  }
  return out;
}

function hash3(data, i) {
  return (((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]) * 0x9e3779b1 >>> 16) & 0xffff;
}

// Raw DEFLATE with LZ77 + fixed Huffman codes. Keeps the output small with
// zero compression-library dependencies.
function deflateFixed(data) {
  const n = data.length;
  let bitBuf = 0;
  let bitCount = 0;
  const out = [];
  const writeBits = (value, count) => {
    bitBuf |= (value & ((1 << count) - 1)) << bitCount;
    bitCount += count;
    while (bitCount >= 8) {
      out.push(bitBuf & 0xff);
      bitBuf >>>= 8;
      bitCount -= 8;
    }
  };
  const writeCode = (code, count) => writeBits(reverseBits(code, count), count);
  const writeLit = (sym) => {
    if (sym <= 143) writeCode(0x30 + sym, 8);
    else if (sym <= 255) writeCode(0x190 + (sym - 144), 9);
    else if (sym <= 279) writeCode(sym - 256, 7);
    else writeCode(0xc0 + (sym - 280), 8);
  };

  writeBits(1, 1); // BFINAL
  writeBits(1, 2); // BTYPE = 01 (fixed Huffman)

  const head = new Int32Array(0x10000).fill(-1);
  const prev = new Int32Array(n).fill(-1);
  const maxChain = 32;

  let i = 0;
  while (i < n) {
    let bestLen = 0;
    let bestDist = 0;
    let h = 0;
    if (i + 2 < n) {
      h = hash3(data, i);
      let cur = head[h];
      for (let chain = 0; cur >= 0 && i - cur <= 32768 && chain < maxChain; chain++) {
        if (data[cur] === data[i] && data[cur + 1] === data[i + 1] && data[cur + 2] === data[i + 2]) {
          const limit = Math.min(258, n - i);
          let len = 3;
          while (len < limit && data[cur + len] === data[i + len]) len++;
          if (len > bestLen) {
            bestLen = len;
            bestDist = i - cur;
            if (len === limit) break;
          }
        }
        cur = prev[cur];
      }
      prev[i] = head[h];
      head[h] = i;
    }

    if (bestLen >= 3) {
      let lc = 0;
      while (lc < LENGTH_BASE.length - 1 && LENGTH_BASE[lc + 1] <= bestLen) lc++;
      const lenSym = 257 + lc;
      writeLit(lenSym);
      if (LENGTH_EXTRA[lc]) writeBits(bestLen - LENGTH_BASE[lc], LENGTH_EXTRA[lc]);

      let dc = DIST_BASE.length - 1;
      while (DIST_BASE[dc] > bestDist) dc--;
      writeCode(dc, 5);
      if (DIST_EXTRA[dc]) writeBits(bestDist - DIST_BASE[dc], DIST_EXTRA[dc]);

      for (let j = 1; j < bestLen; j++) {
        const p = i + j;
        if (p + 2 < n) {
          const ph = hash3(data, p);
          prev[p] = head[ph];
          head[ph] = p;
        }
      }
      i += bestLen;
    } else {
      writeLit(data[i]);
      i++;
    }
  }
  writeLit(256); // end of block
  if (bitCount > 0) out.push(bitBuf & 0xff);
  return Uint8Array.from(out);
}

function zlibDeflate(data) {
  const body = deflateFixed(data);
  const out = new Uint8Array(2 + body.length + 4);
  let p = 0;
  out[p++] = 0x78;
  out[p++] = 0x01;
  out.set(body, p);
  p += body.length;
  let a = 1;
  let b = 0;
  for (let i = 0; i < data.length; i++) {
    a = (a + data[i]) % 65521;
    b = (b + a) % 65521;
  }
  const adler = ((b << 16) | a) >>> 0;
  out[p++] = (adler >>> 24) & 0xff;
  out[p++] = (adler >>> 16) & 0xff;
  out[p++] = (adler >>> 8) & 0xff;
  out[p++] = adler & 0xff;
  return out;
}

// 1-bit grayscale samples: 0 = black ink, 1 = white background.
function intensityRows({ width, height, bits }) {
  const rowBytes = (width + 7) >> 3;
  const stride = 1 + rowBytes;
  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const base = y * stride;
    out[base] = 0; // PNG filter type: None
    for (let x = 0; x < width; x++) {
      if (!bits[y * width + x]) out[base + 1 + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return out;
}

function assertImage({ width, height, bits }) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError('width and height must be positive integers');
  }
  if (!bits || bits.length !== width * height) {
    throw new RangeError('bits length must equal width * height');
  }
}

export function encodePng1Bit(image) {
  const { width, height } = image;
  assertImage(image);
  const scanlines = intensityRows(image);

  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width, false);
  dv.setUint32(4, height, false);
  ihdr[8] = 1; // bit depth
  ihdr[9] = 0; // colour type: grayscale
  // compression, filter, interlace = 0

  const chunks = [
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', zlibDeflate(scanlines)),
    makeChunk('IEND', new Uint8Array(0)),
  ];
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}

export function encodeBmp1Bit(image) {
  const { width, height, bits } = image;
  assertImage(image);
  const rowBytes = (width + 7) >> 3;
  const stride = (rowBytes + 3) & ~3;
  const imageSize = stride * height;
  const pixelOffset = 62;
  const fileSize = pixelOffset + imageSize;
  const out = new Uint8Array(fileSize);
  const dv = new DataView(out.buffer);

  out[0] = 0x42;
  out[1] = 0x4d;
  dv.setUint32(2, fileSize, true);
  dv.setUint32(10, pixelOffset, true);
  dv.setUint32(14, 40, true); // BITMAPINFOHEADER
  dv.setInt32(18, width, true);
  dv.setInt32(22, height, true); // positive: bottom-up rows
  dv.setUint16(26, 1, true);
  dv.setUint16(28, 1, true); // 1 bit per pixel
  dv.setUint32(30, 0, true); // BI_RGB
  dv.setUint32(34, imageSize, true);
  dv.setInt32(38, 2835, true);
  dv.setInt32(42, 2835, true);
  dv.setUint32(46, 2, true);
  dv.setUint32(50, 2, true);
  // Palette: index 0 black, index 1 white (BMP stores BGR0).
  out[58] = 255;
  out[59] = 255;
  out[60] = 255;

  for (let y = 0; y < height; y++) {
    const srcY = height - 1 - y;
    const dst = pixelOffset + y * stride;
    for (let x = 0; x < width; x++) {
      if (!bits[srcY * width + x]) out[dst + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return out;
}

export function renderTextToPng(text, options) {
  return encodePng1Bit(renderText(text, options));
}

export function renderTextToBmp(text, options) {
  return encodeBmp1Bit(renderText(text, options));
}

export function bytesToBase64(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function renderTextToPngDataUri(text, options) {
  return 'data:image/png;base64,' + bytesToBase64(renderTextToPng(text, options));
}
