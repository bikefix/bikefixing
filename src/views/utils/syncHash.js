import localFirst from '../../localFirst.js'

export function checkURLHashForDeviceSync() {
  if (typeof window === 'undefined' || !window.location) return null
  const hash = String(window.location.hash || '').trim()
  const search = String(window.location.search || '').trim()
  if (hash === '#draft' || hash.startsWith('#draft?')) {
    return null
  }
  if (
    !hash.includes('sync?') &&
    !hash.includes('share-sync?') &&
    !hash.includes('pair-device?') &&
    !hash.includes('code=') &&
    !search.includes('syncCode=')
  ) {
    return null
  }

  try {
    const rawQuery = hash.includes('?')
      ? hash.substring(hash.indexOf('?') + 1)
      : search.replace(/^\?/, '')
    const params = new URLSearchParams(rawQuery)
    const code = params.get('code') || params.get('syncCode') || params.get('col')
    const pass = params.get('pass') || params.get('pwd') || params.get('password')
    const lan = (params.get('lan') || '').trim()
    const role = (params.get('role') || '').trim()
    const rawScope = (params.get('scope') || '').trim().toLowerCase()
    const scope =
      rawScope === 'rider' || rawScope === 'customer'
        ? 'rider'
        : rawScope === 'workshop' || rawScope === 'shop'
          ? 'workshop'
          : role === 'customer' || role === 'rider'
            ? 'rider'
            : 'workshop'
    const name = (params.get('name') || '').trim()
    const enableFirestore = params.get('fs') === '1'
    let lanProof = null
    const rawLp = params.get('lp')
    if (rawLp) {
      try {
        lanProof = JSON.parse(rawLp)
      } catch {
        lanProof = null
      }
    }
    if (!code || !pass) {
      const err = new Error(
        !code && !pass
          ? 'Incomplete pairing link — missing sync code and passphrase. Scan the QR code again.'
          : !code
            ? 'Incomplete pairing link — missing sync code. Scan the QR code again.'
            : 'Incomplete pairing link — missing passphrase. Scan the QR code again.'
      )
      err.code = 'INCOMPLETE_PAIRING_LINK'
      return Promise.reject(err)
    }

    if (window.history && window.history.replaceState) {
      const safeSearch = new URLSearchParams(window.location.search || '')
      const keysToStrip = [
        'code',
        'syncCode',
        'col',
        'pass',
        'pwd',
        'password',
        'lan',
        'lp',
        'fs',
        'role',
        'scope',
        'name'
      ]
      keysToStrip.forEach((k) => safeSearch.delete(k))
      const qs = safeSearch.toString()
      window.history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`)
    }

    const syncChannel =
      typeof localFirst.SyncManager?.getChannel === 'function'
        ? localFirst.SyncManager.getChannel(scope)
        : localFirst.SyncManager
    return syncChannel
      .pairDevice(code, pass, lan, lanProof, {
        role,
        displayName: name,
        enableFirestore
      })
      .then((res) => ({
        scope: res.scope || scope,
        code: res.syncCode || code,
        merged: Boolean(res.merged),
        hadLocalRole: Boolean(res.hadLocalRole),
        pairedRole: res.pairedRole || null,
        pairedDisplayName: res.pairedDisplayName || ''
      }))
  } catch {
    return null
  }
}
