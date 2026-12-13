import { getStatus } from '../localFirst.js'

const STATUS_ICON_ORDER = ['Booked', 'ToDo', 'AwaitingCustomer', 'AwaitingParts', 'Ready']

const isPendingApprovalJob = (job) =>
  Boolean(job && job.booking && !job.booking.selfBooked && job.booking.status === 'pending')

export function getStaffStatusNavigationData(core) {
  const role = core?.state?.role
  if (!core?.isWorkshopStaffRole?.(role)) {
    return { visible: false, items: [] }
  }

  const visibleJobs = core.getVisibleJobsForRole(role)
  const collectedJobs = (core.state.jobs || []).filter(
    (job) => getStatus(job) === 'Collected'
  )
  const pendingApprovalJobs = visibleJobs.filter(isPendingApprovalJob)
  const jobsByStatus = new Map()
  visibleJobs.forEach((job) => {
    if (isPendingApprovalJob(job)) return
    const status = getStatus(job)
    jobsByStatus.set(status, (jobsByStatus.get(status) || 0) + 1)
  })

  const items = []
  const instantBookingOn = Boolean(core?.getInstantBookingPolicy?.()?.enabled)
  if (
    (role === 'shop' || role === 'receptionist') &&
    (!instantBookingOn || pendingApprovalJobs.length > 0)
  ) {
    items.push({ status: 'PendingApproval', label: 'Pending Approval', count: pendingApprovalJobs.length })
  }
  STATUS_ICON_ORDER.forEach((status) => {
    items.push({ status, label: status, count: jobsByStatus.get(status) || 0 })
  })
  items.push({ status: 'Collected', label: 'Collected', count: collectedJobs.length })

  return {
    visible: true,
    items
  }
}
