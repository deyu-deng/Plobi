(() => {
  const params = new URLSearchParams(window.location.search)
  const kind = (params.get('kind') || 'word').toUpperCase()
  const rawPath = params.get('path') || ''
  const fileName = rawPath.split(/[\\/]/).pop() || rawPath || 'Untitled'

  const kindEl = document.getElementById('office-kind')
  const pathEl = document.getElementById('office-path')
  const titleEl = document.getElementById('office-title')

  if (kindEl) {
    kindEl.textContent = kind
  }

  if (pathEl) {
    pathEl.textContent = rawPath || fileName
    pathEl.title = rawPath
  }

  if (titleEl) {
    titleEl.textContent = fileName
  }

  if (window.parent && window.parent !== window) {
    window.parent.postMessage({ type: 'plobi:ready', payload: { kind, path: rawPath } }, '*')
  }
})()
