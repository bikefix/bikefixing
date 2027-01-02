import localFirst from '../localFirst.js'
import { preloadAllJobsSections } from '../views/jobs/jobsSectionLoaders.js'
import { preloadRiderNavRuntime } from '../app/riderNavLoader.js'

await Promise.all([
  localFirst.ensureSyncReady(),
  localFirst.ensureCustomerCsvReady(),
  preloadRiderNavRuntime(),
  preloadAllJobsSections()
])
