/**
 * Entry point bundled into `.genoffice/dist/engine.cjs` by `genoffice-build.mjs`.
 * Re-exports only the pure-TS engines used by `genoffice-host.mjs` (no Electron).
 */
export {
  openPptx,
  savePptx,
  commitSaved,
  getSlideNotes,
  setSlideNotes,
  insertBlankSlide,
  duplicateSlide,
  deleteSlide,
} from './.genoffice/src/packages/pptx-engine/src/index.ts'

export {
  buildRenderSlide,
} from './.genoffice/src/packages/pptx-render/src/index.ts'

export {
  parseDocx,
  saveDocx,
} from './.genoffice/src/packages/docx-engine/src/index.ts'
