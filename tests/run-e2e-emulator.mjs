/**
 * Unified Production E2E Test Runner:
 * - Auto-detects a Java 21+ runtime for Firebase Firestore + Functions Emulators.
 * - Ensures functions/ TypeScript is compiled before starting the Functions Emulator.
 * - Headless & fast by default (used by `npm run test:production` and `node scripts/deploy.js`).
 * - Optional watch / headed flags so you can visibly follow any test in real browser windows:
 *     --watch               Open visible tiled browser window(s) with followable slow-motion (~600ms/step)
 *     --headed              Open visible browser window(s) at normal speed (add --slowmo=<ms> to slow down)
 *     --slowmo=<ms>         Custom delay in ms between every Playwright action (e.g. --slowmo=800)
 *     --pause=<ms>          Pause at the end of a suite before closing windows (default 3000ms in --watch)
 *     --only=<filter>       Run only suite(s) matching <filter> (or pass filter names directly, e.g. `chat`)
 *     --functions-only      Run only the Cloud Functions emulator suite
 *     --skip-build          Skip rebuilding dist/ and functions/ if already compiled
 *     --suite-timeout=<ms>  Per-suite timeout in ms (default 180000 headless; 0/disabled in --watch/--headed)
 *     --keep-going          Continue running remaining suites after a failure and print a full summary
 *     --list                Print all available E2E suites and exit
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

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
    const bin = path.join(dir, 'bin', process.platform === 'win32' ? 'java.exe' : 'java')
    if (getJavaMajorVersion(bin) >= 21) {
      return dir
    }
  }
  if (getJavaMajorVersion('java') >= 21) {
    return ''
  }
  return null
}

export const emulatorSuites = [
  'tests/e2e-cloud-functions-emulator.mjs',
  'tests/e2e-cross-browser-link-sync-emulator.mjs',
  'tests/e2e-cross-browser-three-engines-sync-emulator.mjs',
  'tests/e2e-parts-customers-multi-device-sync-emulator.mjs',
  'tests/e2e-customer-multi-device-sync-backup-emulator.mjs',
  'tests/e2e-staff-personal-bike-rider-sync-emulator.mjs',
  'tests/e2e-rider-workshop-role-journey-emulator.mjs',
  'tests/e2e-device-key-recovery-emulator.mjs',
  'tests/e2e-sync-merge-conflicts-emulator.mjs',
  'tests/e2e-sync-convergence-race-emulator.mjs',
  'tests/e2e-offline-outbox-flap-emulator.mjs',
  'tests/e2e-cloud-backup-fields-emulator.mjs',
  'tests/e2e-firefox-role-switch-emulator.mjs',
  'tests/e2e-csv-customer-menu-cross-browser-emulator.mjs',
  'tests/e2e-job-lifecycle-chat-emulator.mjs',
  'tests/e2e-job-lifecycle-lan-emulator.mjs',
  'tests/e2e-security-privacy-emulator.mjs',
  'tests/e2e-booking-accept-emulator.mjs',
  'tests/e2e-private-parts-sync-emulator.mjs',
  'tests/e2e-booking-reject-emulator.mjs',
  'tests/e2e-booking-inbox-emulator.mjs',
  'tests/e2e-instant-booking-emulator.mjs',
  'tests/e2e-default-shop-booking-emulator.mjs',
  'tests/e2e-customer-notifications-emulator.mjs',
  'tests/e2e-options-reminders-emulator.mjs',
  'tests/e2e-walkin-desk-checkin-emulator.mjs',
  'tests/e2e-walkin-three-devices-puncture-emulator.mjs',
  'tests/e2e-reception-booking-qr-emulator.mjs',
  'tests/e2e-public-storefront-map-emulator.mjs',
  'tests/e2e-map-shop-chat-emulator.mjs',
  'tests/e2e-six-shops-map-nearest-emulator.mjs',
  'tests/e2e-workshop-search-emulator.mjs',
  'tests/e2e-new-job-shop-selector-emulator.mjs',
  'tests/e2e-mcp-public-emulator.mjs'
]

export const standaloneSuites = [
  'tests/e2e-sync-fuzz.mjs',
  'tests/e2e-lan-sync-browser.mjs',
  'tests/e2e-workshop-roles-pwa.mjs',
  'tests/e2e-routes-offline.mjs',
  'tests/e2e-chat-drafts.mjs',
  'tests/e2e-job-capacity.mjs'
]

const CLEAR_DB_URL =
  'http://127.0.0.1:8080/emulator/v1/projects/bikefix-248611/databases/(default)/documents'

async function clearEmulatorFirestore() {
  try {
    await fetch(CLEAR_DB_URL, { method: 'DELETE' })
  } catch {
    // Ignore if emulator DB is already empty or restarting
  }
}

function isPortListening(port, host = '127.0.0.1', timeoutMs = 400) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ port, host })
    let settled = false
    const done = (result) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(result)
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
  })
}

function runSingleSuiteProcess(suitePath, env, timeoutMs) {
  return new Promise((resolve) => {
    const start = Date.now()
    const useDetached = process.platform !== 'win32'
    const child = spawn('node', [suitePath], {
      stdio: 'inherit',
      env,
      detached: useDetached
    })

    let timedOut = false
    let timer = null

    const killChildTree = (signal) => {
      try {
        if (useDetached && child.pid) {
          process.kill(-child.pid, signal)
        } else {
          child.kill(signal)
        }
      } catch {
        try {
          child.kill(signal)
        } catch {
          // ignore
        }
      }
    }

    const onSigInt = () => killChildTree('SIGINT')
    const onSigTerm = () => killChildTree('SIGTERM')
    process.on('SIGINT', onSigInt)
    process.on('SIGTERM', onSigTerm)

    const cleanup = () => {
      if (timer) clearTimeout(timer)
      process.off('SIGINT', onSigInt)
      process.off('SIGTERM', onSigTerm)
    }

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true
        killChildTree('SIGKILL')
      }, timeoutMs)
    }

    child.on('error', (err) => {
      cleanup()
      resolve({
        suite: suitePath,
        passed: false,
        timedOut,
        status: null,
        signal: null,
        error: err.message,
        durationMs: Date.now() - start
      })
    })

    child.on('close', (code, signal) => {
      cleanup()
      resolve({
        suite: suitePath,
        passed: !timedOut && code === 0,
        timedOut,
        status: code,
        signal,
        error: null,
        durationMs: Date.now() - start
      })
    })
  })
}

async function runSuitesSequentially(
  suites,
  { env, timeoutMs = 0, continueOnError = false, clearDbBeforeEach = false, label = 'E2E' }
) {
  const results = []
  for (let i = 0; i < suites.length; i++) {
    const suite = suites[i]
    console.log(`\n----------------------------------------`)
    console.log(`[e2e-runner] [${i + 1}/${suites.length}] Running ${label} suite: ${suite}`)
    console.log(`----------------------------------------\n`)

    if (clearDbBeforeEach) {
      await clearEmulatorFirestore()
    }

    const res = await runSingleSuiteProcess(suite, env, timeoutMs)
    results.push(res)

    const durationSec = (res.durationMs / 1000).toFixed(1)
    if (res.passed) {
      console.log(`\n[e2e-runner] PASS [${i + 1}/${suites.length}] (${durationSec}s): ${suite}`)
    } else if (res.timedOut) {
      console.error(
        `\n[e2e-runner] TIMEOUT [${i + 1}/${suites.length}] after ${Math.round(timeoutMs / 1000)}s: ${suite}`
      )
      if (!continueOnError) break
    } else {
      const reason = res.error
        ? res.error
        : res.signal
          ? `signal ${res.signal}`
          : `exit code ${res.status}`
      console.error(
        `\n[e2e-runner] FAIL [${i + 1}/${suites.length}] (${reason}, ${durationSec}s): ${suite}`
      )
      if (!continueOnError) break
    }
  }

  const failed = results.filter((r) => !r.passed)
  if (suites.length > 1 || failed.length > 0) {
    const passed = results.filter((r) => r.passed)
    console.log(`\n[e2e-runner] ${label} Summary: ${passed.length} passed, ${failed.length} failed (ran ${results.length}/${suites.length})`)
    if (failed.length > 0) {
      for (const f of failed) {
        const reason = f.timedOut
          ? 'TIMED OUT'
          : f.error
            ? f.error
            : `exit code ${f.status}`
        console.error(`  - FAILED: ${f.suite} (${reason}, ${(f.durationMs / 1000).toFixed(1)}s)`)
      }
    }
  }

  return { results, allPassed: failed.length === 0 }
}

async function runExecEmulatorSuitesMode() {
  const suites = JSON.parse(process.env.E2E_INTERNAL_SUITES_JSON || '[]')
  const timeoutMs = Number(process.env.E2E_INTERNAL_SUITE_TIMEOUT_MS || '0') || 0
  const continueOnError = process.env.E2E_INTERNAL_CONTINUE_ON_ERROR === '1'
  const { allPassed } = await runSuitesSequentially(suites, {
    env: process.env,
    timeoutMs,
    continueOnError,
    clearDbBeforeEach: true,
    label: 'emulator E2E'
  })
  process.exit(allPassed ? 0 : 1)
}

async function main() {
  const rawArgs = process.argv.slice(2)
  if (rawArgs.includes('--exec-emulator-suites')) {
    await runExecEmulatorSuitesMode()
    return
  }

  if (rawArgs.includes('--start-emulators')) {
    const java21Home = findJava21Home()
    if (java21Home === null) {
      console.error(
        'ERROR: Firebase Firestore Emulator requires Java 21+, but no Java 21+ JDK was found.'
      )
      process.exit(1)
    }
    const emuEnv = {
      ...process.env,
      METADATA_SERVER_DETECTION: process.env.METADATA_SERVER_DETECTION || 'none'
    }
    if (java21Home) {
      emuEnv.JAVA_HOME = java21Home
      emuEnv.PATH = `${path.join(java21Home, 'bin')}${path.delimiter}${emuEnv.PATH || ''}`
      console.log(`[e2e-runner] Using Java 21+ at ${java21Home}`)
    }
    const isWin = process.platform === 'win32'
    const firebaseCmd = isWin ? 'firebase.cmd' : 'firebase'
    const res = spawnSync(firebaseCmd, ['emulators:start', '--only', 'firestore,functions'], {
      stdio: 'inherit',
      env: emuEnv,
      shell: isWin
    })
    process.exit(res.status || 0)
  }

  const filters = []
  let functionsOnly = false
  let listOnly = false
  let watchMode = false
  let headedMode = false
  let skipBuild = false
  let continueOnError = false
  let slowMoOverride = ''
  let pauseOverride = ''
  let suiteTimeoutOverride = ''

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
    } else if (arg === '--skip-build') {
      skipBuild = true
    } else if (arg === '--continue-on-error' || arg === '--keep-going') {
      continueOnError = true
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
    } else if (arg.startsWith('--suite-timeout=')) {
      suiteTimeoutOverride = arg.slice('--suite-timeout='.length)
    } else if (arg === '--suite-timeout' && rawArgs[i + 1]) {
      suiteTimeoutOverride = rawArgs[++i]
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
    return filters.some((f) => {
      const fl = f.toLowerCase()
      if (fl.endsWith('.mjs')) {
        return lower === fl || lower.endsWith(`/${fl}`)
      }
      return lower.includes(fl)
    })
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

  const effectiveSuiteTimeoutMs =
    suiteTimeoutOverride !== ''
      ? Math.max(0, Number(suiteTimeoutOverride) || 0)
      : headedMode
        ? 0
        : 180000

  if (headedMode) {
    const effectiveSlowMo = slowMoOverride !== '' ? Number(slowMoOverride) : watchMode ? 600 : 0
    const effectivePause = pauseOverride !== '' ? Number(pauseOverride) : watchMode ? 3000 : 0
    console.log(
      `[e2e-runner] Watch/Headed mode enabled (headless=false, slowMo=${effectiveSlowMo}ms, endPause=${effectivePause}ms)`
    )
  }

  // Ensure dist/ exists for preview-based Playwright suites
  const isWin = process.platform === 'win32'
  const npmCmd = isWin ? 'npm.cmd' : 'npm'
  if (!fs.existsSync(path.resolve('dist/index.html'))) {
    console.log('\n[e2e-runner] dist/index.html not found; building production bundle first...')
    const buildRes = spawnSync(npmCmd, ['run', 'build'], { stdio: 'inherit', env, shell: isWin })
    if (buildRes.status !== 0) {
      process.exit(buildRes.status || 1)
    }
  }

  let anyFailed = false

  if (activeEmulatorSuites.length > 0) {
    const [firestoreRunning, functionsRunning] = await Promise.all([
      isPortListening(8080),
      isPortListening(5001)
    ])

    if (firestoreRunning && functionsRunning) {
      console.log(
        `\n[e2e-runner] Reusing running Firestore (8080) + Functions (5001) emulators for ${activeEmulatorSuites.length} suite(s) (clearing Firestore before each)...\n`
      )
      const { allPassed } = await runSuitesSequentially(activeEmulatorSuites, {
        env,
        timeoutMs: effectiveSuiteTimeoutMs,
        continueOnError,
        clearDbBeforeEach: true,
        label: 'emulator E2E'
      })
      if (!allPassed) {
        anyFailed = true
        if (!continueOnError) {
          process.exit(1)
        }
      }
    } else if (firestoreRunning || functionsRunning) {
      const busy = firestoreRunning ? 'Firestore (8080)' : 'Functions (5001)'
      const missing = firestoreRunning ? 'Functions (5001)' : 'Firestore (8080)'
      console.error(
        `ERROR: ${busy} is already running, but ${missing} is not. Stop the existing emulator or start both with: firebase emulators:start --only firestore,functions`
      )
      process.exit(1)
    } else {
      const java21Home = findJava21Home()
      if (java21Home === null) {
        console.error(
          'ERROR: Firebase Firestore Emulator requires Java 21+, but no Java 21+ JDK was found.'
        )
        process.exit(1)
      }

      if (java21Home) {
        env.JAVA_HOME = java21Home
        env.PATH = `${path.join(java21Home, 'bin')}${path.delimiter}${env.PATH || ''}`
        console.log(`[e2e-runner] Using Java 21+ at ${java21Home}`)
      }

      const functionsBuilt = fs.existsSync(path.resolve('functions/lib/index.js'))
      if (!skipBuild || !functionsBuilt) {
        console.log('\n[e2e-runner] Compiling Cloud Functions TypeScript (functions/)...')
        const fnBuild = spawnSync(npmCmd, ['--prefix', 'functions', 'run', 'build'], {
          stdio: 'inherit',
          env,
          shell: isWin
        })
        if (fnBuild.status !== 0) {
          process.exit(fnBuild.status || 1)
        }
      }

      const emulatorCmd = 'node tests/run-e2e-emulator.mjs --exec-emulator-suites'
      const emuEnv = {
        ...env,
        E2E_INTERNAL_SUITES_JSON: JSON.stringify(activeEmulatorSuites),
        E2E_INTERNAL_SUITE_TIMEOUT_MS: String(effectiveSuiteTimeoutMs),
        E2E_INTERNAL_CONTINUE_ON_ERROR: continueOnError ? '1' : '0'
      }
      console.log(
        `\n[e2e-runner] Starting Firestore + Functions Emulator once for ${activeEmulatorSuites.length} E2E suite(s)...\n`
      )
      const firebaseCmd = isWin ? 'firebase.cmd' : 'firebase'
      const emuRes = spawnSync(
        firebaseCmd,
        ['emulators:exec', '--only', 'firestore,functions', isWin ? `"${emulatorCmd}"` : emulatorCmd],
        { stdio: 'inherit', env: emuEnv, shell: isWin }
      )
      if (emuRes.status !== 0) {
        anyFailed = true
        if (!continueOnError) {
          process.exit(emuRes.status || 1)
        }
      }
    }
  }

  if (functionsOnly) {
    if (anyFailed) process.exit(1)
    console.log('\nCLOUD FUNCTIONS EMULATOR E2E SUITE PASSED!\n')
    process.exit(0)
  }

  if (activeStandaloneSuites.length > 0) {
    const { allPassed } = await runSuitesSequentially(activeStandaloneSuites, {
      env,
      timeoutMs: effectiveSuiteTimeoutMs,
      continueOnError,
      clearDbBeforeEach: false,
      label: 'standalone E2E'
    })
    if (!allPassed) {
      anyFailed = true
      if (!continueOnError) {
        process.exit(1)
      }
    }
  }

  if (anyFailed) {
    process.exit(1)
  }

  const totalSuites = activeEmulatorSuites.length + activeStandaloneSuites.length
  console.log(
    `\nALL ${totalSuites} E2E SUITE${totalSuites === 1 ? '' : 'S'} PASSED!\n`
  )
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))

if (isDirectRun) {
  main().catch((err) => {
    console.error('[e2e-runner] Unexpected error:', err)
    process.exit(1)
  })
}
