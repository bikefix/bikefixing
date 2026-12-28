/**
 * Shared human-friendly error classification & formatting for encryption,
 * multi-device sync, QR pairing, Local LAN sync, backup import, and shared jobs.
 */
import { t } from '../i18n/index.js'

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
      return t('error.missing_passphrase_backup', {
        filePart: fileName ? ` ("${fileName}")` : ''
      })
    }
    if (kind === 'shared_job') {
      return t('error.missing_passphrase_shared_job')
    }
    return t('error.missing_passphrase_generic')
  }

  if (isWrongPassphraseError(err)) {
    if (kind === 'backup') {
      return t('error.wrong_passphrase_backup', {
        filePart: fileName ? ` for "${fileName}"` : ''
      })
    }
    if (kind === 'shared_job') {
      return t('error.wrong_passphrase_shared_job')
    }
    if (kind === 'pairing') {
      return t('error.wrong_passphrase_pairing')
    }
    if (kind === 'lan') {
      return t('error.wrong_passphrase_lan')
    }
    return t('error.wrong_passphrase_channel', {
      channelPart: syncCode ? ` for sync channel ${syncCode}` : ''
    })
  }

  if (err && err.code === 'INCOMPLETE_PAIRING_LINK') {
    return rawMsg || t('error.incomplete_pairing_link')
  }

  if (
    (err && (err.code === 'CORRUPTED_CIPHERTEXT' || err.code === 'CORRUPTED_PAYLOAD')) ||
    (err && err.name === 'InvalidCharacterError')
  ) {
    if (kind === 'backup') {
      return t('error.corrupted_backup', {
        filePart: fileName ? ` "${fileName}"` : ' this backup'
      })
    }
    return t('error.corrupted_sync')
  }

  if (
    (err && err.code === 'INVALID_JSON') ||
    (err && err.name === 'SyntaxError') ||
    /unexpected token|not valid json|json\.parse/i.test(rawMsg)
  ) {
    if (kind === 'backup') {
      return t('error.invalid_json_backup', {
        filePart: fileName ? ` "${fileName}"` : ' this file'
      })
    }
    return t('error.invalid_json_generic')
  }

  if (isSignatureError(err)) {
    return t('error.invalid_signature')
  }

  if (isAuthOrPermissionError(err)) {
    if (kind === 'lan' || /lan/i.test(rawMsg)) {
      return t('error.lan_not_paired')
    }
    if (/private key/i.test(rawMsg)) {
      return t('error.owner_only')
    }
    if (rawMsg) return rawMsg
    return t('error.not_allowed')
  }

  if (err && err.name === 'QuotaExceededError') {
    return t('error.storage_full')
  }

  if (/invite.*already used|invite.*expired|invite.*not found|invalid invite/i.test(rawMsg)) {
    return rawMsg
  }

  if (/not found/i.test(rawMsg)) {
    if (kind === 'shared_job') {
      return t('error.shared_job_not_found')
    }
    return rawMsg
  }

  if (isNetworkOrOfflineError(err)) {
    if (kind === 'lan') {
      return t('error.lan_unreachable', { urlPart: lanUrl ? ` (${lanUrl})` : '' })
    }
    if (kind === 'shared_job') {
      return t('error.shared_job_offline')
    }
    return t('error.sync_server_unreachable')
  }

  return rawMsg || t('error.unexpected')
}
