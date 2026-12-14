import localFirst from '../../localFirst.js'
import { formatUserError } from '../../core/errorMessages.js'
import { roleLabelFor } from '../viewUtils.js'

export function bindPairedIdentityEvents(wrapper, ctx) {
    wrapper.querySelector('#btn-paired-toggle-identity')?.addEventListener('click', () => {
      if (!ctx.pairedSummary) return
      ctx.pairedSummary.editingIdentity = !ctx.pairedSummary.editingIdentity
      if (ctx.pairedSummary.editingIdentity) {
        ctx.pairedSummary.selectedRole = localFirst.state?.role || ctx.pairedSummary.selectedRole || 'shop'
        ctx.pairedSummary.draftName =
          String(localFirst.state?.profile?.displayName || '').trim() ||
          localFirst.getNameForRole(ctx.pairedSummary.selectedRole) ||
          ''
      }
      ctx.render()
    })

    wrapper.querySelectorAll('[data-paired-role]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!ctx.pairedSummary) return
        const nextRole = btn.getAttribute('data-paired-role') || ''
        if (!nextRole) return
        ctx.pairedSummary.selectedRole = nextRole
        ctx.pairedSummary.draftName = localFirst.getNameForRole(nextRole) || ''
        ctx.render()
      })
    })

    wrapper.querySelector('#paired-display-name')?.addEventListener('input', (e) => {
      if (!ctx.pairedSummary) return
      ctx.pairedSummary.draftName = e.target.value
    })

    wrapper.querySelector('#btn-paired-cancel-identity')?.addEventListener('click', () => {
      if (!ctx.pairedSummary) return
      ctx.pairedSummary.editingIdentity = false
      ctx.render()
    })

    wrapper.querySelector('#btn-paired-apply-identity')?.addEventListener('click', () => {
      if (!ctx.pairedSummary) return
      const targetRole = ctx.pairedSummary.selectedRole || localFirst.state?.role || 'shop'
      const typedName = wrapper.querySelector('#paired-display-name')?.value.trim() || ''
      const chosenName =
        typedName || localFirst.getNameForRole(targetRole) || roleLabelFor(targetRole)
      localFirst.setRole(targetRole, { displayName: chosenName })
      ctx.updateAppUser()
      ctx.pairedSummary.editingIdentity = false
      ctx.pairedSummary.selectedRole = targetRole
      ctx.pairedSummary.draftName = chosenName
      ctx.setFeedback(
        `This device is now set as ${roleLabelFor(targetRole)} (${chosenName}) — shop details and synced data unchanged.`,
        'success'
      )
      ctx.render()
    })

    wrapper.querySelector('#btn-sync-publish-public')?.addEventListener('click', () => {
      localFirst.publishPublicShopShare().then((res) => {
        if (!res.syncedToCloud) {
          ctx.setFeedback(
            res.syncError
              ? `Could not publish public shop listing: ${res.syncError}`
              : 'Could not reach cloud Firestore right now. Connect to the internet to sync your Customer Menu & opening hours to the map.',
            'error'
          )
        } else if (res.readiness?.listedOnMap) {
          ctx.setFeedback(
            `Synced "${res.shopName}" (${res.publicParts.length} Customer Menu item(s), opening hours: ${res.openingHours}) to the cloud. Eligible for public map listing!`,
            'success'
          )
        } else {
          const missing = (res.readiness?.missingItems || []).join(', ')
          ctx.setFeedback(
            `Synced to cloud, but not yet listed on the public map. Still needed: ${missing}.`,
            'info'
          )
        }
        ctx.render()
      })
    })

    wrapper.querySelector('#btn-sync-remove-public')?.addEventListener('click', () => {
      if (
        typeof window !== 'undefined' &&
        typeof window.confirm === 'function' &&
        !window.__VITEST__ &&
        !window.confirm(
          'Remove your bike shop’s public listing, pages, and Customer Menu from the cloud? Your local workshop data will stay on this device.'
        )
      ) {
        return
      }
      localFirst
        .removePublicShopShare({ simpleIdb: ctx.app?.SimpleIDB || null })
        .then((res) => {
          ctx.cachedIdbPublicShops = ctx.cachedIdbPublicShops.filter((b) => b && b.shopId !== res.shopId)
          ctx.setFeedback(
            res.deleted
              ? `Removed public data for "${res.shopId}". Your local workshop data is unchanged.`
              : `No public cloud listing was found for "${res.shopId}".`,
            res.deleted ? 'success' : 'info'
          )
          ctx.render()
        })
        .catch((err) => {
          ctx.setFeedback(`Could not remove public data: ${formatUserError(err)}`, 'error')
          ctx.render()
        })
    })

}
