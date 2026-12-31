import localFirst from '../../localFirst.js'
import { formatUserError } from '../../core/errorMessages.js'

export function bindRecoveryEvents(wrapper, ctx) {
    const syncChan = () => (typeof ctx.getSyncChannel === 'function' ? ctx.getSyncChannel() : localFirst.SyncManager)

    wrapper.querySelector('#btn-generate-recovery-code')?.addEventListener('click', () => {
      syncChan().generateRecoveryCode()
        .then(({ code, syncedTargets }) => {
          ctx.oneTimeRecoveryCode = code
          const syncNote =
            Array.isArray(syncedTargets) && syncedTargets.length > 0
              ? ` Synced hash to ${syncedTargets.join(' & ')}.`
              : ''
          ctx.setFeedback(
            `Recovery Code generated and displayed below. Store it offline — it is required to revoke paired devices.${syncNote}`,
            'success'
          )
          ctx.loadDeviceStatus()
          ctx.render()
        })
        .catch((err) => {
          ctx.setFeedback(`Could not generate Recovery Code: ${formatUserError(err)}`, 'error')
          ctx.render()
        })
    })

    wrapper.querySelector('#btn-copy-recovery-code')?.addEventListener('click', () => {
      if (ctx.oneTimeRecoveryCode && navigator.clipboard) {
        navigator.clipboard.writeText(ctx.oneTimeRecoveryCode).catch(() => {})
      }
      const btn = wrapper.querySelector('#btn-copy-recovery-code')
      if (btn) btn.textContent = 'Copied!'
    })

    wrapper.querySelector('#btn-dismiss-recovery-code')?.addEventListener('click', () => {
      ctx.oneTimeRecoveryCode = ''
      ctx.render()
    })

    wrapper.querySelector('#btn-unlock-owner-key')?.addEventListener('click', () => {
      const codeInput = wrapper.querySelector('#input-unlock-owner-key-code')
      const recoveryCode = codeInput ? codeInput.value.trim() : ''
      if (!recoveryCode) {
        ctx.setFeedback('Enter your 24-digit recovery code to restore shop owner access.', 'error')
        ctx.render()
        return
      }
      localFirst.SyncManager.unlockOwnerSigningKeyWithRecoveryCode(recoveryCode)
        .then((res) => {
          if (res?.publicKey) ctx.publicKeyStr = res.publicKey
          ctx.setFeedback(
            'Shop owner access restored. This device can manage the public storefront.',
            'success'
          )
          ctx.loadDeviceStatus()
          ctx.render()
        })
        .catch((err) => {
          ctx.setFeedback(`Could not restore shop owner access: ${formatUserError(err)}`, 'error')
          ctx.render()
        })
    })

    wrapper.querySelectorAll('[data-action="revoke-sync-device"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const publicKey = btn.getAttribute('data-public-key') || ''
        if (!publicKey) return
        const label = btn.getAttribute('data-device-label') || 'Paired Device'
        ctx.pendingRevokeTarget = { publicKey, label }
        ctx.revokeInProgress = false
        ctx.render()
        wrapper.querySelector('#input-revoke-recovery-code')?.focus()
      })
    })

    wrapper.querySelector('#btn-cancel-revoke-device')?.addEventListener('click', () => {
      ctx.pendingRevokeTarget = null
      ctx.revokeInProgress = false
      ctx.render()
    })

    wrapper.querySelector('#btn-confirm-revoke-device')?.addEventListener('click', () => {
      if (!ctx.pendingRevokeTarget || ctx.revokeInProgress) return
      const inputEl = wrapper.querySelector('#input-revoke-recovery-code')
      const recoveryCode = inputEl ? inputEl.value.trim() : ''
      if (!recoveryCode) {
        ctx.setFeedback('Enter your offline 24-digit Recovery Code to confirm device revocation.', 'error')
        ctx.render()
        return
      }
      const targetKey = ctx.pendingRevokeTarget.publicKey
      ctx.revokeInProgress = true
      ctx.render()
      syncChan().revokeDevice(targetKey, recoveryCode)
        .then(() => {
          syncChan().markDeviceRevoked(targetKey)
          return syncChan().generateAndRotateMasterPassphrase().then(() => {
            ctx.pendingRevokeTarget = null
            ctx.revokeInProgress = false
            ctx.setFeedback(
              'Device removed and sync passphrase updated. Re-pair your trusted devices using the new link.',
              'success'
            )
            ctx.loadDeviceStatus()
            ctx.render()
          })
        })
        .catch((err) => {
          ctx.revokeInProgress = false
          ctx.setFeedback(`Could not revoke device: ${formatUserError(err)}`, 'error')
          ctx.render()
        })
    })

}
