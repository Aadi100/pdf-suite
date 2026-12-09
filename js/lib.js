// Third-party libraries, all pinned to exact versions.
// pdf.js is imported as an ES module; pdf-lib and JSZip are classic UMD scripts
// loaded in index.html with Subresource Integrity hashes.
import * as pdfjsLib from 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs';

const PDFJS_BASE = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/';
pdfjsLib.GlobalWorkerOptions.workerSrc = `${PDFJS_BASE}build/pdf.worker.min.mjs`;

export { pdfjsLib };

export function getPDFLib() {
  const lib = globalThis.PDFLib;
  if (!lib) throw new Error('pdf-lib failed to load. Check your connection and reload the page.');
  return lib;
}

export function getJSZip() {
  const lib = globalThis.JSZip;
  if (!lib) throw new Error('JSZip failed to load. Check your connection and reload the page.');
  return lib;
}

/**
 * Open a PDF with pdf.js for rendering / text extraction. Parsing happens in the
 * pdf.js Web Worker so the UI thread stays responsive.
 * A copy of the bytes is passed because pdf.js transfers (detaches) the buffer.
 */
export async function openPdfjs(bytes) {
  const task = pdfjsLib.getDocument({
    data: bytes.slice(),
    isEvalSupported: false, // keep CSP free of 'unsafe-eval'
    cMapUrl: `${PDFJS_BASE}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${PDFJS_BASE}standard_fonts/`,
    enableXfa: false,
    disableAutoFetch: true,
  });
  // No onPassword handler: pdf.js then rejects with a PasswordException,
  // which friendlyPdfError turns into a clear message.
  try {
    return await task.promise;
  } catch (err) {
    throw friendlyPdfError(err);
  }
}

/** Load a PDF with pdf-lib for editing, with a readable error for encrypted / corrupt files. */
export async function openPdfLib(bytes) {
  const { PDFDocument } = getPDFLib();
  let doc;
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (err) {
    throw friendlyPdfError(err);
  }
  if (doc.isEncrypted) {
    throw new Error('This PDF is encrypted (password-protected or permission-restricted). Remove the protection in the app that created it, then try again.');
  }
  return doc;
}

export function friendlyPdfError(err) {
  const name = err && err.name;
  const msg = String((err && err.message) || err || '');
  if (name === 'PasswordException' || /encrypt|password/i.test(msg)) {
    return new Error('This PDF is encrypted or password-protected, so it cannot be processed here. Remove the protection first, then try again.');
  }
  if (name === 'InvalidPDFException' || /invalid pdf|failed to parse|no pdf header|expected|unexpected/i.test(msg)) {
    return new Error('This file appears to be damaged or is not a valid PDF.');
  }
  if (name === 'MissingPDFException') return new Error('The PDF could not be read.');
  return err instanceof Error ? err : new Error(msg || 'Unknown error while reading the PDF.');
}
