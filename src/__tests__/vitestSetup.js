import localFirst from '../localFirst.js'
import { preloadAllJobsSections } from '../views/jobs/jobsSectionLoaders.js'

await Promise.all([localFirst.ensureSyncReady(), preloadAllJobsSections()])
