const STATUS_BANNER_SELECTOR = '.status-banner-success'
const DISMISS_DELAY_MS = 5000
const FADE_DURATION_MS = 500

const scheduledElements = new WeakSet()

export function findStatusBannerSuccess(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return []
  return Array.from(root.querySelectorAll(STATUS_BANNER_SELECTOR))
}

export function scheduleStatusBannerDismiss(el) {
  if (!el || typeof el !== 'object' || scheduledElements.has(el)) return
  scheduledElements.add(el)
  setTimeout(() => {
    if (!el.parentNode) return
    el.classList.add('status-banner-fading')
    setTimeout(() => {
      if (el.parentNode) el.parentNode.removeChild(el)
    }, FADE_DURATION_MS)
  }, DISMISS_DELAY_MS)
}

export function setupStatusBannerAutoDismiss(root = document) {
  if (!root || typeof root.querySelectorAll !== 'function') return () => {}
  findStatusBannerSuccess(root).forEach(scheduleStatusBannerDismiss)
  if (typeof MutationObserver === 'undefined') return () => {}
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (!node || node.nodeType !== 1) continue
        if (node.matches && node.matches(STATUS_BANNER_SELECTOR)) {
          scheduleStatusBannerDismiss(node)
        } else if (typeof node.querySelectorAll === 'function') {
          findStatusBannerSuccess(node).forEach(scheduleStatusBannerDismiss)
        }
      }
    }
  })
  observer.observe(root, { childList: true, subtree: true })
  return () => observer.disconnect()
}
