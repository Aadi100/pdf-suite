# PDF Suite

Seven PDF tools that run in the browser. Files are read, edited and saved inside the browser tab and are never uploaded.

## Tools

| Tool | What it does |
| --- | --- |
| **Merge** | Combine several PDFs. Reorder by dragging, with the arrow buttons, or with the keyboard (focus the grip, then Up/Down). |
| **Organize** | Thumbnail grid of every page. Drag to reorder, multi-select (click, Shift+click, Space), rotate, delete, insert blank pages, extract the selection to a new PDF. Keyboard: arrows move focus, Alt+arrows move a page, R rotates. |
| **Split** | Strict range syntax (`1-3,5,8-`, `-4`), or every N pages. Each part becomes its own PDF inside a ZIP. |
| **Redact** | Draw boxes, or search for text and mark every match (positions come from pdf.js text layout). Pages with redactions are rendered to an image at the DPI you pick, boxes are painted onto the pixels, and the page is replaced by that image. Pages without redactions stay vector. Metadata (Info dictionary and XMP) is removed. There is also a separate "Strip metadata only" action. |
| **Sign** | Draw (pointer/pen pad), type (5 styles), or upload a PNG/JPEG signature (optional white knock-out). Place it on any page, drag/resize it (mouse, touch, or arrow keys; Alt+arrows resize), add an optional date stamp. Coordinates are mapped to PDF space, accounting for page rotation (0/90/180/270) and crop box offsets. |
| **Fill forms** | Detects AcroForm text fields, checkboxes, radio groups, dropdowns and list boxes, builds an HTML form for them, writes the values back, and can flatten the form. |
| **Text, numbers & watermark** | Drag-and-drop text boxes, page numbers (6 positions, 5 formats, start number, skip first page), and a text watermark (size, angle, opacity, color, optional tiling). |

## How to run

Requires Node 18 or later (no dependencies to install).

```bash
cd pdf-suite
npm run serve
# open http://127.0.0.1:8088/
```

Use `PORT=9000 npm run serve` to change the port (in PowerShell: `$env:PORT=9000; npm run serve`). The server binds to `127.0.0.1` only, rejects path traversal, refuses to serve `server.js`/`package.json`/dotfiles, and sends correct MIME types (including `.mjs`).

Use the server rather than opening `index.html` from disk: ES modules and the pdf.js worker do not load over `file://`.

## Privacy and security

- **No uploads.** PDFs are read with the File API and processed in memory. The only network requests are for the pinned libraries from jsDelivr (and pdf.js font/CMap data when a PDF needs it).
- **Pinned libraries**: pdf-lib 1.17.1 and JSZip 3.10.1 (with Subresource Integrity hashes), pdfjs-dist 4.10.38 (ES module plus its Web Worker).
- **Strict Content-Security-Policy**: no inline scripts or styles, no `eval` (pdf.js runs with `isEvalSupported: false`), `object-src 'none'`, `form-action 'none'`, `base-uri 'none'`. `worker-src blob:` is required because pdf.js wraps its cross-origin worker in a blob.
- **No untrusted HTML**: file names, form field names and values are inserted with `textContent` / `createElement` only.
- **Input validation**: PDF extension/MIME check, `%PDF` magic-byte check, 150 MB per file and 400 MB per merge, PNG/JPEG magic bytes and a 5 MB limit for signature images.
- Encrypted or corrupt PDFs show an error message that names the problem.
- Download names are sanitized, and object URLs are revoked after use.

## Why redaction rasterizes pages

A black rectangle drawn over text only covers it. The characters are still in the file and can be copied or extracted. This tool renders each redacted page to pixels, paints the boxes, and swaps the page for the image, so the covered content is removed from the file. Pages without redactions are copied as-is. To keep a redacted page from being pulled back in through a cross-reference, annotations and article threads (`/Annots`, `/B`) are dropped from the pages that are kept. Document-level structure (bookmarks, form fields, attachments, JavaScript) is not carried over.

Open the output and check it before sharing. Search hits are estimated from the text layout, so check the box positions, especially with unusual fonts or rotated text.

## Limitations

- Redacted pages become images: their text cannot be selected or searched (no OCR), and the file can grow at high DPI. Very large pages are rendered at a reduced resolution to stay within browser canvas limits.
- Text search only finds matches inside a single pdf.js text run; a phrase that spans runs or lines may need a manual box. Scanned PDFs have no text layer.
- Signatures are visual (an image in the page content), not cryptographic digital signatures.
- Text boxes, page numbers, watermarks and date stamps use Helvetica (WinAnsi). Unsupported characters are replaced with `?`. Filling form fields with non-Latin text can fail for the same reason, and you get an error message when it does.
- XFA (dynamic) forms are not supported. If a PDF has both XFA and AcroForm data, the XFA data is removed.
- Encrypted or password-protected PDFs are rejected rather than decrypted.
- pdf-lib runs on the main thread. Long jobs are split into chunks and yield between pages, and pdf.js parsing and rendering run in its worker, but very large files can still pause the UI briefly.
- The libraries load from a CDN, so the first visit needs a network connection.

## Project layout

```
index.html          UI markup + CSP
css/styles.css      Dark/light theme, responsive layout
js/app.js           Theme, tabs, tool bootstrapping
js/lib.js           Pinned library loading, pdf.js worker config, error mapping
js/utils.js         Validation, safe DOM helper, downloads, range parser, geometry
js/stage.js         Page preview with draggable/resizable overlay items
js/ui.js            Drop zones and accessible tabs
js/tools/*.js       One module per tool
server.js           Dependency-free static server (127.0.0.1)
```

## Ownership

Built and maintained by Radixyn. © 2026 Radixyn. All rights reserved. See [LICENSE](LICENSE). Third-party libraries and models keep their own licenses.
