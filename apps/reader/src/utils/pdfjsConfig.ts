/**
 * Shared PDF.js loader with local WebAssembly decoders (`openjpeg.wasm`,
 * `jbig2.wasm`, `qcms_bg.wasm`, `quickjs-eval.wasm`), binary CJK CMaps,
 * and OffscreenCanvas enabled.
 */

let configured = false

export async function loadPdfjs() {
  const pdfjsLib = await import('pdfjs-dist')
  if (!configured) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs'
    configured = true
  }
  return pdfjsLib
}

export function createPdfDocumentParams(data: ArrayBuffer | Uint8Array) {
  return {
    data,
    wasmUrl: '/pdfjs-wasm/',
    cMapUrl: '/pdfjs-cmaps/',
    cMapPacked: true,
    isOffscreenCanvasSupported:
      typeof globalThis !== 'undefined' && 'OffscreenCanvas' in globalThis,
    useSystemFonts: true,
  }
}
