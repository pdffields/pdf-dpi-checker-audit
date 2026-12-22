# pdf-dpi-checker-audit

Zero-dependency Node.js CLI for auditing **effective placed image DPI** inside PDF files from PDF content-stream CTM (`q` / `Q` / `cm` / `Do`) affine transforms and `/Subtype /Image` XObject headers.

Built for print preflight pipelines, Amazon KDP / IngramSpark checks, legal e-filing QA, and CI gates where files must never leave local machines.

For an interactive visual browser-local heatmap overlay, 6 print profiles, and 1-click Print Preflight Certificate PDF/CSV/JSON exports (`0 KB` uploaded), use the live web workbench at **[pdffields.com/pdf-dpi-checker](https://www.pdffields.com/pdf-dpi-checker)**.

## What it audits
- **Effective Placed X / Y / Min DPI**: Resolves native `/Width` x `/Height` pixels against placed physical dimensions (`hypot(a,b)/72` x `hypot(c,d)/72` inches) across `q` / `Q` / `cm` CTM stacks.
- **Non-Uniform Stretch Detection**: Flags images with aspect distortion ratio `> 1.05x`.
- **Color Space & Codec Inspection**: Detects `/DeviceCMYK`, `/DeviceRGB`, `/DeviceGray`, `/ICCBased`, `/Indexed`, `/DCTDecode`, `/FlateDecode`, and `/JPXDecode`.
- **Page Geometry & Bleed**: Reads page `/MediaBox`, `/TrimBox`, and `/BleedBox` dimensions and flags vector-only pages.
- **6 Print Profiles**: `offset-300`, `kdp-300`, `large-format-150`, `court-200`, `web-150`, and custom `--min-dpi`.
- **CI-Ready Outputs**: Human summary table, `--json`, OWASP CWE-1236 formula-safe `--csv`, and `--fail-on-low-dpi` non-zero exit code.

## Usage

```bash
# Audit the bundled print proof sample (Offset 300 DPI default)
node pdf-dpi-checker-audit/cli.mjs pdf-dpi-checker-audit/sample.pdf

# Check against Court / PACER 200 DPI standard and output JSON
node pdf-dpi-checker-audit/cli.mjs path/to/brief.pdf --profile court-200 --json

# Export formula-safe CSV audit report
node pdf-dpi-checker-audit/cli.mjs path/to/book.pdf --profile kdp-300 --csv > preflight.csv

# Enforce 300 DPI gate in CI (exits 2 if any image fails)
node pdf-dpi-checker-audit/cli.mjs path/to/press-ready.pdf --profile offset-300 --fail-on-low-dpi
```

## Run tests

```bash
node --test pdf-dpi-checker-audit/test.mjs
```

## Web Workbench

Need a live visual page heatmap, click-to-inspect bounding boxes, or a clean single-revision (`1 %%EOF`) Print Preflight Certificate PDF in browser RAM with zero server uploads?

Try it free on your own PDF at **[https://www.pdffields.com/pdf-dpi-checker](https://www.pdffields.com/pdf-dpi-checker)**.

## License

MIT - Copyright (c) 2026 PDFFields (https://www.pdffields.com)
