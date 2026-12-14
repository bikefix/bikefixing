import localFirst from '../../localFirst.js'
import { escapeHtml } from '../viewUtils.js'

const GENERIC_SHARE_NAMES = new Set(['participant', 'customer', 'shop', 'workshop', 'you'])

export function buildSharedJobParticipants(job, { linkedBike = null } = {}) {
  if (!job) return []
  const role = localFirst.state?.role || ''
  const shopName = String(
    job.booking?.shopName ||
      job.shopName ||
      (role && role !== 'customer' ? localFirst.state?.profile?.shopName : '') ||
      ''
  ).trim()
  const customerName = String(
    job.customer?.name || linkedBike?.customer?.name || ''
  ).trim()
  const myKey = String(localFirst.CLIENT_ID || '').trim()
  const myName = String(localFirst.state?.profile?.displayName || '').trim()

  const participants = []
  const seenNames = new Set()
  const addParticipant = (kind, name) => {
    const clean = String(name || '').trim()
    if (!clean) return
    const dedupeKey = clean.toLowerCase()
    if (seenNames.has(dedupeKey)) return
    seenNames.add(dedupeKey)
    participants.push({ kind, name: clean })
  }

  if (shopName) addParticipant('shop', shopName)
  if (customerName) addParticipant('customer', customerName)

  // Chat messages carry the sender's friendly name, so use those to label
  // additional co-editors who joined through an editor link.
  const knownNames = new Set(
    [shopName, customerName, myName].filter(Boolean).map((name) => name.toLowerCase())
  )
  const chatNames = new Map()
  Object.values(job.chat || {}).forEach((entry) => {
    if (!entry) return
    const name = String(entry.senderName || entry.endedByName || '').trim()
    const key = String(entry.senderPublicKey || entry.writerPublicKey || '').trim()
    const lowerName = name.toLowerCase()
    if (!name || GENERIC_SHARE_NAMES.has(lowerName) || lowerName.startsWith('participant (')) {
      return
    }
    if (key && myKey && key === myKey) return
    if (String(entry.senderRole || '').trim().toLowerCase() === 'customer') {
      if (!customerName) addParticipant('customer', name)
      return
    }
    if (knownNames.has(lowerName)) return
    chatNames.set(lowerName, name)
  })
  chatNames.forEach((name) => addParticipant('editor', name))

  return participants.map((participant) => ({
    ...participant,
    isViewer:
      (participant.kind === 'shop' && Boolean(role) && role !== 'customer') ||
      (participant.kind === 'customer' && role === 'customer')
  }))
}

export function renderSharedJobParticipantsHtml(participants) {
  if (!participants || participants.length === 0) return ''
  const roleLabels = { shop: 'Bike Shop', customer: 'Customer', editor: 'Co-editor' }
  return `
    <div class="shared-with-block" data-testid="shared-job-participants">
      <p class="shared-with-label">Shared with</p>
      <div class="shared-with-chips">
        ${participants
          .map(
            (participant) => `
          <span class="shared-with-chip" data-share-role="${participant.kind}">
            <span class="shared-with-role">${roleLabels[participant.kind] || 'Person'}</span>
            <strong>${escapeHtml(participant.name)}</strong>
            ${participant.isViewer ? '<span class="shared-with-you">You</span>' : ''}
          </span>
        `
          )
          .join('')}
      </div>
    </div>
  `
}
