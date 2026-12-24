/**
 * Bikefix Deployment & Release Script (adapted from Habitual)
 *
 * Workflow:
 *  1. Runs ESLint across `src` and `tests` (`--max-warnings=0`) and builds Vite (`dist/`) + Cloud Functions (`functions/`)
 *  2. Runs Vitest unit test suite (`npx vitest run`)
 *  3. Runs Playwright + Firestore Emulator E2E suites one at a time (retrying any failed suite once on its own)
 *  4. Stages changes (`git add .`), commits, and pushes to GitHub (skipped with `--no-push`)
 *  5. Deploys to Firebase Hosting, Cloud Functions & Rules (`npx firebase deploy`, skipped with `--no-deploy`)
 *  6. Bumps application version using `scripts/bump-version.js` (skipped with `--no-bump`) so the next commit carries the changes
 *
 * Usage:
 *  node scripts/deploy.js [bumpType] [--no-bump] [--no-push] [--no-deploy] [--no-playwright] [--hosting-only] [--keep-going] [--e2e-only=<filter>]
 *  npm run deploy [-- [bumpType] [flags...]]
 *  Reads FIREBASE_TOKEN from .env for local deploys or the environment in CI.
 *
 * Examples:
 *  node scripts/deploy.js                         -> Interactive version prompt + full test/e2e/git/firebase pipeline
 *  node scripts/deploy.js bugfix                  -> Bump patch version, build, test, e2e, git push, firebase deploy
 *  node scripts/deploy.js minor --no-push         -> Bump minor version, build, test, e2e, deploy without git push
 *  node scripts/deploy.js --no-bump --no-push --no-deploy -> Dry-run build + unit tests + E2E emulator tests one by one
 *  node scripts/deploy.js --no-bump --no-push --no-deploy --keep-going -> Run all E2E suites and list every failure
 */

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'
import { emulatorSuites, standaloneSuites } from '../tests/run-e2e-emulator.mjs'

const __filename = fileURLToPath(import.meta.url)
const rootDir = path.dirname(path.dirname(__filename))
const packageJsonPath = path.join(rootDir, 'package.json')
const envFilePath = path.join(rootDir, '.env')

if (fs.existsSync(envFilePath)) {
  const { error } = dotenv.config({ path: envFilePath })
  if (error) throw error
}

function getVersion() {
  const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'))
  return pkg.version
}

function runStep(command, description, options = {}) {
  console.log(`\n========================================`)
  console.log(`🚀 ${description}`)
  console.log(`========================================\n`)

  const timeoutMs = options.timeout ?? 180000 // 3 minutes default

  const result = spawnSync(command, {
    shell: true,
    stdio: 'inherit',
    cwd: rootDir,
    timeout: timeoutMs,
    ...options
  })

  if (result.error) {
    if (result.error.code === 'ETIMEDOUT') {
      console.error(`\n❌ Step timed out after ${timeoutMs}ms: ${description}`)
    } else {
      console.error(`\n❌ Step error: ${result.error.message}`)
    }
    return false
  }

  if (result.status !== 0) {
    console.error(`\n❌ Step failed: ${description}`)
    return false
  }
  return true
}

function parseArgs(argv) {
  const flags = new Set()
  const positional = []
  const e2eFilters = []

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--e2e-only' && argv[i + 1]) {
      e2eFilters.push(
        ...argv[++i]
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      )
    } else if (arg.startsWith('--e2e-only=')) {
      e2eFilters.push(
        ...arg
          .slice('--e2e-only='.length)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      )
    } else if (arg.startsWith('-')) {
      flags.add(arg)
    } else {
      positional.push(arg)
    }
  }

  return { flags, positional, e2eFilters }
}

function matchesE2eFilter(suitePath, filters) {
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

async function deploy() {
  const { flags, positional, e2eFilters } = parseArgs(process.argv.slice(2))

  if (flags.has('--help') || flags.has('-h')) {
    console.log(
      'Usage: node scripts/deploy.js [bumpType] [--no-bump] [--no-push] [--no-deploy] [--no-playwright] [--hosting-only] [--keep-going] [--e2e-only=<filter>]'
    )
    process.exit(0)
  }

  const bumpType = positional[0] || ''
  const skipBump = flags.has('--no-bump')
  const skipPush = flags.has('--no-push')
  const skipDeploy = flags.has('--no-deploy')
  const hostingOnly = flags.has('--hosting-only')
  const keepGoing = flags.has('--keep-going') || flags.has('--continue-on-e2e-fail')
  const skipPlaywright =
    flags.has('--no-playwright') ||
    flags.has('--skip-playwright') ||
    flags.has('--offline')

  const releaseVersion = getVersion()
  console.log(`\n[✓] Deploying version: v${releaseVersion}`)

  // 1. Lint & Build Production Assets (ESLint + Vite -> dist/ & Cloud Functions TypeScript)
  if (
    !runStep(
      'npx eslint src tests --ext .js,.cjs,.mjs --max-warnings=0 && npm run build && (cd functions && npm run build)',
      'Step 1/6: Linting & Building Production Assets (ESLint, Vite & Cloud Functions)'
    )
  ) {
    console.error('\n❌ Production build failed! Halting deployment.')
    process.exit(1)
  }

  // 2. Run Unit Test Suite (Vitest)
  if (!runStep('npx vitest run', 'Step 2/6: Running Vitest Unit Test Suite')) {
    console.error(`\n❌ Unit test suite failed! Halting git push and deployment.`)
    console.error(`Please fix test failures. You can restore modified files via "git restore ." if needed.`)
    process.exit(1)
  }

  // 3. Run Playwright + Firestore & Cloud Functions Emulator E2E Test Suites ONE AT A TIME
  const e2eResults = []
  let e2eTotalSec = '0.0'

  if (!skipPlaywright) {
    const allE2eSuites = [
      ...emulatorSuites.map((suite) => ({ suite, kind: 'emulator' })),
      ...standaloneSuites.map((suite) => ({ suite, kind: 'standalone' }))
    ]
    const targetSuites = allE2eSuites.filter((item) => matchesE2eFilter(item.suite, e2eFilters))

    if (targetSuites.length === 0) {
      console.error(`\n❌ No E2E suites matched --e2e-only filter(s): ${e2eFilters.join(', ')}`)
      console.error('Run `node tests/run-e2e-emulator.mjs --list` to see all available suites.')
      process.exit(1)
    }

    console.log(
      `\n[Step 3/6] Running ${targetSuites.length} Playwright E2E suite(s) one at a time${keepGoing ? ' (--keep-going enabled)' : ''}...`
    )

    const e2eStartMs = Date.now()
    for (let i = 0; i < targetSuites.length; i++) {
      const { suite, kind } = targetSuites[i]
      const indexLabel = `[${i + 1}/${targetSuites.length}]`
      const suiteStartMs = Date.now()

      let passed = runStep(
        `node tests/run-e2e-emulator.mjs --only=${suite} --skip-build`,
        `Step 3/6 ${indexLabel}: Playwright E2E (${kind}) — ${suite}`,
        { timeout: 240000 }
      )
      let retried = false
      if (!passed) {
        retried = true
        console.warn(`\n⚠️ ${indexLabel} FAILED on first attempt — retrying in watch mode: ${suite}`)
        passed = runStep(
          `node tests/run-e2e-emulator.mjs --only=${suite} --skip-build --watch`,
          `Step 3/6 ${indexLabel} (RETRY --watch): Playwright E2E (${kind}) — ${suite}`,
          { timeout: 0 }
        )
      }
      const durationSec = ((Date.now() - suiteStartMs) / 1000).toFixed(1)
      e2eResults.push({ suite, kind, passed, retried, durationSec })

      if (passed) {
        console.log(
          `\n✅ ${indexLabel} PASSED${retried ? ' on retry' : ''} (${durationSec}s): ${suite}`
        )
      } else {
        console.error(
          `\n❌ ${indexLabel} FAILED${retried ? ' after retry' : ''} (${durationSec}s): ${suite}`
        )
        if (!keepGoing) {
          break
        }
      }
    }

    e2eTotalSec = ((Date.now() - e2eStartMs) / 1000).toFixed(1)
    const passedSuites = e2eResults.filter((r) => r.passed)
    const retriedPasses = passedSuites.filter((r) => r.retried)
    const failedSuites = e2eResults.filter((r) => !r.passed)
    const skippedCount = targetSuites.length - e2eResults.length

    if (failedSuites.length > 0) {
      console.error(`\n========================================`)
      console.error(`❌ PLAYWRIGHT E2E SUMMARY — DEPLOYMENT HALTED`)
      console.error(`========================================`)
      console.error(
        `Ran ${e2eResults.length}/${targetSuites.length} suite(s) in ${e2eTotalSec}s: ${passedSuites.length} passed${retriedPasses.length > 0 ? ` (${retriedPasses.length} on retry)` : ''}, ${failedSuites.length} failed`
      )
      if (passedSuites.length > 0) {
        console.error(`\nPassed (${passedSuites.length}):`)
        for (const r of passedSuites) {
          console.error(`  ✅ ${r.suite} (${r.durationSec}s)${r.retried ? ' [passed on retry]' : ''}`)
        }
      }
      console.error(`\nFailed (${failedSuites.length}):`)
      for (const r of failedSuites) {
        console.error(`  ❌ ${r.suite} (${r.durationSec}s)`)
      }
      console.error(`\nRe-run or watch failing suite(s):`)
      for (const r of failedSuites) {
        const shortName = path.basename(r.suite, '.mjs')
        console.error(`  npm run test:e2e:watch -- ${shortName}`)
        console.error(`  node tests/run-e2e-emulator.mjs --only=${shortName}`)
      }
      if (skippedCount > 0) {
        console.error(
          `\nSkipped ${skippedCount} remaining suite(s) after first failure. Pass --keep-going to run all suites and list every failure.`
        )
      }
      console.error(
        `Use --no-playwright to skip browser tests (Cloud Functions tests still run before deploying functions).`
      )
      console.error(`========================================\n`)
      process.exit(1)
    }

    console.log(`\n========================================`)
    console.log(
      `✅ PLAYWRIGHT E2E SUMMARY — ALL ${e2eResults.length} SUITES PASSED${retriedPasses.length > 0 ? ` (${retriedPasses.length} on retry)` : ''} (${e2eTotalSec}s)`
    )
    console.log(`========================================`)
    for (let i = 0; i < e2eResults.length; i++) {
      const r = e2eResults[i]
      console.log(
        `  ✅ [${i + 1}/${e2eResults.length}] ${r.suite} (${r.durationSec}s)${r.retried ? ' [passed on retry]' : ''}`
      )
    }
    console.log(`========================================\n`)
  } else if (!hostingOnly && !skipDeploy) {
    console.log('\n[Skipping Playwright browser suites due to --no-playwright, but enforcing Cloud Functions Emulator tests before deployment]')
    let functionsPassed = runStep(
      'node tests/run-e2e-emulator.mjs --functions-only --skip-build',
      'Step 3/6: Running Cloud Functions + Anti-Loop Emulator Suite',
      { timeout: 240000 }
    )
    if (!functionsPassed) {
      console.warn('\n⚠️ Cloud Functions Emulator suite failed on first attempt — retrying in watch mode...')
      functionsPassed = runStep(
        'node tests/run-e2e-emulator.mjs --functions-only --skip-build --watch',
        'Step 3/6 (RETRY --watch): Running Cloud Functions + Anti-Loop Emulator Suite',
        { timeout: 0 }
      )
    }
    if (!functionsPassed) {
      console.error(`\n❌ Cloud Functions Emulator suite failed after retry! Halting deployment immediately.`)
      process.exit(1)
    }
  } else {
    console.log('\n[Skipping Playwright E2E Suite due to --no-playwright flag]')
  }

  // 4. Git Operations: Stage, Commit, Push
  if (!skipPush) {
    if (!runStep('git add .', 'Step 4/6: Staging Changes with Git')) {
      console.error('\n❌ Failed to stage changes with git.')
      process.exit(1)
    }

    const hasStagedChanges =
      spawnSync('git diff --cached --quiet', { shell: true, cwd: rootDir }).status !== 0
    if (hasStagedChanges) {
      const commitMsg = `Release v${releaseVersion}`
      if (!runStep(`git commit -m "${commitMsg}"`, 'Step 4/6: Committing Release to Git')) {
        console.error('\n❌ Failed to commit changes with git.')
        process.exit(1)
      }
    } else {
      console.log('\n[No staged changes to commit; proceeding to push]')
    }

    if (!runStep('git push', 'Step 4/6: Pushing Changes to GitHub')) {
      console.error('\n❌ Failed to push changes to GitHub. Aborting Firebase deployment.')
      process.exit(1)
    }
  } else {
    console.log('\n[Skipping Git Push due to --no-push flag]')
  }

  // 5. Deploy to Firebase Hosting, Cloud Functions & Security Rules
  if (!skipDeploy) {
    const hasGlobalFirebase =
      spawnSync('command -v firebase', { shell: true, stdio: 'ignore' }).status === 0
    const fbBin = hasGlobalFirebase ? 'firebase' : 'npx firebase'
    const firebaseCmd = [
      fbBin,
      hostingOnly ? 'deploy --only hosting' : 'deploy',
      process.env.FIREBASE_TOKEN ? '--token "$FIREBASE_TOKEN"' : ''
    ]
      .filter(Boolean)
      .join(' ')
    if (
      !runStep(
        firebaseCmd,
        hostingOnly
          ? 'Step 5/6: Deploying to Firebase Hosting'
          : 'Step 5/6: Deploying to Firebase (Hosting, Functions & Rules)',
        { timeout: 300000 }
      )
    ) {
      console.error('\n❌ Firebase deployment failed!')
      process.exit(1)
    }
  } else {
    console.log('\n[Skipping Firebase Deploy due to --no-deploy flag]')
  }

  // 6. Version Bump using bump-version.js (after deployment so the next commit carries the changes)
  let nextVersion = releaseVersion
  if (!skipBump) {
    const bumpCmd = bumpType ? `node scripts/bump-version.js ${bumpType}` : 'node scripts/bump-version.js'
    if (!runStep(bumpCmd, 'Step 6/6: Bumping Version for Next Release')) {
      console.error('\n⚠️ Deployment succeeded, but version bump failed or was cancelled.')
      process.exit(1)
    }
    nextVersion = getVersion()
  } else {
    console.log('\n[Skipping Version Bump due to --no-bump flag]')
  }

  console.log(`\n========================================`)
  console.log(`🎉 BIKEFIX DEPLOYMENT PIPELINE COMPLETE!`)
  console.log(`   Deployed:   v${releaseVersion}`)
  if (nextVersion !== releaseVersion) {
    console.log(`   Next Ver:   v${nextVersion} (ready for next commit)`)
  }
  console.log(
    `   Playwright: ${
      skipPlaywright
        ? hostingOnly || skipDeploy
          ? 'Skipped'
          : 'Skipped (Cloud Functions + Anti-Loop passed)'
        : `All ${e2eResults.length} E2E suite(s) passed one by one (${e2eTotalSec}s)`
    }`
  )
  console.log(`   Git Push:   ${skipPush ? 'Skipped' : 'Pushed to GitHub'}`)
  console.log(`   Firebase:   ${skipDeploy ? 'Skipped' : hostingOnly ? 'Deployed Hosting' : 'Deployed Hosting, Functions & Rules'}`)
  console.log(`========================================\n`)
}

deploy().catch((err) => {
  console.error('Unexpected error during deployment:', err)
  process.exit(1)
})
