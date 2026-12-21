function normalizeBaseUrl(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  try {
    const url = new URL(raw)
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      (url.pathname !== '/' && url.pathname !== '') ||
      url.search ||
      url.hash ||
      url.hostname.toLowerCase() === 'localhost' ||
      url.hostname === '::1' ||
      url.hostname.startsWith('127.')
    ) {
      return ''
    }
    return url.origin
  } catch {
    return ''
  }
}

function isIPv4Address(value) {
  const parts = String(value || '').split('.')
  return (
    parts.length === 4 &&
    parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255)
  )
}

export function normalizeLanSyncDiscovery(value) {
  const source = value && typeof value === 'object' ? value : {}
  const addresses = Array.from(
    new Set(
      (Array.isArray(source.addresses) ? source.addresses : [])
        .map((address) => String(address || '').trim())
        .filter((address) => isIPv4Address(address) && !address.startsWith('127.'))
    )
  )
    .sort()
    .slice(0, 16)
  const portValue = Number(source.port)
  return {
    addresses,
    port:
      Number.isInteger(portValue) && portValue >= 1 && portValue <= 65535
        ? portValue
        : 8787,
    protocol: source.protocol === 'https:' ? 'https:' : 'http:',
    serverUrl: normalizeBaseUrl(source.serverUrl),
    updatedAt: Math.max(0, Number(source.updatedAt) || 0)
  }
}
