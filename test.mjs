import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { auditPdfDpi, formatCsv, neutralizeCsvCell } from './cli.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const samplePath = path.join(__dirname, 'sample.pdf');

test('audits sample.pdf effective CTM DPI, stretch distortion, CMYK/RGB/Gray, and vector-only page', () => {
  const buf = fs.readFileSync(samplePath);
  const report = auditPdfDpi(buf, { profile: 'offset-300' });

  assert.equal(report.pageCount, 3);
  assert.equal(report.totalImages, 4);
  assert.equal(report.vectorOnlyPages, 1);
  assert.equal(report.verdict, 'fail');
  assert.equal(report.lowestEffectiveDpi, 92);

  const byName = new Map(report.images.map((i) => [i.objectName, i]));
  assert.equal(byName.get('ImHero').effectiveMinDpi, 300);
  assert.equal(byName.get('ImHero').colorFamily, 'CMYK');
  assert.equal(byName.get('ImHero').verdict, 'pass');

  assert.equal(byName.get('ImShot').effectiveMinDpi, 92);
  assert.equal(byName.get('ImShot').verdict, 'fail');

  assert.equal(byName.get('ImStretch').effectiveXDpi, 300);
  assert.equal(byName.get('ImStretch').effectiveYDpi, 110);
  assert.equal(byName.get('ImStretch').isStretched, true);
  assert.equal(byName.get('ImStretch').aspectDistortion, 2.73);

  assert.equal(byName.get('ImGray').colorFamily, 'Gray');
  assert.equal(byName.get('ImGray').effectiveMinDpi, 300);
  assert.equal(byName.get('ImGray').verdict, 'pass');
});

test('supports alternate print profiles and rejects non-PDF input', () => {
  const buf = fs.readFileSync(samplePath);
  const webReport = auditPdfDpi(buf, { profile: 'web-150' });
  assert.equal(webReport.failCount, 0);
  assert.equal(webReport.verdict, 'warn');

  assert.throws(() => auditPdfDpi(Buffer.from('not a pdf')), /missing %PDF-/);
});

test('formats OWASP CWE-1236 formula-safe CSV with UTF-8 BOM', () => {
  assert.equal(neutralizeCsvCell('=CMD|calc'), "'=CMD|calc");
  assert.equal(neutralizeCsvCell('\t123'), "'\t123");
  assert.equal(neutralizeCsvCell('300'), '300');

  const buf = fs.readFileSync(samplePath);
  const csv = formatCsv(auditPdfDpi(buf, { profile: 'court-200' }));
  assert.ok(csv.startsWith('\uFEFFpage,object_name,'));
  assert.ok(csv.includes('ImHero'));
  assert.ok(csv.includes('ImStretch'));
});
