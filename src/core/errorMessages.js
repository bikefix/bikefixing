/**
 * Shared human-friendly error classification & formatting for encryption,
 * multi-device sync, QR pairing, Local LAN sync, backup import, and shared jobs.
 */

export function isWrongPassphraseError(err) {
  if (!err) return false
  if (err.code === 'WRONG_PASSPHRASE') return true
  if (err.name === 'OperationError') return true
  const msg = String(err.message || err || '')
  return /wrong password|wrong passphrase|wrong .*passphrase|different master passphrase|could not decrypt/i.test(
    msg
  )
}

export function isMissingPassphraseError(err) {
  if (!err) return false
  if (err.code === 'MISSING_PASSPHRASE') return true
  const msg = String(err.message || err || '')
  return /passphrase required|no master passphrase|password.*required/i.test(msg)
}

export function isNetworkOrOfflineError(err) {
  if (!err) return false
  if (err.code === 'NETWORK_ERROR' || err.code === 'unavailable' || err.code === 'OFFLINE') {
    return true
  }
  const msg = String(err.message || err || '')
  return /failed to fetch|networkerror|network error|err_connection|err_internet|offline|unavailable|could not reach|firestore not available|timeout|timed out/i.test(
    msg
  )
}

export function isAuthOrPermissionError(err) {
  if (!err) return false
  if (err.code === 'UNAUTHORIZED' || err.code === 'permission-denied') return true
  const msg = String(err.message || err || '')
  return /http 401|http 403|unauthorized|not authorized|permission_denied|permission-denied|private key/i.test(
    msg
  )
}

export function isSignatureError(err) {
  if (!err) return false
  if (err.code === 'INVALID_SIGNATURE') return true
  const msg = String(err.message || err || '')
  return /invalid signature|unsigned update|signature verification failed|unauthorized writer/i.test(
    msg
  )
}

/**
 * Convert raw crypto / network / JSON / sync errors into clear, actionable guidance.
 *
 * @param {unknown} err
 * @param {{ kind?: 'backup'|'channel'|'pairing'|'shared_job'|'lan'|'generic', syncCode?: string, fileName?: string, lanUrl?: string }} [context]
 */
export function formatUserError(err, context = {}) {
  const kind = context.kind || 'generic'
  const syncCode = String(context.syncCode || '').trim()
  const fileName = String(context.fileName || '').trim()
  const lanUrl = String(context.lanUrl || '').trim()
  const rawMsg = String((err && err.message) || (typeof err === 'string' ? err : '') || '').trim()

  if (isMissingPassphraseError(err)) {
    if (kind === 'backup') {
      return `This backup file${fileName ? ` ("${fileName}")` : ''} is encrypted. Enter the Backup Passphrase above, then select the file again.`
    }
    if (kind === 'shared_job') {
      return 'Please enter the Share Key / Password from your bike shop to unlock this job.'
    }
    return 'Please enter and save your Master Encryption Passphrase first.'
  }

  if (isWrongPassphraseError(err)) {
    if (kind === 'backup') {
      return `Wrong Backup Passphrase — could not decrypt${fileName ? ` "${fileName}"` : ' this backup file'}. Check for typos (passphrases are case-sensitive) and try again.`
    }
    if (kind === 'shared_job') {
      return 'Wrong Share Password — decryption failed for this shared job. Double-check the Share Key from your bike shop (case-sensitive) and try again.'
    }
    if (kind === 'pairing') {
      return `Wrong Master Passphrase in this pairing link${syncCode ? ` for channel ${syncCode}` : ''} — the workshop may have changed its passphrase. Generate a fresh QR code on the primary device.`
    }
    if (kind === 'lan') {
      return `Wrong Master Passphrase — could not decrypt data from the Local LAN server${syncCode ? ` (channel ${syncCode})` : ''}. Make sure both devices use the exact same passphrase (case-sensitive).`
    }
    return `Wrong Master Passphrase${syncCode ? ` for Sync Channel ${syncCode}` : ''} — existing synced data was encrypted with a different passphrase. Check for typos (case-sensitive) or generate a new Sync Code.`
  }

  if (err && err.code === 'INCOMPLETE_PAIRING_LINK') {
    return (
      rawMsg ||
      'Incomplete pairing link — missing Sync Channel Code or Master Passphrase. Please scan the QR code again.'
    )
  }

  if (
    (err && (err.code === 'CORRUPTED_CIPHERTEXT' || err.code === 'CORRUPTED_PAYLOAD')) ||
    (err && err.name === 'InvalidCharacterError')
  ) {
    if (kind === 'backup') {
      return `Could not decrypt${fileName ? ` "${fileName}"` : ' this file'} — the encrypted backup appears corrupted or incomplete.`
    }
    return 'Encrypted sync data appears corrupted or incomplete.'
  }

  if (
    (err && err.code === 'INVALID_JSON') ||
    (err && err.name === 'SyntaxError') ||
    /unexpected token|not valid json|json\.parse/i.test(rawMsg)
  ) {
    if (kind === 'backup') {
      return `Could not read${fileName ? ` "${fileName}"` : ' this file'} — it is not a valid Bikefix JSON backup file.`
    }
    return 'Data format was invalid or corrupted JSON.'
  }

  if (isSignatureError(err)) {
    return 'Security check failed: cryptographic signature verification did not pass. Refusing to load untrusted data.'
  }

  if (isAuthOrPermissionError(err)) {
    if (kind === 'lan' || /lan/i.test(rawMsg)) {
      return 'Local LAN server rejected this device (unauthorized or expired pairing code). Scan a fresh QR code from the primary workshop device.'
    }
    if (rawMsg) return rawMsg
    return 'Permission denied — this device is not authorized for that action.'
  }

  if (err && err.name === 'QuotaExceededError') {
    return 'Browser storage is full. Clear cached bike shops or free up browser storage and try again.'
  }

  if (/invite.*already used|invite.*expired|invite.*not found|invalid invite/i.test(rawMsg)) {
    return rawMsg
  }

  if (/not found/i.test(rawMsg)) {
    if (kind === 'shared_job') {
      return 'Shared job not found — double-check the Share ID or ask your bike shop to re-share the link.'
    }
    return rawMsg
  }

  if (isNetworkOrOfflineError(err)) {
    if (kind === 'lan') {
      return `Could not reach the Local LAN Sync server${lanUrl ? ` (${lanUrl})` : ''}. Make sure the server is running and this device is on the same Wi-Fi network.`
    }
    if (kind === 'shared_job') {
      return 'Could not reach the cloud to load this shared job — check your internet connection and try again.'
    }
    return 'Could not reach the sync server — check your internet or Wi-Fi connection and try again.'
  }

  return rawMsg || 'An unexpected error occurred. Please try again.'
}
