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
  moveSlide,
  addElement,
  addPicture,
  addTable,
  deleteElement,
  reorderElement,
  setSlideBackground,
  resetSlideBackground,
  setSlideBgGraphicsHidden,
  setSlideSize,
  listSlideLayouts,
  setSlideLayout,
  resetSlideLayout,
  getSlideTransition,
  setSlideTransition,
  getSlideTransitionOptions,
  setSlideTransitionOptions,
  getSlideAdvanceTime,
  setSlideAdvanceTime,
  TRANSITION_KINDS,
  ANIM_EFFECTS,
  getSlideAnimations,
  setSlideAnimations,
  elementSpid,
  setSlideHidden,
  getSlideHidden,
  replaceAllInDeck,
  getSlideComments,
  addSlideComment,
  deleteSlideComment,
} from './.genoffice/src/packages/pptx-engine/src/index.ts'

export {
  buildRenderSlide,
} from './.genoffice/src/packages/pptx-render/src/index.ts'

export {
  parseDocx,
  saveDocx,
} from './.genoffice/src/packages/docx-engine/src/index.ts'
