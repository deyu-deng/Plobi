(() => {
  // 数一下这个文件被真正执行了多少次：每次切走再切回来，宿主都会把 iframe 重挂
  // （「打开才实例化、切走可销毁」），计数会从 0 重来 —— 那正是它该有的样子。
  let count = 0

  const countNode = document.getElementById('count')
  const bumpButton = document.getElementById('bump')

  if (bumpButton && countNode) {
    bumpButton.addEventListener('click', () => {
      count += 1
      countNode.textContent = String(count)
    })
  }

  // 协议里的招呼语（`plobi:ready`）：告诉宿主「我这边脚本跑起来了」。
  if (window.parent !== window) {
    window.parent.postMessage({ type: 'plobi:ready' }, '*')
  }
})()
