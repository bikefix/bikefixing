/**
 * Unified Production E2E Test Runner:
 * - Auto-detects a Java 21+ runtime for Firebase Firestore + Functions Emulators.
 * - Ensures functions/ TypeScript is compiled before starting the Functions Emulator.
 * - Runs all 15 Firestore + Functions Emulator E2E suites inside one emulator session
 *   (or only the Cloud Functions suite when passed --functions-only).
 * - Runs the 3 standalone Playwright E2E suites (Local LAN Wi-Fi Sync Server, Workshop Roles/PWA,
 *   and Dedicated Routes / 100% Offline PWA Navigation).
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
  'tests/e2e-customer-share-emulator.mjs',
  'tests/e2e-share-roundtrip-emulator.mjs',
  'tests/e2e-multi-device-sync-emulator.mjs',
  'tests/e2e-cross-browser-link-sync-emulator.mjs',
  'tests/e2e-sync-merge-conflicts-emulator.mjs',
  'tests/e2e-cloud-backup-fields-emulator.mjs',
  'tests/e2e-firefox-role-switch-emulator.mjs',
  'tests/e2e-csv-customer-menu-cross-browser-emulator.mjs',
  'tests/e2e-encrypted-chat-emulator.mjs',
  'tests/e2e-security-privacy-emulator.mjs',
  'tests/e2e-booking-accept-emulator.mjs',
  'tests/e2e-booking-reject-emulator.mjs',
  'tests/e2e-public-storefront-map-emulator.mjs',
  'tests/e2e-mcp-public-emulator.mjs'
]

const standaloneSuites = [
  'tests/e2e-lan-sync-browser.mjs',
  'tests/e2e-workshop-roles-pwa.mjs',
  'tests/e2e-routes-offline.mjs'
]

const java21Home = findJava21Home()
if (java21Home === null) {
  console.error(
    'ERROR: Firebase Firestore Emulator requires Java 21+, but no Java 21+ JDK was found.'
  )
  process.exit(1)
}

const env = {
  ...process.env,
  METADATA_SERVER_DETECTION: process.env.METADATA_SERVER_DETECTION || 'none'
}
if (java21Home) {
  env.JAVA_HOME = java21Home
  env.PATH = `${path.join(java21Home, 'bin')}:${env.PATH || ''}`
  console.log(`[e2e-runner] Using Java 21+ at ${java21Home}`)
}

const functionsOnly = process.argv.includes('--functions-only')
const activeEmulatorSuites = functionsOnly
  ? ['tests/e2e-cloud-functions-emulator.mjs']
  : emulatorSuites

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

if (functionsOnly) {
  console.log('\nCLOUD FUNCTIONS EMULATOR E2E SUITE PASSED!\n')
  process.exit(0)
}

for (const suite of standaloneSuites) {
  console.log(`\n[e2e-runner] Running standalone E2E suite: ${suite}\n`)
  const res = spawnSync('node', [suite], { stdio: 'inherit', env })
  if (res.status !== 0) {
    process.exit(res.status || 1)
  }
}

console.log(
  `\nALL ${activeEmulatorSuites.length + standaloneSuites.length} PRODUCTION E2E SUITES PASSED!\n`
)
