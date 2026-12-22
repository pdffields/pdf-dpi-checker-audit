#!/usr/bin/env node
/**
 * pdf-dpi-checker-audit - Zero-dependency PDF Embedded Image Effective DPI Preflight CLI
 * MIT License - Copyright (c) 2026 PDFFields (https://www.pdffields.com/pdf-dpi-checker)
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

export const MAX_PDF_BYTES = 50 * 1024 * 1024;
export const MAX_STACK_DEPTH = 256;
export const MAX_IMAGES = 10_000;
export const MAX_EFFECTIVE_DPI = 1_000_000;

export const PROFILES = Object.freeze({
  'offset-300': { id: 'offset-300', label: 'Commercial Offset 300 DPI', minDpi: 300, failBelow: 240, flagRgb: true, checkBleed: false },
  'kdp-300': { id: 'kdp-300', label: 'Amazon KDP / Book 300 DPI', minDpi: 300, failBelow: 250, flagRgb: false, checkBleed: true },
  'large-format-150': { id: 'large-format-150', label: 'Large Format 150 DPI', minDpi: 150, failBelow: 100, flagRgb: false, checkBleed: false },
  'court-200': { id: 'court-200', label: 'Court / PACER 200 DPI', minDpi: 200, failBelow: 150, flagRgb: false, checkBleed: false },
  'web-150': { id: 'web-150', label: 'Web / Digital 72+ DPI', minDpi: 150, failBelow: 72, flagRgb: false, checkBleed: false }
});

function multiplyMatrix(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5]
  ];
}

function classifyColorSpace(dictText) {
  if (/\/DeviceCMYK\b/.test(dictText)) return { colorSpace: '/DeviceCMYK', colorFamily: 'CMYK' };
  if (/\/DeviceRGB\b/.test(dictText)) return { colorSpace: '/DeviceRGB', colorFamily: 'RGB' };
  if (/\/DeviceGray\b/.test(dictText)) return { colorSpace: '/DeviceGray', colorFamily: 'Gray' };
  if (/\/ICCBased\b/.test(dictText)) return { colorSpace: '/ICCBased', colorFamily: 'ICC' };
  if (/\/Indexed\b/.test(dictText)) return { colorSpace: '/Indexed', colorFamily: 'Indexed' };
  return { colorSpace: 'Unknown', colorFamily: 'Unknown' };
}

function classifyFilter(dictText) {
  if (/\/DCTDecode\b/.test(dictText)) return '/DCTDecode (JPEG)';
  if (/\/JPXDecode\b/.test(dictText)) return '/JPXDecode (JPEG2000)';
  if (/\/FlateDecode\b/.test(dictText)) return '/FlateDecode (Lossless)';
  if (/\/CCITTFaxDecode\b/.test(dictText)) return '/CCITTFaxDecode (Fax)';
  if (/\/JBIG2Decode\b/.test(dictText)) return '/JBIG2Decode';
  return 'Uncompressed';
}

function parseBox(dictText, name) {
  const re = new RegExp(`\\/${name}\\s*\\[\\s*(-?\\d+(?:\\.\\d+)?)\\s+(-?\\d+(?:\\.\\d+)?)\\s+(-?\\d+(?:\\.\\d+)?)\\s+(-?\\d+(?:\\.\\d+)?)\\s*\\]`);
  const m = dictText.match(re);
  if (!m) return null;
  const x0 = Number(m[1]);
  const y0 = Number(m[2]);
  const x1 = Number(m[3]);
  const y1 = Number(m[4]);
  if (![x0, y0, x1, y1].every(Number.isFinite)) return null;
  return { widthPts: Math.abs(x1 - x0), heightPts: Math.abs(y1 - y0) };
}

function parseObjects(buf) {
  const latin1 = buf.toString('latin1');
  const objects = new Map();
  const objRe = /(\d+)\s+(\d+)\s+obj\b([\s\S]*?)endobj\b/g;
  let match;
  while ((match = objRe.exec(latin1)) !== null) {
    const objNum = Number(match[1]);
    const body = match[3];
    const streamIdx = body.indexOf('stream');
    let dictText = body;
    let streamBytes = null;
    if (streamIdx !== -1) {
      dictText = body.slice(0, streamIdx);
      const bodyStartInBuf = match.index + match[0].indexOf(body);
      let sStart = bodyStartInBuf + streamIdx + 6;
      if (buf[sStart] === 0x0d && buf[sStart + 1] === 0x0a) sStart += 2;
      else if (buf[sStart] === 0x0a || buf[sStart] === 0x0d) sStart += 1;
      const endStreamRel = body.lastIndexOf('endstream');
      if (endStreamRel > streamIdx) {
        let sEnd = bodyStartInBuf + endStreamRel;
        while (sEnd > sStart && (buf[sEnd - 1] === 0x0a || buf[sEnd - 1] === 0x0d)) sEnd--;
        streamBytes = buf.subarray(sStart, sEnd);
      }
    }
    objects.set(objNum, { objNum, dictText, streamBytes });
  }
  return objects;
}

function decodeContentStream(obj) {
  if (!obj || !obj.streamBytes) return '';
  if (/\/FlateDecode\b/.test(obj.dictText)) {
    try {
      return zlib.inflateSync(obj.streamBytes, { maxOutputLength: 20 * 1024 * 1024 }).toString('latin1');
    } catch {
      return '';
    }
  }
  return obj.streamBytes.toString('latin1');
}

function computeDpi(pixelWidth, pixelHeight, ctm) {
  const renderedWidthPts = Math.hypot(ctm[0], ctm[1]);
  const renderedHeightPts = Math.hypot(ctm[2], ctm[3]);
  const renderedWidthIn = renderedWidthPts / 72;
  const renderedHeightIn = renderedHeightPts / 72;
  if (
    !Number.isFinite(renderedWidthIn) ||
    !Number.isFinite(renderedHeightIn) ||
    renderedWidthIn <= 0.0001 ||
    renderedHeightIn <= 0.0001 ||
    pixelWidth <= 0 ||
    pixelHeight <= 0
  ) {
    return { renderedWidthIn: 0, renderedHeightIn: 0, effectiveXDpi: null, effectiveYDpi: null, effectiveMinDpi: null, aspectDistortion: 1, isStretched: false };
  }
  const effectiveXDpi = Math.min(MAX_EFFECTIVE_DPI, Math.round((pixelWidth / renderedWidthIn) * 10) / 10);
  const effectiveYDpi = Math.min(MAX_EFFECTIVE_DPI, Math.round((pixelHeight / renderedHeightIn) * 10) / 10);
  const effectiveMinDpi = Math.min(effectiveXDpi, effectiveYDpi);
  const maxDpi = Math.max(effectiveXDpi, effectiveYDpi);
  const aspectDistortion = effectiveMinDpi > 0 ? Math.round((maxDpi / effectiveMinDpi) * 100) / 100 : 1;
  return {
    renderedWidthIn: Math.round(renderedWidthIn * 1000) / 1000,
    renderedHeightIn: Math.round(renderedHeightIn * 1000) / 1000,
    effectiveXDpi,
    effectiveYDpi,
    effectiveMinDpi,
    aspectDistortion,
    isStretched: aspectDistortion > 1.05
  };
}

export function auditPdfDpi(buffer, options = {}) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.byteLength === 0) throw new Error('Empty PDF buffer');
  if (buf.byteLength > MAX_PDF_BYTES) throw new Error(`PDF exceeds ${MAX_PDF_BYTES} byte limit`);
  const headerSlice = buf.subarray(0, Math.min(1024, buf.byteLength)).toString('latin1');
  if (!headerSlice.includes('%PDF-')) throw new Error('Invalid PDF header: missing %PDF- magic bytes');

  const profileId = options.profile || 'offset-300';
  const baseProfile = Object.hasOwn(PROFILES, profileId) ? PROFILES[profileId] : PROFILES['offset-300'];
  const minDpi = Number.isFinite(options.minDpi) && options.minDpi >= 72 ? Math.min(600, Math.round(options.minDpi)) : baseProfile.minDpi;
  const failBelow = Math.min(minDpi, baseProfile.failBelow);

  const objects = parseObjects(buf);
  const imageObjects = new Map();
  for (const [num, obj] of objects) {
    if (/\/Subtype\s*\/Image\b/.test(obj.dictText)) {
      const wMatch = obj.dictText.match(/\/Width\s+(\d+)/);
      const hMatch = obj.dictText.match(/\/Height\s+(\d+)/);
      const bpcMatch = obj.dictText.match(/\/BitsPerComponent\s+(\d+)/);
      const cs = classifyColorSpace(obj.dictText);
      imageObjects.set(num, {
        objNum: num,
        pixelWidth: wMatch ? Number(wMatch[1]) : 0,
        pixelHeight: hMatch ? Number(hMatch[1]) : 0,
        bitsPerComponent: bpcMatch ? Number(bpcMatch[1]) : 8,
        colorSpace: cs.colorSpace,
        colorFamily: cs.colorFamily,
        compressionFilter: classifyFilter(obj.dictText),
        rawStreamBytes: obj.streamBytes ? obj.streamBytes.byteLength : 0
      });
    }
  }

  const pageObjects = [...objects.values()]
    .filter((o) => /\/Type\s*\/Page\b(?!s\b)/.test(o.dictText))
    .sort((a, b) => a.objNum - b.objNum);

  const pages = [];
  const images = [];

  for (let idx = 0; idx < pageObjects.length; idx++) {
    const pageNum = idx + 1;
    const pObj = pageObjects[idx];
    const mediaBox = parseBox(pObj.dictText, 'MediaBox') || { widthPts: 612, heightPts: 792 };
    const trimBox = parseBox(pObj.dictText, 'TrimBox');
    const bleedBox = parseBox(pObj.dictText, 'BleedBox');

    // Collect XObject name -> objNum mapping from page or referenced Resources object
    let resText = pObj.dictText;
    const resRefMatch = pObj.dictText.match(/\/Resources\s+(\d+)\s+\d+\s+R/);
    if (resRefMatch) {
      const resObj = objects.get(Number(resRefMatch[1]));
      if (resObj) resText += '\n' + resObj.dictText;
    }
    const xobjRefMatch = resText.match(/\/XObject\s+(\d+)\s+\d+\s+R/);
    if (xobjRefMatch) {
      const xoObj = objects.get(Number(xobjRefMatch[1]));
      if (xoObj) resText += '\n' + xoObj.dictText;
    }
    const xobjMap = new Map();
    const xobjPairRe = /\/([A-Za-z0-9_.\-]+)\s+(\d+)\s+\d+\s+R/g;
    let xm;
    while ((xm = xobjPairRe.exec(resText)) !== null) {
      const refNum = Number(xm[2]);
      if (imageObjects.has(refNum)) xobjMap.set(xm[1], refNum);
    }

    // Collect page content stream(s)
    const contentRefs = [];
    const singleContent = pObj.dictText.match(/\/Contents\s+(\d+)\s+\d+\s+R/);
    if (singleContent) {
      contentRefs.push(Number(singleContent[1]));
    } else {
      const arrContent = pObj.dictText.match(/\/Contents\s*\[([\s\S]*?)\]/);
      if (arrContent) {
        for (const m of arrContent[1].matchAll(/(\d+)\s+\d+\s+R/g)) {
          contentRefs.push(Number(m[1]));
        }
      }
    }

    const content = contentRefs.map((ref) => decodeContentStream(objects.get(ref))).join('\n');
    const tokens = content.match(/\/[A-Za-z0-9_.\-]+|[+-]?(?:\d+\.?\d*|\.\d+)|[A-Za-z*']+/g) || [];
    const stack = [];
    let ctm = [1, 0, 0, 1, 0, 0];
    const operands = [];
    let pageImages = 0;
    let pageLowestDpi = null;

    for (const tok of tokens) {
      if (tok === 'q') {
        if (stack.length < MAX_STACK_DEPTH) stack.push([...ctm]);
        operands.length = 0;
      } else if (tok === 'Q') {
        if (stack.length > 0) ctm = stack.pop();
        operands.length = 0;
      } else if (tok === 'cm') {
        if (operands.length >= 6) {
          const vals = operands.slice(-6).map(Number);
          if (vals.every(Number.isFinite)) ctm = multiplyMatrix(ctm, vals);
        }
        operands.length = 0;
      } else if (tok === 'Do') {
        const nameTok = operands[operands.length - 1];
        operands.length = 0;
        if (typeof nameTok === 'string' && nameTok.startsWith('/') && images.length < MAX_IMAGES) {
          const xName = nameTok.slice(1);
          const refNum = xobjMap.get(xName);
          const imgMeta = refNum ? imageObjects.get(refNum) : null;
          if (imgMeta) {
            pageImages++;
            const metrics = computeDpi(imgMeta.pixelWidth, imgMeta.pixelHeight, ctm);
            const reasons = [];
            let verdict = 'pass';
            if (metrics.effectiveMinDpi === null || metrics.effectiveMinDpi < failBelow) {
              verdict = 'fail';
              reasons.push(`Below ${failBelow} DPI fail floor`);
            } else if (metrics.effectiveMinDpi < minDpi) {
              verdict = 'warn';
              reasons.push(`Below ${minDpi} DPI target`);
            }
            if (metrics.isStretched) {
              if (verdict === 'pass') verdict = 'warn';
              reasons.push(`Aspect distortion ${metrics.aspectDistortion}x`);
            }
            if (baseProfile.flagRgb && imgMeta.colorFamily === 'RGB') {
              if (verdict === 'pass') verdict = 'warn';
              reasons.push('RGB image in CMYK offset profile');
            }
            if (metrics.effectiveMinDpi !== null) {
              pageLowestDpi = pageLowestDpi === null ? metrics.effectiveMinDpi : Math.min(pageLowestDpi, metrics.effectiveMinDpi);
            }
            images.push({
              id: `p${pageNum}-img${pageImages}`,
              pageNumber: pageNum,
              objectName: xName,
              pixelWidth: imgMeta.pixelWidth,
              pixelHeight: imgMeta.pixelHeight,
              renderedWidthIn: metrics.renderedWidthIn,
              renderedHeightIn: metrics.renderedHeightIn,
              effectiveXDpi: metrics.effectiveXDpi,
              effectiveYDpi: metrics.effectiveYDpi,
              effectiveMinDpi: metrics.effectiveMinDpi,
              aspectDistortion: metrics.aspectDistortion,
              isStretched: metrics.isStretched,
              colorSpace: imgMeta.colorSpace,
              colorFamily: imgMeta.colorFamily,
              bitsPerComponent: imgMeta.bitsPerComponent,
              compressionFilter: imgMeta.compressionFilter,
              rawStreamBytes: imgMeta.rawStreamBytes,
              verdict,
              reasons
            });
          }
        }
      } else if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(tok) || tok.startsWith('/')) {
        operands.push(tok);
      } else {
        operands.length = 0;
      }
    }

    pages.push({
      pageNumber: pageNum,
      widthIn: Math.round((mediaBox.widthPts / 72) * 100) / 100,
      heightIn: Math.round((mediaBox.heightPts / 72) * 100) / 100,
      hasTrimBox: Boolean(trimBox),
      hasBleedBox: Boolean(bleedBox),
      imageCount: pageImages,
      vectorOnly: pageImages === 0,
      lowestDpi: pageLowestDpi
    });
  }

  const passCount = images.filter((i) => i.verdict === 'pass').length;
  const warnCount = images.filter((i) => i.verdict === 'warn').length;
  const failCount = images.filter((i) => i.verdict === 'fail').length;
  const lowestEffectiveDpi = images.reduce((min, i) => {
    if (i.effectiveMinDpi === null) return min;
    return min === null ? i.effectiveMinDpi : Math.min(min, i.effectiveMinDpi);
  }, null);

  return {
    profile: { ...baseProfile, minDpi, failBelow },
    verdict: failCount > 0 ? 'fail' : warnCount > 0 ? 'warn' : 'pass',
    fileBytes: buf.byteLength,
    pageCount: pages.length,
    totalImages: images.length,
    vectorOnlyPages: pages.filter((p) => p.vectorOnly).length,
    passCount,
    warnCount,
    failCount,
    lowestEffectiveDpi,
    pages,
    images
  };
}

export function neutralizeCsvCell(value) {
  const s = String(value ?? '');
  if (/^[\t\r]/.test(s)) return `'${s}`;
  if (/^-?\d+(\.\d+)?$/.test(s.trim())) return s;
  if (/^[=+\-@]/.test(s.trimStart())) return `'${s}`;
  return s;
}

function escapeCsv(value) {
  const safe = neutralizeCsvCell(value);
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function formatCsv(report) {
  const header = ['page', 'object_name', 'pixel_width', 'pixel_height', 'placed_width_in', 'placed_height_in', 'effective_x_dpi', 'effective_y_dpi', 'effective_min_dpi', 'aspect_distortion', 'color_space', 'filter', 'verdict', 'reasons'];
  const lines = [header.join(',')];
  for (const img of report.images) {
    lines.push([
      img.pageNumber,
      img.objectName,
      img.pixelWidth,
      img.pixelHeight,
      img.renderedWidthIn,
      img.renderedHeightIn,
      img.effectiveXDpi ?? '',
      img.effectiveYDpi ?? '',
      img.effectiveMinDpi ?? '',
      img.aspectDistortion,
      img.colorSpace,
      img.compressionFilter,
      img.verdict,
      img.reasons.join('; ')
    ].map(escapeCsv).join(','));
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

function runCli() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    console.log('Usage: node cli.mjs <file.pdf> [--profile offset-300|kdp-300|large-format-150|court-200|web-150] [--min-dpi 300] [--json] [--csv] [--fail-on-low-dpi]');
    process.exit(0);
  }
  const filePath = args.find((a) => !a.startsWith('--'));
  if (!filePath) {
    console.error('Error: missing input PDF path');
    process.exit(1);
  }
  const getArg = (flag) => {
    const i = args.indexOf(flag);
    return i !== -1 && i + 1 < args.length ? args[i + 1] : undefined;
  };
  const profile = getArg('--profile') || 'offset-300';
  const minDpiRaw = getArg('--min-dpi');
  const minDpi = minDpiRaw ? Number(minDpiRaw) : undefined;
  const asJson = args.includes('--json');
  const asCsv = args.includes('--csv');
  const failGate = args.includes('--fail-on-low-dpi');

  const resolved = path.resolve(filePath);
  const data = fs.readFileSync(resolved);
  const report = auditPdfDpi(data, { profile, minDpi });

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else if (asCsv) {
    process.stdout.write(formatCsv(report));
  } else {
    console.log(`PDFFields DPI Preflight Audit | ${path.basename(resolved)} (${report.fileBytes} bytes)`);
    console.log(`Profile: ${report.profile.label} (target ${report.profile.minDpi} DPI, fail < ${report.profile.failBelow} DPI)`);
    console.log(`Verdict: ${report.verdict.toUpperCase()} | Pages: ${report.pageCount} (${report.vectorOnlyPages} vector-only) | Images: ${report.totalImages} (${report.passCount} pass / ${report.warnCount} warn / ${report.failCount} fail) | Lowest DPI: ${report.lowestEffectiveDpi ?? 'N/A'}`);
    for (const img of report.images) {
      console.log(`  P${img.pageNumber} ${img.objectName} | ${img.pixelWidth}x${img.pixelHeight} px @ ${img.renderedWidthIn}x${img.renderedHeightIn} in => ${img.effectiveMinDpi ?? 'N/A'} DPI (${img.aspectDistortion}x) | ${img.colorSpace} | ${img.verdict}`);
    }
  }

  if (failGate && report.failCount > 0) {
    process.exit(2);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli();
}
