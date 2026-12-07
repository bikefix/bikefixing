/**
 * Unified Production E2E Test Runner:
 * - Auto-detects a Java 21+ runtime for Firebase Firestore + Functions Emulators.
 * - Ensures functions/ TypeScript is compiled before starting the Functions Emulator.
 * - Headless & fast by default (used by `npm run test:production` and `node deploy.js`).
 * - Optional watch / headed flags so you can visibly follow any test in real browser windows:
 *     --watch           Open visible tiled browser window(s) with followable slow-motion (~600ms/step)
 *     --headed          Open visible browser window(s) at normal speed (add --slowmo=<ms> to slow down)
 *     --slowmo=<ms>     Custom delay in ms between every Playwright action (e.g. --slowmo=800)
 *     --pause=<ms>      Pause at the end of a suite before closing windows (default 3000ms in --watch)
 *     --only=<filter>   Run only suite(s) matching <filter> (or pass filter names directly, e.g. `chat`)
 *     --functions-only  Run only the Cloud Functions emulator suite
 *     --list            Print all available E2E suites and exit
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

function getJavaMajorVersion(javaBin) {
  if (!javaBin) return 0
  if (javaBin !== 'java' && !fs.existsSync(javaBin)) return 0
  const res = spawnSync(javaBin, ['-version'], { encoding: 'utf8' })
  const out = `${res.stdout || ''}\n${res.stderr || ''}`
  const match = out.match(/version\s+"(\d+)(?:\.(\d+))?/)
  if (!match) return 0
  const major = parseInt(match[1], 10)
  return major === 1 && match[2] ? parseInt(match[2], 10) : major
}

function findJava21Home() {
  const home = os.homedir()
  const candidates = [
    process.env.JAVA_HOME,
    path.join(home, 'Documents/android-studio/jbr'),
    '/usr/lib/jvm/java-21-openjdk-amd64',
    '/usr/lib/jvm/java-21-openjdk',
    '/usr/lib/jvm/temurin-21-jdk-amd64',
    path.join(home, '.minecraft/runtime/java-runtime-delta/linux/java-runtime-delta')
  ].filter(Boolean)

  for (const dir of candidates) {
    const bin = path.join(dir, 'bin', 'java')
    if (getJavaMajorVersion(bin) >= 21) {
      return dir
    }
  }
  if (getJavaMajorVersion('java') >= 21) {
    return ''
  }
  return null
}

const emulatorSuites = [
  'tests/e2e-cloud-functions-emulator.mjs',
  'tests/e2e-cross-browser-link-sync-emulator.mjs',
  'tests/e2e-cross-browser-three-engines-sync-emulator.mjs',
  'tests/e2e-parts-customers-multi-device-sync-emulator.mjs',
  'tests/e2e-customer-multi-device-sync-backup-emulator.mjs',
  'tests/e2e-sync-merge-conflicts-emulator.mjs',
  'tests/e2e-cloud-backup-fields-emulator.mjs',
  'tests/e2e-firefox-role-switch-emulator.mjs',
  'tests/e2e-csv-customer-menu-cross-browser-emulator.mjs',
  'tests/e2e-job-lifecycle-chat-emulator.mjs',
  'tests/e2e-job-lifecycle-lan-emulator.mjs',
  'tests/e2e-security-privacy-emulator.mjs',
  'tests/e2e-booking-accept-emulator.mjs',
  'tests/e2e-booking-reject-emulator.mjs',
  'tests/e2e-booking-inbox-emulator.mjs',
  'tests/e2e-default-shop-booking-emulator.mjs',
  'tests/e2e-customer-notifications-emulator.mjs',
  'tests/e2e-options-reminders-emulator.mjs',
  'tests/e2e-walkin-desk-checkin-emulator.mjs',
  'tests/e2e-walkin-three-devices-puncture-emulator.mjs',
  'tests/e2e-reception-booking-qr-emulator.mjs',
  'tests/e2e-public-storefront-map-emulator.mjs',
  'tests/e2e-six-shops-map-nearest-emulator.mjs',
  'tests/e2e-mcp-public-emulator.mjs'
]

const standaloneSuites = [
  'tests/e2e-lan-sync-browser.mjs',
  'tests/e2e-workshop-roles-pwa.mjs',
  'tests/e2e-routes-offline.mjs'
]

const rawArgs = process.argv.slice(2)
const filters = []
let functionsOnly = false
let listOnly = false
let watchMode = false
let headedMode = false
let slowMoOverride = ''
let pauseOverride = ''

for (let i = 0; i < rawArgs.length; i++) {
  const arg = rawArgs[i]
  if (arg === '--functions-only') {
    functionsOnly = true
  } else if (arg === '--list') {
    listOnly = true
  } else if (arg === '--watch') {
    watchMode = true
    headedMode = true
  } else if (arg === '--headed') {
    headedMode = true
  } else if (arg.startsWith('--slowmo=')) {
    slowMoOverride = arg.slice('--slowmo='.length)
    headedMode = true
  } else if (arg === '--slowmo' && rawArgs[i + 1]) {
    slowMoOverride = rawArgs[++i]
    headedMode = true
  } else if (arg.startsWith('--pause=')) {
    pauseOverride = arg.slice('--pause='.length)
  } else if (arg === '--pause' && rawArgs[i + 1]) {
    pauseOverride = rawArgs[++i]
  } else if (arg.startsWith('--only=')) {
    filters.push(
      ...arg
        .slice('--only='.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    )
  } else if (arg === '--only' && rawArgs[i + 1]) {
    filters.push(
      ...rawArgs[++i]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    )
  } else if (!arg.startsWith('-')) {
    filters.push(arg.trim())
  }
}

if (listOnly) {
  console.log('\nFirestore + Functions Emulator Suites:')
  emulatorSuites.forEach((s) => console.log(`  - ${s}`))
  console.log('\nStandalone Browser Suites:')
  standaloneSuites.forEach((s) => console.log(`  - ${s}`))
  console.log('\nExamples:')
  console.log('  npm run test:e2e:watch -- conflict                 # Watch merge-conflicts test')
  console.log('  npm run test:e2e:watch -- chat --slowmo=900        # Slower step-by-step chat watch')
  console.log('  npm run test:e2e:emulator -- --headed --only=lan   # Visible full-speed LAN test\n')
  process.exit(0)
}

const matchesFilter = (suitePath) => {
  if (filters.length === 0) return true
  const lower = suitePath.toLowerCase()
  return filters.some((f) => lower.includes(f.toLowerCase()))
}

const activeEmulatorSuites = functionsOnly
  ? ['tests/e2e-cloud-functions-emulator.mjs']
  : emulatorSuites.filter(matchesFilter)

const activeStandaloneSuites = functionsOnly ? [] : standaloneSuites.filter(matchesFilter)

if (activeEmulatorSuites.length === 0 && activeStandaloneSuites.length === 0) {
  console.error(`ERROR: No E2E suites matched filter(s): ${filters.join(', ')}`)
  console.error('Run `node tests/run-e2e-emulator.mjs --list` to see all available suites.')
  process.exit(1)
}

const env = {
  ...process.env,
  METADATA_SERVER_DETECTION: process.env.METADATA_SERVER_DETECTION || 'none'
}
if (headedMode) env.PW_HEADED = '1'
if (watchMode) env.PW_WATCH = '1'
if (slowMoOverride !== '') env.PW_SLOWMO = String(slowMoOverride)
if (pauseOverride !== '') env.PW_END_PAUSE = String(pauseOverride)

if (headedMode) {
  const effectiveSlowMo = slowMoOverride !== '' ? Number(slowMoOverride) : watchMode ? 600 : 0
  const effectivePause = pauseOverride !== '' ? Number(pauseOverride) : watchMode ? 3000 : 0
  console.log(
    `[e2e-runner] Watch/Headed mode enabled (headless=false, slowMo=${effectiveSlowMo}ms, endPause=${effectivePause}ms)`
  )
}

// Ensure dist/ exists for preview-based Playwright suites
if (!fs.existsSync(path.resolve('dist/index.html'))) {
  console.log('\n[e2e-runner] dist/index.html not found; building production bundle first...')
  const buildRes = spawnSync('npm', ['run', 'build'], { stdio: 'inherit', env })
  if (buildRes.status !== 0) {
    process.exit(buildRes.status || 1)
  }
}

if (activeEmulatorSuites.length > 0) {
  const java21Home = findJava21Home()
  if (java21Home === null) {
    console.error(
      'ERROR: Firebase Firestore Emulator requires Java 21+, but no Java 21+ JDK was found.'
    )
    process.exit(1)
  }

  if (java21Home) {
    env.JAVA_HOME = java21Home
    env.PATH = `${path.join(java21Home, 'bin')}:${env.PATH || ''}`
    console.log(`[e2e-runner] Using Java 21+ at ${java21Home}`)
  }

  console.log('\n[e2e-runner] Compiling Cloud Functions TypeScript (functions/)...')
  const fnBuild = spawnSync('npm', ['--prefix', 'functions', 'run', 'build'], {
    stdio: 'inherit',
    env
  })
  if (fnBuild.status !== 0) {
    process.exit(fnBuild.status || 1)
  }

  const clearDbSnippet =
    "fetch('http://127.0.0.1:8080/emulator/v1/projects/bikefix-248611/databases/(default)/documents',{method:'DELETE'}).catch(()=>{})"
  const emulatorCmd = activeEmulatorSuites
    .map((s) => `node -e "${clearDbSnippet}" && node ${s}`)
    .join(' && ')
  console.log(
    `\n[e2e-runner] Running ${activeEmulatorSuites.length} Firestore + Functions Emulator E2E suite(s)...\n`
  )
  const emuRes = spawnSync(
    'firebase',
    ['emulators:exec', '--only', 'firestore,functions', emulatorCmd],
    { stdio: 'inherit', env }
  )
  if (emuRes.status !== 0) {
    process.exit(emuRes.status || 1)
  }
}

if (functionsOnly) {
  console.log('\nCLOUD FUNCTIONS EMULATOR E2E SUITE PASSED!\n')
  process.exit(0)
}

for (const suite of activeStandaloneSuites) {
  console.log(`\n[e2e-runner] Running standalone E2E suite: ${suite}\n`)
  const res = spawnSync('node', [suite], { stdio: 'inherit', env })
  if (res.status !== 0) {
    process.exit(res.status || 1)
  }
}

const totalSuites = activeEmulatorSuites.length + activeStandaloneSuites.length
console.log(
  `\nALL ${totalSuites} E2E SUITE${totalSuites === 1 ? '' : 'S'} PASSED!\n`
)
