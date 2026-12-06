/**
 * Bikefix Deployment & Release Script (adapted from Habitual)
 *
 * Workflow:
 *  1. Bumps application version using `bump-version.js` (skipped with `--no-bump`)
 *  2. Runs ESLint across `src` and `tests` (`--max-warnings=0`) and builds Vite (`dist/`) + Cloud Functions (`functions/`)
 *  3. Runs Vitest unit test suite (`npx vitest run`)
 *  4. Runs Playwright + Firestore Emulator E2E suite (`npm run test:e2e:emulator`)
 *  5. Stages changes (`git add .`), commits, and pushes to GitHub (skipped with `--no-push`)
 *  6. Deploys to Firebase Hosting, Cloud Functions & Rules (`npx firebase deploy`, skipped with `--no-deploy`)
 *
 * Usage:
 *  node deploy.js [bumpType] [--no-bump] [--no-push] [--no-deploy] [--no-playwright] [--hosting-only]
 *  npm run deploy [-- [bumpType] [flags...]]
 *
 * Examples:
 *  node deploy.js                         -> Interactive version prompt + full test/e2e/git/firebase pipeline
 *  node deploy.js bugfix                  -> Bump patch version, build, test, e2e, git push, firebase deploy
 *  node deploy.js minor --no-push         -> Bump minor version, build, test, e2e, deploy without git push
 *  node deploy.js --no-bump --no-push --no-deploy -> Dry-run build + unit tests + E2E emulator tests
 */

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const rootDir = path.dirname(__filename)
const packageJsonPath = path.join(rootDir, 'package.json')

function getVersion() {
  const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'))
  return pkg.version
}

function runStep(command, description, options = {}) {
  console.log(`\n========================================`)
  console.log(`🚀 ${description}`)
  console.log(`========================================\n`)

  const timeoutMs = options.timeout || 180000 // 3 minutes default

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

async function deploy() {
  const args = process.argv.slice(2)
  const flags = args.filter((a) => a.startsWith('--'))
  const positional = args.filter((a) => !a.startsWith('--'))

  if (flags.includes('--help') || flags.includes('-h')) {
    console.log('Usage: node deploy.js [bumpType] [--no-bump] [--no-push] [--no-deploy] [--no-playwright] [--hosting-only]')
    process.exit(0)
  }

  const bumpType = positional[0] || ''
  const skipBump = flags.includes('--no-bump')
  const skipPush = flags.includes('--no-push')
  const skipDeploy = flags.includes('--no-deploy')
  const hostingOnly = flags.includes('--hosting-only')
  const skipPlaywright =
    flags.includes('--no-playwright') ||
    flags.includes('--skip-playwright') ||
    flags.includes('--offline')

  const oldVersion = getVersion()

  // 1. Version Bump using bump-version.js
  if (!skipBump) {
    const bumpCmd = bumpType ? `node bump-version.js ${bumpType}` : 'node bump-version.js'
    if (!runStep(bumpCmd, 'Step 1/6: Bumping Version')) {
      console.error('\nAborting deployment because version bump failed or was cancelled.')
      process.exit(1)
    }
  } else {
    console.log('\n[Skipping Version Bump due to --no-bump flag]')
  }

  const newVersion = getVersion()
  console.log(`\n[✓] Active version: v${newVersion} (was v${oldVersion})`)

  // 2. Lint & Build Production Assets (ESLint + Vite -> dist/ & Cloud Functions TypeScript)
  if (
    !runStep(
      'npx eslint src tests --ext .js,.cjs,.mjs --max-warnings=0 && npm run build && (cd functions && npm run build)',
      'Step 2/6: Linting & Building Production Assets (ESLint, Vite & Cloud Functions)'
    )
  ) {
    console.error('\n❌ Production build failed! Halting deployment.')
    process.exit(1)
  }

  // 3. Run Unit Test Suite (Vitest)
  if (!runStep('npx vitest run', 'Step 3/6: Running Vitest Unit Test Suite')) {
    console.error(`\n❌ Unit test suite failed! Halting git push and deployment.`)
    console.error(`Please fix test failures. You can restore modified files via "git restore ." if needed.`)
    process.exit(1)
  }

  // 4. Run Playwright + Firestore & Cloud Functions Emulator E2E Test Suite
  if (!skipPlaywright) {
    if (
      !runStep('npm run test:e2e:emulator', 'Step 4/6: Running Playwright + Firestore & Cloud Functions Emulator E2E Suite', {
        timeout: 600000
      })
    ) {
      console.error(`\n❌ Playwright / Cloud Functions E2E suite failed! Halting deployment immediately.`)
      console.error(`Use --no-playwright to skip browser tests (Cloud Functions tests still run before deploying functions).`)
      process.exit(1)
    }
  } else if (!hostingOnly && !skipDeploy) {
    console.log('\n[Skipping Playwright browser suites due to --no-playwright, but enforcing Cloud Functions Emulator tests before deployment]')
    if (
      !runStep('npm run test:functions:emulator', 'Step 4/6: Running Cloud Functions + Anti-Loop Emulator Suite', {
        timeout: 180000
      })
    ) {
      console.error(`\n❌ Cloud Functions Emulator suite failed! Halting deployment immediately.`)
      process.exit(1)
    }
  } else {
    console.log('\n[Skipping Playwright E2E Suite due to --no-playwright flag]')
  }

  // 5. Git Operations: Stage, Commit, Push
  if (!skipPush) {
    if (!runStep('git add .', 'Step 5/6: Staging Changes with Git')) {
      console.error('\n❌ Failed to stage changes with git.')
      process.exit(1)
    }

    const hasStagedChanges =
      spawnSync('git diff --cached --quiet', { shell: true, cwd: rootDir }).status !== 0
    if (hasStagedChanges) {
      const commitMsg = `Bump version to v${newVersion} and release`
      if (!runStep(`git commit -m "${commitMsg}"`, 'Step 5/6: Committing Release to Git')) {
        console.error('\n❌ Failed to commit changes with git.')
        process.exit(1)
      }
    } else {
      console.log('\n[No staged changes to commit; proceeding to push]')
    }

    if (!runStep('git push', 'Step 5/6: Pushing Changes to GitHub')) {
      console.error('\n❌ Failed to push changes to GitHub. Aborting Firebase deployment.')
      process.exit(1)
    }
  } else {
    console.log('\n[Skipping Git Push due to --no-push flag]')
  }

  // 6. Deploy to Firebase Hosting, Cloud Functions & Security Rules
  if (!skipDeploy) {
    const hasGlobalFirebase =
      spawnSync('command -v firebase', { shell: true, stdio: 'ignore' }).status === 0
    const fbBin = hasGlobalFirebase ? 'firebase' : 'npx firebase'
    const firebaseCmd = hostingOnly ? `${fbBin} deploy --only hosting` : `${fbBin} deploy`
    if (
      !runStep(
        firebaseCmd,
        hostingOnly
          ? 'Step 6/6: Deploying to Firebase Hosting'
          : 'Step 6/6: Deploying to Firebase (Hosting, Functions & Rules)',
        { timeout: 300000 }
      )
    ) {
      console.error('\n❌ Firebase deployment failed!')
      process.exit(1)
    }
  } else {
    console.log('\n[Skipping Firebase Deploy due to --no-deploy flag]')
  }

  console.log(`\n========================================`)
  console.log(`🎉 BIKEFIX DEPLOYMENT PIPELINE COMPLETE!`)
  console.log(`   Version:    v${newVersion}`)
  console.log(`   Playwright: ${skipPlaywright ? (hostingOnly || skipDeploy ? 'Skipped' : 'Skipped (Cloud Functions + Anti-Loop passed)') : 'All 19 E2E suites passed (incl. Cloud Functions, Anti-Loop, Lifecycle Chat, Field-Level Backup, Cross-Browser & MCP)'}`)
  console.log(`   Git Push:   ${skipPush ? 'Skipped' : 'Pushed to GitHub'}`)
  console.log(`   Firebase:   ${skipDeploy ? 'Skipped' : hostingOnly ? 'Deployed Hosting' : 'Deployed Hosting, Functions & Rules'}`)
  console.log(`========================================\n`)
}

deploy().catch((err) => {
  console.error('Unexpected error during deployment:', err)
  process.exit(1)
})
