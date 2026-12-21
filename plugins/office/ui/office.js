(() => {
  const params = new URLSearchParams(window.location.search)
  const initialKind = (params.get('kind') || '').toLowerCase()
  const rawPath = params.get('path') || ''

  const kindEl = document.getElementById('office-kind')
  const pathEl = document.getElementById('office-path')
  const dirtyEl = document.getElementById('office-dirty')
  const searchEl = document.getElementById('office-search')
  const pdfBtn = document.getElementById('office-pdf-btn')
  const openBtn = document.getElementById('office-open-external')
  const saveBtn = document.getElementById('office-save-btn')
  const subbarEl = document.getElementById('office-subbar')
  const emptyEl = document.getElementById('office-empty')
  const titleEl = document.getElementById('office-title')
  const descEl = document.getElementById('office-desc')
  const editorEl = document.getElementById('office-editor')
  const fileInput = document.getElementById('office-file-input')
  const statusLeftEl = document.getElementById('office-status-left')
  const statusRightEl = document.getElementById('office-status-right')

  const state = {
    path: rawPath,
    name: rawPath.split(/[\\/]/).pop() || rawPath || '未命名文档',
    kind: initialKind || inferKind(rawPath) || 'office',
    dirty: false,
    query: '',
    // DOCX
    blocks: [],
    // PPTX
    slides: [],
    activeSlide: 0,
    // Sheet
    sheets: [],
    activeSheet: 0,
    activeCell: { r: 0, c: 0 },
    // Fallback text
    plainText: ''
  }

  function inferKind(p) {
    const ext = String(p || '').split(/[?#]/)[0].split('.').pop().toLowerCase()
    if (ext === 'pptx' || ext === 'ppt' || ext === 'odp') return 'pptx'
    if (ext === 'xlsx' || ext === 'xlsm' || ext === 'xls' || ext === 'csv' || ext === 'tsv') return 'sheet'
    if (ext === 'docx' || ext === 'doc' || ext === 'rtf' || ext === 'odt') return 'docx'
    return ''
  }

  function colName(idx) {
    let n = idx + 1
    let out = ''
    while (n > 0) {
      const rem = (n - 1) % 26
      out = String.fromCharCode(65 + rem) + out
      n = Math.floor((n - 1) / 26)
    }
    return out
  }

  function postToHost(type, payload) {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type, payload }, '*')
    }
  }

  function setStatus(left, right) {
    if (statusLeftEl && left !== undefined) statusLeftEl.textContent = left
    if (statusRightEl && right !== undefined) statusRightEl.textContent = right
  }

  function setDirty(flag) {
    state.dirty = Boolean(flag)
    if (dirtyEl) dirtyEl.hidden = !state.dirty
    if (saveBtn) saveBtn.disabled = !state.dirty
    postToHost('plobi:dirty', { dirty: state.dirty, path: state.path })
  }

  function syncHeader() {
    if (kindEl) kindEl.textContent = (state.kind || 'OFFICE').toUpperCase()
    if (pathEl) {
      pathEl.textContent = state.path || state.name
      pathEl.title = state.path || state.name
    }
    if (titleEl) titleEl.textContent = state.name
    if (openBtn) openBtn.hidden = !state.path
    if (pdfBtn) pdfBtn.hidden = !state.path
    if (saveBtn) {
      const editable = state.kind === 'docx' || state.kind === 'pptx' || state.kind === 'sheet'
      saveBtn.hidden = !editable || !state.blocks.length && !state.slides.length && !state.sheets.length
      saveBtn.disabled = !state.dirty
    }
  }

  function serializeForSave() {
    if (state.kind === 'docx') {
      return { blocks: state.blocks }
    }
    if (state.kind === 'pptx') {
      return { slides: state.slides }
    }
    if (state.kind === 'sheet') {
      return { sheets: state.sheets }
    }
    return { text: state.plainText }
  }

  function triggerSave() {
    if (!state.dirty && !state.path) return
    const data = serializeForSave()
    if (window.parent && window.parent !== window && state.path) {
      setStatus('正在保存...')
      postToHost('plobi:save', {
        path: state.path,
        name: state.name,
        kind: state.kind,
        data
      })
      return
    }
    // Standalone browser fallback: download CSV/TSV
    if (state.kind === 'sheet' && state.sheets[state.activeSheet]) {
      const sep = state.name.toLowerCase().endsWith('.tsv') ? '\t' : ','
      const rows = state.sheets[state.activeSheet].rows || []
      const text = rows
        .map(row =>
          (Array.isArray(row) ? row : [row])
            .map(cell => {
              const s = String(cell ?? '')
              return s.includes(sep) || s.includes('"') || s.includes('\n')
                ? `"${s.replaceAll('"', '""')}"`
                : s
            })
            .join(sep)
        )
        .join('\n')
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = state.name || 'sheet.csv'
      a.click()
      URL.revokeObjectURL(a.href)
      setDirty(false)
      setStatus(`已导出 ${state.name}`)
    }
  }

  function makeBtn(label, onClick, extraClass = '') {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = `office-btn ${extraClass}`.trim()
    btn.textContent = label
    btn.addEventListener('click', onClick)
    return btn
  }

  function renderDocx() {
    subbarEl.hidden = false
    subbarEl.replaceChildren(
      makeBtn('+ 正文段落', () => {
        state.blocks.push({ kind: 'paragraph', heading: 0, text: '' })
        setDirty(true)
        render()
      }),
      makeBtn('+ 标题', () => {
        state.blocks.push({ kind: 'paragraph', heading: 2, text: '新章节标题' })
        setDirty(true)
        render()
      }),
      makeBtn('+ 表格', () => {
        state.blocks.push({ kind: 'table', rows: [['列 1', '列 2'], ['', '']] })
        setDirty(true)
        render()
      })
    )

    const scroll = document.createElement('div')
    scroll.className = 'docx-scroll'
    const paper = document.createElement('article')
    paper.className = 'docx-paper'

    const q = state.query.trim().toLowerCase()
    let totalChars = 0

    state.blocks.forEach((block, idx) => {
      const row = document.createElement('div')
      row.className = 'docx-block'

      if (block.kind === 'table') {
        const wrap = document.createElement('div')
        wrap.className = 'docx-table-wrap'
        const table = document.createElement('table')
        table.className = 'office-table'
        ;(block.rows || []).forEach((r, rIdx) => {
          const tr = document.createElement('tr')
          ;(Array.isArray(r) ? r : [r]).forEach((cell, cIdx) => {
            const td = document.createElement('td')
            const input = document.createElement('input')
            input.className = 'sheet-cell-input'
            input.value = String(cell ?? '')
            totalChars += input.value.length
            if (q && input.value.toLowerCase().includes(q)) {
              input.classList.add('sheet-cell-match')
            }
            input.addEventListener('input', () => {
              state.blocks[idx].rows[rIdx][cIdx] = input.value
              setDirty(true)
            })
            td.append(input)
            tr.append(td)
          })
          table.append(tr)
        })
        wrap.append(table)
        row.append(wrap)
      } else {
        const ta = document.createElement('textarea')
        const h = Number(block.heading || 0)
        ta.className = `docx-block-input ${h >= 1 && h <= 3 ? `h${h}` : ''}`.trim()
        ta.rows = Math.max(1, Math.min(8, Math.ceil((String(block.text || '').length || 1) / 48)))
        ta.value = String(block.text || '')
        totalChars += ta.value.length
        if (q && ta.value.toLowerCase().includes(q)) {
          row.classList.add('is-match')
        }
        ta.addEventListener('input', () => {
          state.blocks[idx].text = ta.value
          setDirty(true)
        })
        row.append(ta)
      }

      const ctrls = document.createElement('div')
      ctrls.className = 'docx-block-controls'

      if (block.kind !== 'table') {
        const sel = document.createElement('select')
        sel.className = 'docx-level-select'
        ;[
          [0, '正文'],
          [1, 'H1'],
          [2, 'H2'],
          [3, 'H3']
        ].forEach(([val, text]) => {
          const opt = document.createElement('option')
          opt.value = String(val)
          opt.textContent = text
          if (Number(block.heading || 0) === val) opt.selected = true
          sel.append(opt)
        })
        sel.addEventListener('change', () => {
          state.blocks[idx].heading = Number(sel.value)
          setDirty(true)
          render()
        })
        ctrls.append(sel)
      }

      const upBtn = document.createElement('button')
      upBtn.type = 'button'
      upBtn.className = 'docx-mini-btn'
      upBtn.textContent = '↑'
      upBtn.title = '上移'
      upBtn.disabled = idx === 0
      upBtn.addEventListener('click', () => {
        const [item] = state.blocks.splice(idx, 1)
        state.blocks.splice(idx - 1, 0, item)
        setDirty(true)
        render()
      })

      const downBtn = document.createElement('button')
      downBtn.type = 'button'
      downBtn.className = 'docx-mini-btn'
      downBtn.textContent = '↓'
      downBtn.title = '下移'
      downBtn.disabled = idx === state.blocks.length - 1
      downBtn.addEventListener('click', () => {
        const [item] = state.blocks.splice(idx, 1)
        state.blocks.splice(idx + 1, 0, item)
        setDirty(true)
        render()
      })

      const delBtn = document.createElement('button')
      delBtn.type = 'button'
      delBtn.className = 'docx-mini-btn'
      delBtn.textContent = '×'
      delBtn.title = '删除'
      delBtn.addEventListener('click', () => {
        state.blocks.splice(idx, 1)
        setDirty(true)
        render()
      })

      ctrls.append(upBtn, downBtn, delBtn)
      row.append(ctrls)
      paper.append(row)
    })

    scroll.append(paper)
    editorEl.replaceChildren(scroll)
    setStatus('DOCX 编辑模式', `${state.blocks.length} 个区块 · ${totalChars} 字符`)
  }

  function renderPptx() {
    if (state.activeSlide >= state.slides.length) {
      state.activeSlide = Math.max(0, state.slides.length - 1)
    }

    subbarEl.hidden = false
    subbarEl.replaceChildren(
      makeBtn('+ 新增幻灯片', () => {
        state.slides.splice(state.activeSlide + 1, 0, {
          index: state.slides.length + 1,
          title: '新幻灯片标题',
          body: '',
          notes: ''
        })
        state.activeSlide += 1
        setDirty(true)
        render()
      }),
      makeBtn('复制当前页', () => {
        const cur = state.slides[state.activeSlide]
        if (!cur) return
        state.slides.splice(state.activeSlide + 1, 0, { ...cur })
        state.activeSlide += 1
        setDirty(true)
        render()
      }),
      makeBtn(
        '删除当前页',
        () => {
          if (state.slides.length <= 1) return
          state.slides.splice(state.activeSlide, 1)
          state.activeSlide = Math.max(0, state.activeSlide - 1)
          setDirty(true)
          render()
        },
        'office-btn-danger'
      )
    )

    const layout = document.createElement('div')
    layout.className = 'pptx-layout'

    const rail = document.createElement('aside')
    rail.className = 'pptx-rail'
    const q = state.query.trim().toLowerCase()

    state.slides.forEach((slide, i) => {
      const thumb = document.createElement('button')
      thumb.type = 'button'
      thumb.className = `pptx-thumb ${i === state.activeSlide ? 'active' : ''}`
      const hit =
        q &&
        `${slide.title || ''}\n${slide.body || ''}\n${slide.notes || ''}`.toLowerCase().includes(q)
      if (hit) thumb.classList.add('is-match')

      const num = document.createElement('div')
      num.className = 'pptx-thumb-num'
      num.textContent = `Slide ${i + 1}`
      const t = document.createElement('div')
      t.className = 'pptx-thumb-title'
      t.textContent = slide.title || '（无标题）'
      thumb.append(num, t)
      thumb.addEventListener('click', () => {
        state.activeSlide = i
        render()
      })
      rail.append(thumb)
    })

    const stageWrap = document.createElement('section')
    stageWrap.className = 'pptx-stage-wrap'
    const cur = state.slides[state.activeSlide]

    if (cur) {
      const canvas = document.createElement('div')
      canvas.className = 'pptx-canvas'

      const titleInput = document.createElement('input')
      titleInput.className = 'pptx-title-input'
      titleInput.placeholder = '幻灯片标题'
      titleInput.value = cur.title || ''
      titleInput.addEventListener('input', () => {
        state.slides[state.activeSlide].title = titleInput.value
        setDirty(true)
        const activeThumbTitle = rail.querySelector('.pptx-thumb.active .pptx-thumb-title')
        if (activeThumbTitle) activeThumbTitle.textContent = titleInput.value || '（无标题）'
      })

      const bodyInput = document.createElement('textarea')
      bodyInput.className = 'pptx-body-input'
      bodyInput.placeholder = '在此输入幻灯片正文内容（每行一段）'
      bodyInput.value = cur.body || ''
      bodyInput.addEventListener('input', () => {
        state.slides[state.activeSlide].body = bodyInput.value
        setDirty(true)
      })

      canvas.append(titleInput, bodyInput)
      stageWrap.append(canvas)

      const notesBox = document.createElement('div')
      notesBox.className = 'pptx-notes'
      const notesLabel = document.createElement('div')
      notesLabel.className = 'pptx-notes-label'
      notesLabel.textContent = '演讲者备注'
      const notesInput = document.createElement('textarea')
      notesInput.className = 'pptx-notes-input'
      notesInput.placeholder = '添加备注...'
      notesInput.value = cur.notes || ''
      notesInput.addEventListener('input', () => {
        state.slides[state.activeSlide].notes = notesInput.value
        setDirty(true)
      })
      notesBox.append(notesLabel, notesInput)
      stageWrap.append(notesBox)
    }

    layout.append(rail, stageWrap)
    editorEl.replaceChildren(layout)
    setStatus('PPTX 编辑模式', `第 ${state.activeSlide + 1} / ${state.slides.length} 页`)
  }

  function ensureSheetRect(sheet) {
    if (!sheet.rows.length) {
      sheet.rows = [['', '', '']]
    }
    const maxCols = Math.max(1, ...sheet.rows.map(r => (Array.isArray(r) ? r.length : 1)))
    return maxCols
  }

  function renderSheet() {
    if (!state.sheets.length) {
      state.sheets = [{ name: 'Sheet1', rows: [['']] }]
    }
    if (state.activeSheet >= state.sheets.length) {
      state.activeSheet = 0
    }
    const sheet = state.sheets[state.activeSheet]
    const colCount = ensureSheetRect(sheet)

    const refBox = document.createElement('span')
    refBox.className = 'office-formula-ref'
    refBox.textContent = `${colName(state.activeCell.c)}${state.activeCell.r + 1}`

    const formulaInput = document.createElement('input')
    formulaInput.className = 'office-formula-input'
    const curVal = sheet.rows[state.activeCell.r]?.[state.activeCell.c] ?? ''
    formulaInput.value = String(curVal)
    formulaInput.placeholder = '编辑当前单元格内容'
    formulaInput.addEventListener('input', () => {
      const { r, c } = state.activeCell
      while (sheet.rows.length <= r) sheet.rows.push([])
      sheet.rows[r][c] = formulaInput.value
      const cellEl = editorEl.querySelector(`input[data-r="${r}"][data-c="${c}"]`)
      if (cellEl) cellEl.value = formulaInput.value
      setDirty(true)
    })

    subbarEl.hidden = false
    subbarEl.replaceChildren(
      refBox,
      formulaInput,
      makeBtn('+ 行', () => {
        sheet.rows.push(Array(colCount).fill(''))
        setDirty(true)
        render()
      }),
      makeBtn('+ 列', () => {
        sheet.rows.forEach(r => r.push(''))
        setDirty(true)
        render()
      }),
      makeBtn(
        '删行',
        () => {
          if (sheet.rows.length <= 1) return
          sheet.rows.splice(state.activeCell.r, 1)
          state.activeCell.r = Math.max(0, state.activeCell.r - 1)
          setDirty(true)
          render()
        },
        'office-btn-danger'
      )
    )

    const layout = document.createElement('div')
    layout.className = 'sheet-layout'

    const scroll = document.createElement('div')
    scroll.className = 'sheet-scroll'
    const table = document.createElement('table')
    table.className = 'office-table'

    const thead = document.createElement('thead')
    const htr = document.createElement('tr')
    const corner = document.createElement('th')
    corner.className = 'corner'
    htr.append(corner)
    for (let c = 0; c < colCount; c += 1) {
      const th = document.createElement('th')
      th.textContent = colName(c)
      htr.append(th)
    }
    thead.append(htr)
    table.append(thead)

    const tbody = document.createElement('tbody')
    const q = state.query.trim().toLowerCase()
    sheet.rows.forEach((row, r) => {
      const tr = document.createElement('tr')
      const rh = document.createElement('th')
      rh.className = 'row-head'
      rh.textContent = String(r + 1)
      tr.append(rh)

      for (let c = 0; c < colCount; c += 1) {
        const td = document.createElement('td')
        const input = document.createElement('input')
        input.className = 'sheet-cell-input'
        input.dataset.r = String(r)
        input.dataset.c = String(c)
        const val = String((Array.isArray(row) ? row[c] : c === 0 ? row : '') ?? '')
        input.value = val
        if (q && val.toLowerCase().includes(q)) {
          input.classList.add('sheet-cell-match')
        }
        input.addEventListener('focus', () => {
          state.activeCell = { r, c }
          refBox.textContent = `${colName(c)}${r + 1}`
          formulaInput.value = input.value
        })
        input.addEventListener('input', () => {
          while (sheet.rows.length <= r) sheet.rows.push([])
          sheet.rows[r][c] = input.value
          formulaInput.value = input.value
          setDirty(true)
        })
        td.append(input)
        tr.append(td)
      }
      tbody.append(tr)
    })
    table.append(tbody)
    scroll.append(table)
    layout.append(scroll)

    if (state.sheets.length > 1) {
      const tabs = document.createElement('div')
      tabs.className = 'sheet-tabs'
      state.sheets.forEach((s, idx) => {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = `sheet-tab ${idx === state.activeSheet ? 'active' : ''}`
        btn.textContent = s.name || `Sheet${idx + 1}`
        btn.addEventListener('click', () => {
          state.activeSheet = idx
          state.activeCell = { r: 0, c: 0 }
          render()
        })
        tabs.append(btn)
      })
      layout.append(tabs)
    }

    editorEl.replaceChildren(layout)
    setStatus('表格编辑模式', `${sheet.rows.length} 行 × ${colCount} 列 · ${sheet.name}`)
  }

  function render() {
    syncHeader()
    const hasDoc =
      (state.kind === 'docx' && state.blocks.length > 0) ||
      (state.kind === 'pptx' && state.slides.length > 0) ||
      (state.kind === 'sheet' && state.sheets.length > 0) ||
      Boolean(state.plainText)

    if (!hasDoc) {
      emptyEl.hidden = false
      editorEl.hidden = true
      subbarEl.hidden = true
      setStatus('就绪', '')
      return
    }

    emptyEl.hidden = true
    editorEl.hidden = false

    if (state.kind === 'docx') {
      renderDocx()
    } else if (state.kind === 'pptx') {
      renderPptx()
    } else if (state.kind === 'sheet') {
      renderSheet()
    } else {
      subbarEl.hidden = true
      const pre = document.createElement('pre')
      pre.className = 'office-pre'
      pre.textContent = state.plainText
      editorEl.replaceChildren(pre)
      setStatus('只读文本预览', `${state.plainText.length} 字符`)
    }
  }

  function loadDelimitedText(name, text) {
    const sep = name.toLowerCase().endsWith('.tsv') ? '\t' : ','
    const rows = text
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .split('\n')
      .filter((line, idx, arr) => idx < arr.length - 1 || line.length > 0)
      .map(line => line.split(sep))
    state.name = name
    state.kind = 'sheet'
    state.sheets = [{ name: name.replace(/\.[^.]+$/, '') || 'Sheet1', rows }]
    state.activeSheet = 0
    state.activeCell = { r: 0, c: 0 }
    setDirty(false)
    render()
  }

  function loadPayload(payload) {
    if (!payload || typeof payload !== 'object') return
    if (payload.path) state.path = String(payload.path)
    if (payload.name) {
      state.name = String(payload.name)
    } else if (state.path) {
      state.name = state.path.split(/[\\/]/).pop() || state.path
    }
    const inferred = payload.kind || inferKind(state.path) || inferKind(state.name)

    state.blocks = []
    state.slides = []
    state.sheets = []
    state.plainText = ''

    if (Array.isArray(payload.blocks) && payload.blocks.length > 0) {
      state.kind = 'docx'
      state.blocks = payload.blocks.map(b =>
        b && b.kind === 'table'
          ? { kind: 'table', rows: (b.rows || []).map(r => [...r]) }
          : { kind: 'paragraph', heading: Number(b?.heading || 0), text: String(b?.text || '') }
      )
    } else if (Array.isArray(payload.slides) && payload.slides.length > 0) {
      state.kind = 'pptx'
      state.slides = payload.slides.map((s, i) =>
        typeof s === 'string'
          ? { index: i + 1, title: s.split('\n')[0] || '', body: s.split('\n').slice(1).join('\n'), notes: '' }
          : {
              index: Number(s?.index || i + 1),
              title: String(s?.title || ''),
              body: String(s?.body || ''),
              notes: String(s?.notes || '')
            }
      )
      state.activeSlide = 0
    } else if (Array.isArray(payload.sheets) && payload.sheets.length > 0) {
      state.kind = 'sheet'
      state.sheets = payload.sheets.map((s, i) => ({
        name: String(s?.name || `Sheet${i + 1}`),
        rows: Array.isArray(s?.rows) ? s.rows.map(r => (Array.isArray(r) ? [...r] : [r])) : [['']]
      }))
      state.activeSheet = 0
      state.activeCell = { r: 0, c: 0 }
    } else if (Array.isArray(payload.rows) && payload.rows.length > 0) {
      state.kind = 'sheet'
      state.sheets = [
        {
          name: state.name.replace(/\.[^.]+$/, '') || 'Sheet1',
          rows: payload.rows.map(r => (Array.isArray(r) ? [...r] : [r]))
        }
      ]
      state.activeSheet = 0
      state.activeCell = { r: 0, c: 0 }
    } else if (typeof payload.text === 'string' && payload.text.trim()) {
      if (inferred === 'docx') {
        state.kind = 'docx'
        state.blocks = payload.text
          .split(/\n{2,}/)
          .map(line => line.trim())
          .filter(Boolean)
          .map(text => ({ kind: 'paragraph', heading: 0, text }))
      } else {
        state.kind = inferred || 'text'
        state.plainText = payload.text
      }
    } else {
      state.kind = inferred || state.kind
      if (descEl) descEl.textContent = '当前文档暂不支持内嵌编辑，可点击右上角用系统应用打开。'
    }

    setDirty(false)
    render()
  }

  searchEl?.addEventListener('input', () => {
    state.query = searchEl.value || ''
    render()
  })

  saveBtn?.addEventListener('click', triggerSave)
  pdfBtn?.addEventListener('click', () => {
    if (!state.path) return
    postToHost('plobi:convert-pdf', { path: state.path })
    setStatus('已请求导出 PDF...')
  })
  openBtn?.addEventListener('click', () => {
    if (!state.path) return
    postToHost('plobi:open-external', { path: state.path })
  })

  fileInput?.addEventListener('change', () => {
    const file = fileInput.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => loadDelimitedText(file.name, String(reader.result || ''))
    reader.readAsText(file, 'utf-8')
  })

  window.addEventListener('dragover', event => {
    event.preventDefault()
  })
  window.addEventListener('drop', event => {
    event.preventDefault()
    const file = event.dataTransfer?.files?.[0]
    if (!file) return
    if (/\.(csv|tsv|txt)$/i.test(file.name)) {
      const reader = new FileReader()
      reader.onload = () => loadDelimitedText(file.name, String(reader.result || ''))
      reader.readAsText(file, 'utf-8')
    }
  })

  window.addEventListener('keydown', event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      triggerSave()
    }
  })

  window.addEventListener('message', event => {
    const data = event.data
    if (!data || typeof data !== 'object') return
    if (data.type === 'plobi:document') {
      loadPayload(data.payload || {})
    } else if (data.type === 'plobi:saved') {
      const ok = Boolean(data.payload?.ok)
      if (ok) {
        setDirty(false)
        setStatus('已保存')
      } else {
        setStatus(`保存失败：${data.payload?.error || '未知错误'}`)
      }
    }
  })

  syncHeader()
  postToHost('plobi:ready', { kind: state.kind, path: state.path })
})()
