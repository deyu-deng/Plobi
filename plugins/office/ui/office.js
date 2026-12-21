(() => {
  const params = new URLSearchParams(window.location.search)
  const kind = (params.get('kind') || 'word').toUpperCase()
  const rawPath = params.get('path') || ''
  const fileName = rawPath.split(/[\\/]/).pop() || rawPath || '未命名文档'

  const kindEl = document.getElementById('office-kind')
  const pathEl = document.getElementById('office-path')
  const titleEl = document.getElementById('office-title')
  const descEl = document.getElementById('office-desc')
  const contentEl = document.getElementById('office-content')
  const openBtn = document.getElementById('office-open-external')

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
  if (openBtn && rawPath) {
    openBtn.hidden = false
    openBtn.addEventListener('click', () => {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'plobi:open-external', payload: { path: rawPath } }, '*')
      }
    })
  }

  function renderSlides(slides) {
    if (!contentEl) return
    contentEl.replaceChildren()
    for (let i = 0; i < slides.length; i += 1) {
      const card = document.createElement('article')
      card.className = 'office-slide'
      const num = document.createElement('div')
      num.className = 'office-slide-num'
      num.textContent = `Slide ${i + 1}`
      const text = document.createElement('div')
      text.className = 'office-slide-text'
      text.textContent = String(slides[i] ?? '')
      card.append(num, text)
      contentEl.append(card)
    }
    contentEl.hidden = false
    if (descEl) descEl.hidden = true
  }

  function renderTable(rows) {
    if (!contentEl) return
    contentEl.replaceChildren()
    const table = document.createElement('table')
    table.className = 'office-table'
    for (const row of rows) {
      const tr = document.createElement('tr')
      for (const cell of Array.isArray(row) ? row : [row]) {
        const td = document.createElement('td')
        td.textContent = String(cell ?? '')
        tr.append(td)
      }
      table.append(tr)
    }
    contentEl.append(table)
    contentEl.hidden = false
    if (descEl) descEl.hidden = true
  }

  function renderText(text) {
    if (!contentEl) return
    contentEl.replaceChildren()
    const pre = document.createElement('pre')
    pre.className = 'office-pre'
    pre.textContent = text
    contentEl.append(pre)
    contentEl.hidden = false
    if (descEl) descEl.hidden = true
  }

  window.addEventListener('message', event => {
    const data = event.data
    if (!data || typeof data !== 'object') return
    if (data.type !== 'plobi:document') return
    const payload = data.payload || {}
    if (payload.name && titleEl) titleEl.textContent = String(payload.name)
    if (payload.path && pathEl) {
      pathEl.textContent = String(payload.path)
      pathEl.title = String(payload.path)
    }
    if (Array.isArray(payload.slides) && payload.slides.length > 0) {
      renderSlides(payload.slides)
    } else if (Array.isArray(payload.rows) && payload.rows.length > 0) {
      renderTable(payload.rows)
    } else if (typeof payload.text === 'string' && payload.text.trim()) {
      renderText(payload.text)
    } else if (descEl) {
      descEl.hidden = false
      descEl.textContent = '当前文档暂不支持内嵌解析，可点击右上角用系统应用打开。'
    }
  })

  if (window.parent && window.parent !== window) {
    window.parent.postMessage({ type: 'plobi:ready', payload: { kind, path: rawPath } }, '*')
  }
})()
