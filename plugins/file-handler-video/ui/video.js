(() => {
  const params = new URLSearchParams(window.location.search)
  const rawPath = params.get('path') || ''
  const rawSrc = params.get('src') || ''

  const extEl = document.getElementById('video-ext')
  const pathEl = document.getElementById('video-path')
  const speedEl = document.getElementById('video-speed')
  const prevBtn = document.getElementById('video-prev-frame')
  const nextBtn = document.getElementById('video-next-frame')
  const loopBtn = document.getElementById('video-loop')
  const snapBtn = document.getElementById('video-snap')
  const openBtn = document.getElementById('video-open-external')
  const videoEl = document.getElementById('video-el')
  const emptyEl = document.getElementById('video-empty')
  const statusLeftEl = document.getElementById('video-status-left')

  const FRAME_STEP_SEC = 1 / 30
  let currentPath = rawPath

  function setStatus(text) {
    if (statusLeftEl) statusLeftEl.textContent = text
  }

  function formatTime(sec) {
    const s = Math.max(0, Number(sec) || 0)
    const m = Math.floor(s / 60)
    const rem = (s % 60).toFixed(2).padStart(5, '0')
    return `${String(m).padStart(2, '0')}:${rem}`
  }

  function applySource(path, src) {
    currentPath = path || currentPath
    const name = currentPath.split(/[\\/]/).pop() || currentPath || 'video'
    const ext = name.includes('.') ? name.split('.').pop().toUpperCase() : 'VIDEO'
    if (extEl) extEl.textContent = ext
    if (pathEl) {
      pathEl.textContent = currentPath || name
      pathEl.title = currentPath || name
    }
    if (openBtn) openBtn.hidden = !currentPath
    if (src) {
      videoEl.src = src
      videoEl.hidden = false
      emptyEl.hidden = true
      setStatus('已加载视频')
    }
  }

  speedEl?.addEventListener('change', () => {
    videoEl.playbackRate = Number(speedEl.value) || 1
    setStatus(`倍速 ${videoEl.playbackRate}x`)
  })

  prevBtn?.addEventListener('click', () => {
    videoEl.pause()
    videoEl.currentTime = Math.max(0, videoEl.currentTime - FRAME_STEP_SEC)
    setStatus(`定位 ${formatTime(videoEl.currentTime)}`)
  })

  nextBtn?.addEventListener('click', () => {
    videoEl.pause()
    videoEl.currentTime = Math.min(videoEl.duration || Infinity, videoEl.currentTime + FRAME_STEP_SEC)
    setStatus(`定位 ${formatTime(videoEl.currentTime)}`)
  })

  loopBtn?.addEventListener('click', () => {
    videoEl.loop = !videoEl.loop
    loopBtn.classList.toggle('active', videoEl.loop)
    setStatus(videoEl.loop ? '已开启循环播放' : '已关闭循环播放')
  })

  snapBtn?.addEventListener('click', () => {
    if (!videoEl.videoWidth || !videoEl.videoHeight) return
    const canvas = document.createElement('canvas')
    canvas.width = videoEl.videoWidth
    canvas.height = videoEl.videoHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height)
    const a = document.createElement('a')
    a.href = canvas.toDataURL('image/png')
    const base = (currentPath.split(/[\\/]/).pop() || 'frame').replace(/\.[^.]+$/, '')
    a.download = `${base}_${formatTime(videoEl.currentTime).replace(':', '-')}.png`
    a.click()
    setStatus(`已截取当前帧 (${canvas.width}×${canvas.height})`)
  })

  openBtn?.addEventListener('click', () => {
    if (!currentPath) return
    window.parent?.postMessage({ type: 'plobi:open-external', payload: { path: currentPath } }, '*')
  })

  videoEl.addEventListener('loadedmetadata', () => {
    setStatus(`${videoEl.videoWidth}×${videoEl.videoHeight} · ${formatTime(videoEl.duration)}`)
  })

  videoEl.addEventListener('error', () => {
    setStatus('视频解码失败，可点击右上角用系统打开')
  })

  window.addEventListener('keydown', ev => {
    if (ev.code === 'Space' && !videoEl.hidden) {
      ev.preventDefault()
      if (videoEl.paused) void videoEl.play()
      else videoEl.pause()
    } else if (ev.code === 'ArrowLeft' && !videoEl.hidden) {
      ev.preventDefault()
      prevBtn?.click()
    } else if (ev.code === 'ArrowRight' && !videoEl.hidden) {
      ev.preventDefault()
      nextBtn?.click()
    }
  })

  window.addEventListener('message', ev => {
    const data = ev.data
    if (!data || typeof data !== 'object') return
    if (data.type === 'plobi:video' && data.payload) {
      applySource(data.payload.path, data.payload.src)
    }
  })

  applySource(rawPath, rawSrc)
  window.parent?.postMessage({ type: 'plobi:ready', payload: { path: currentPath } }, '*')
})()
