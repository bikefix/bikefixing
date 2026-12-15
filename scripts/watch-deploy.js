/**
 * Continuous deployment watcher for Bikefix.
 *
 * Polls the remote branch (default `origin/main`) and, whenever a new commit
 * appears, fast-forward pulls it and runs the deployment script
 * (`scripts/deploy.js`). Runs forever until Ctrl+C / SIGTERM.
 *
 * The deploy script is invoked unattended by default with
 * `--no-bump --no-push` (its interactive version prompt would block forever,
 * and letting it commit/push a version bump would re-trigger this watcher).
 * Commits whose only change is an automated "Bump version to vX.Y.Z and
 * release" commit are pulled but do not trigger a second deploy.
 *
 * Usage:
 *  node scripts/watch-deploy.js [options] [-- <extra deploy.js args...>]
 *  npm run watch-deploy -- [options] [-- <extra deploy.js args...>]
 *
 * Options:
 *  --branch=<name>        Remote branch to watch (default: main)
 *  --remote=<name>        Git remote to watch (default: origin)
 *  --interval=<seconds>   Poll interval in seconds, minimum 5 (default: 60)
 *  --deploy-on-start      Deploy the current remote HEAD immediately on start
 *  --deploy-on-bump       Also deploy "Bump version ... and release" commits
 *  --allow-dirty          Pull/deploy even with uncommitted tracked changes
 *  --deploy-args="<args>" Replace the default deploy.js args (--no-bump --no-push)
 *  --deploy-command="<cmd>" Run this shell command instead of scripts/deploy.js
 *  --dry-run              Only report what would happen (no pull, no deploy)
 *  -h, --help             Show this help
 *
 * Examples:
 *  node scripts/watch-deploy.js
 *  node scripts/watch-deploy.js --interval=30
 *  node scripts/watch-deploy.js -- --no-playwright
 *  node scripts/watch-deploy.js --deploy-args="--no-bump --no-push --hosting-only"
 *  nohup node scripts/watch-deploy.js > watch-deploy.log 2>&1 &
 */

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const rootDir = path.dirname(path.dirname(__filename))
const DEFAULT_DEPLOY_ARGS = ['--no-bump', '--no-push']
const BUMP_COMMIT_PATTERN = /^Bump version to v\d+\.\d+\.\d+ and release$/

function log(...args) {
  console.log(`[${new Date().toISOString()}]`, ...args)
}

function logError(...args) {
  console.error(`[${new Date().toISOString()}]`, ...args)
}

function parseArgs(argv) {
  const options = {
    branch: 'main',
    remote: 'origin',
    intervalSeconds: 300,
    deployOnStart: false,
    deployOnBump: false,
    allowDirty: false,
    dryRun: false,
    help: false,
    deployArgs: null,
    deployCommand: null
  }
  const passthrough = []

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--') {
      passthrough.push(...argv.slice(i + 1))
      break
    } else if (arg === '-h' || arg === '--help') {
      options.help = true
    } else if (arg === '--deploy-on-start') {
      options.deployOnStart = true
    } else if (arg === '--deploy-on-bump') {
      options.deployOnBump = true
    } else if (arg === '--allow-dirty') {
      options.allowDirty = true
    } else if (arg === '--dry-run') {
      options.dryRun = true
    } else if (arg.startsWith('--branch=')) {
      options.branch = arg.slice('--branch='.length).trim()
    } else if (arg === '--branch' && argv[i + 1]) {
      options.branch = argv[++i].trim()
    } else if (arg.startsWith('--remote=')) {
      options.remote = arg.slice('--remote='.length).trim()
    } else if (arg === '--remote' && argv[i + 1]) {
      options.remote = argv[++i].trim()
    } else if (arg.startsWith('--interval=')) {
      options.intervalSeconds = Number(arg.slice('--interval='.length))
    } else if (arg === '--interval' && argv[i + 1]) {
      options.intervalSeconds = Number(argv[++i])
    } else if (arg.startsWith('--deploy-args=')) {
      options.deployArgs = arg
        .slice('--deploy-args='.length)
        .split(/\s+/)
        .filter(Boolean)
    } else if (arg === '--deploy-args' && argv[i + 1]) {
      options.deployArgs = argv[++i].split(/\s+/).filter(Boolean)
    } else if (arg.startsWith('--deploy-command=')) {
      options.deployCommand = arg.slice('--deploy-command='.length).trim()
    } else if (arg === '--deploy-command' && argv[i + 1]) {
      options.deployCommand = argv[++i].trim()
    } else if (arg.startsWith('-')) {
      logError(`Warning: ignoring unknown option "${arg}"`)
    } else {
      passthrough.push(arg)
    }
  }

  if (!Number.isFinite(options.intervalSeconds) || options.intervalSeconds < 5) {
    logError(
      `Warning: invalid --interval "${options.intervalSeconds}", using minimum of 5 seconds`
    )
    options.intervalSeconds = 5
  }
  if (!options.branch) options.branch = 'main'
  if (!options.remote) options.remote = 'origin'
  options.effectiveDeployArgs =
    options.deployArgs !== null ? options.deployArgs : [...DEFAULT_DEPLOY_ARGS, ...passthrough]
  return options
}

function printHelp() {
  console.log(`Usage: node scripts/watch-deploy.js [options] [-- <extra deploy.js args...>]

Polls <remote>/<branch> (default origin/main) and, on every new commit,
fast-forward pulls it and runs scripts/deploy.js (default args:
--no-bump --no-push). Runs continuously until Ctrl+C.

Options:
  --branch=<name>        Remote branch to watch (default: main)
  --remote=<name>        Git remote to watch (default: origin)
  --interval=<seconds>   Poll interval in seconds, minimum 5 (default: 60)
  --deploy-on-start      Deploy the current remote HEAD immediately on start
  --deploy-on-bump       Also deploy "Bump version ... and release" commits
  --allow-dirty          Pull/deploy even with uncommitted tracked changes
  --deploy-args="<args>" Replace the default deploy.js args
  --deploy-command="<cmd>" Run this shell command instead of scripts/deploy.js
  --dry-run              Only report what would happen (no pull, no deploy)
  -h, --help             Show this help`)
}

function gitSync(args, options = {}) {
  const result = spawnSync('git', args, {
    cwd: rootDir,
    encoding: 'utf8',
    timeout: options.timeout || 60000,
    maxBuffer: 10 * 1024 * 1024
  })
  return {
    status: result.status,
    stdout: (result.stdout || '').trim(),
    stderr: (result.stderr || '').trim(),
    error: result.error || null
  }
}

function getRemoteSha(options) {
  const ref = `refs/heads/${options.branch}`
  const result = gitSync(['ls-remote', options.remote, ref])
  if (result.status !== 0 || !result.stdout) return null
  const sha = result.stdout.split(/\s+/)[0] || ''
  return /^[0-9a-f]{40,64}$/i.test(sha) ? sha : null
}

function getCommitSubjects(fromSha, toSha) {
  if (!fromSha || !/^[0-9a-f]{40,64}$/i.test(fromSha)) {
    const single = gitSync(['log', '-1', '--format=%s', toSha])
    return single.status === 0 && single.stdout ? [single.stdout] : []
  }
  const result = gitSync(['log', '--format=%s', `${fromSha}..${toSha}`])
  if (result.status !== 0 || !result.stdout) {
    const single = gitSync(['log', '-1', '--format=%s', toSha])
    return single.status === 0 && single.stdout ? [single.stdout] : []
  }
  return result.stdout.split('\n').filter(Boolean)
}

function getCurrentBranch() {
  const result = gitSync(['branch', '--show-current'])
  return result.status === 0 ? result.stdout : ''
}

function isTrackedTreeClean() {
  const result = gitSync(['status', '--porcelain', '--untracked-files=no'])
  return result.status === 0 && result.stdout === ''
}

function setupPidFile() {
  const gitDirResult = gitSync(['rev-parse', '--git-dir'])
  let gitDir = path.join(rootDir, '.git')
  if (gitDirResult.status === 0 && gitDirResult.stdout) {
    gitDir = path.isAbsolute(gitDirResult.stdout)
      ? gitDirResult.stdout
      : path.join(rootDir, gitDirResult.stdout)
  }
  const pidPath = path.join(gitDir, 'watch-deploy.pid')

  if (fs.existsSync(pidPath)) {
    const existingPid = parseInt(fs.readFileSync(pidPath, 'utf8').trim(), 10)
    if (Number.isFinite(existingPid) && existingPid !== process.pid) {
      let alive = false
      try {
        process.kill(existingPid, 0)
        alive = true
      } catch {
        alive = false
      }
      if (alive) {
        logError(
          `Another watch-deploy instance is already running (PID ${existingPid}, ${pidPath}). ` +
            'Stop it first, or remove the pid file if it is stale.'
        )
        process.exit(1)
      }
    }
  }

  fs.writeFileSync(pidPath, `${process.pid}\n`, 'utf8')
  return pidPath
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    printHelp()
    return
  }

  const pidPath = setupPidFile()
  const cleanupPid = () => {
    try {
      if (fs.existsSync(pidPath) && fs.readFileSync(pidPath, 'utf8').trim() === `${process.pid}`) {
        fs.unlinkSync(pidPath)
      }
    } catch {
      // Best-effort cleanup only.
    }
  }

  let lastSeenSha = null
  let baselineEstablished = false
  let announcedSha = null
  let activeChild = null
  let stopping = false
  let warnedKey = ''
  let timer = null

  const warnOnce = (key, message) => {
    if (warnedKey !== key) {
      warnedKey = key
      logError(message)
    }
  }

  const runDeploy = () =>
    new Promise((resolve) => {
      const [cmd, cmdArgs] = options.deployCommand
        ? [options.deployCommand, []]
        : [process.execPath, ['scripts/deploy.js', ...options.effectiveDeployArgs]]
      log(
        options.deployCommand
          ? `Running deploy command: ${options.deployCommand}`
          : `Running deploy: node scripts/deploy.js ${options.effectiveDeployArgs.join(' ')}`.trim()
      )
      activeChild = options.deployCommand
        ? spawn(cmd, { cwd: rootDir, stdio: 'inherit', shell: true })
        : spawn(cmd, cmdArgs, { cwd: rootDir, stdio: 'inherit', shell: false })
      activeChild.on('error', (err) => {
        logError(`Failed to start deploy process: ${err.message}`)
        activeChild = null
        resolve(1)
      })
      activeChild.on('close', (code, signal) => {
        activeChild = null
        if (signal) {
          logError(`Deploy process terminated by signal ${signal}`)
          resolve(1)
        } else {
          resolve(code === null ? 1 : code)
        }
      })
    })

  const pullNewSha = (remoteSha) => {
    const fetchResult = gitSync(['fetch', options.remote, options.branch], { timeout: 120000 })
    if (fetchResult.status !== 0) {
      return { ok: false, message: fetchResult.stderr || fetchResult.error?.message || 'git fetch failed' }
    }
    const mergeResult = gitSync(['merge', '--ff-only', remoteSha], { timeout: 120000 })
    if (mergeResult.status !== 0) {
      return {
        ok: false,
        message:
          mergeResult.stderr || mergeResult.stdout || mergeResult.error?.message || 'git merge --ff-only failed'
      }
    }
    return { ok: true, message: mergeResult.stdout }
  }

  const pollOnce = async () => {
    const remoteSha = getRemoteSha(options)
    if (!remoteSha) {
      warnOnce(
        'ls-remote-failed',
        `Could not read ${options.remote}/${options.branch} via git ls-remote (network or remote problem?). Retrying next poll...`
      )
      return
    }

    if (lastSeenSha === null && !options.deployOnStart && !baselineEstablished) {
      lastSeenSha = remoteSha
      baselineEstablished = true
      log(
        `Watching ${options.remote}/${options.branch} at ${remoteSha.slice(0, 12)} — ` +
          'waiting for new commits (use --deploy-on-start to deploy this commit now)'
      )
      return
    }
    if (lastSeenSha === null && options.deployOnStart && !baselineEstablished) {
      baselineEstablished = true
      log(`--deploy-on-start: deploying current ${options.remote}/${options.branch} HEAD ${remoteSha.slice(0, 12)}`)
    }
    if (remoteSha === lastSeenSha) return

    const previousSha = lastSeenSha
    const firstAnnouncement = announcedSha !== remoteSha
    if (firstAnnouncement) {
      announcedSha = remoteSha
      log(
        `New commit(s) on ${options.remote}/${options.branch}: ` +
          `${previousSha ? `${previousSha.slice(0, 12)}..` : ''}${remoteSha.slice(0, 12)}`
      )
    }

    const fetchResult = gitSync(['fetch', options.remote, options.branch], { timeout: 120000 })
    if (fetchResult.status !== 0) {
      warnOnce(
        `${remoteSha}:fetch`,
        `git fetch failed: ${fetchResult.stderr || fetchResult.error?.message || 'unknown error'} — will retry next poll`
      )
      return
    }
    const subjects = getCommitSubjects(previousSha, remoteSha)
    if (firstAnnouncement && subjects.length > 0) {
      const shown = subjects.slice(0, 20).map((s) => `"${s}"`)
      const extra = subjects.length > 20 ? `, …and ${subjects.length - 20} more` : ''
      log(`Incoming commit(s): ${shown.join(', ')}${extra}`)
    }

    const currentBranch = getCurrentBranch()
    if (currentBranch !== options.branch) {
      warnOnce(
        `${remoteSha}:branch`,
        `Skipping deploy: current branch is "${currentBranch || '(detached HEAD)'}" but watching "${options.branch}". ` +
          'Switch to the watched branch (or restart with --branch matching your checkout). Will retry when fixed.'
      )
      return
    }

    if (!options.allowDirty && !isTrackedTreeClean()) {
      if (options.dryRun) {
        log('[dry-run] Would skip pull/deploy: working tree has uncommitted tracked changes.')
        lastSeenSha = remoteSha
        return
      }
      warnOnce(
        `${remoteSha}:dirty`,
        'Skipping pull/deploy: working tree has uncommitted tracked changes. ' +
          'Commit or stash them (or restart with --allow-dirty). Will retry when clean.'
      )
      return
    }

    const isBumpOnly =
      subjects.length > 0 && subjects.every((subject) => BUMP_COMMIT_PATTERN.test(subject))
    if (isBumpOnly && !options.deployOnBump) {
      log('Only version-bump release commit(s) detected — pulling without deploying.')
      if (!options.dryRun) {
        const pull = pullNewSha(remoteSha)
        if (!pull.ok) logError(`Fast-forward pull failed: ${pull.message}`)
      }
      lastSeenSha = remoteSha
      return
    }

    if (options.dryRun) {
      log(
        `[dry-run] Would pull --ff-only ${remoteSha.slice(0, 12)} and run: ` +
          (options.deployCommand || `node scripts/deploy.js ${options.effectiveDeployArgs.join(' ')}`)
      )
      lastSeenSha = remoteSha
      return
    }

    const pull = pullNewSha(remoteSha)
    if (!pull.ok) {
      logError(
        `Fast-forward pull to ${remoteSha.slice(0, 12)} failed: ${pull.message}\n` +
          'This usually means local and remote history diverged. Skipping deploy for this commit; ' +
          'resolve manually and restart with --deploy-on-start to deploy current HEAD.'
      )
      lastSeenSha = remoteSha
      return
    }
    if (pull.message) log(`Pulled: ${pull.message}`)

    const deployStartedAt = Date.now()
    const exitCode = await runDeploy()
    const durationSec = ((Date.now() - deployStartedAt) / 1000).toFixed(1)
    if (exitCode === 0) {
      log(`✅ Deploy completed successfully in ${durationSec}s for ${remoteSha.slice(0, 12)}`)
    } else {
      logError(
        `❌ Deploy failed (exit code ${exitCode}) after ${durationSec}s for ${remoteSha.slice(0, 12)}. ` +
          'Not retrying this commit automatically; the next new commit will trigger a fresh deploy.'
      )
    }
    lastSeenSha = remoteSha
  }

  const tick = async () => {
    if (stopping) return
    try {
      await pollOnce()
    } catch (err) {
      logError(`Unexpected watcher error: ${err && err.stack ? err.stack : err}`)
    }
    if (stopping) {
      cleanupPid()
      process.exit(0)
    }
    timer = setTimeout(tick, options.intervalSeconds * 1000)
  }

  const shutdown = (signal) => {
    if (stopping) {
      logError('Second shutdown signal received — forcing exit.')
      cleanupPid()
      process.exit(1)
    }
    stopping = true
    log(`Received ${signal} — shutting down watcher...`)
    if (timer) clearTimeout(timer)
    if (activeChild) {
      log('Terminating running deploy process...')
      activeChild.kill('SIGTERM')
    } else {
      cleanupPid()
      process.exit(0)
    }
  }
  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('exit', cleanupPid)

  log(
    `🔭 Bikefix deploy watcher started — polling ${options.remote}/${options.branch} every ` +
      `${options.intervalSeconds}s (Ctrl+C to stop)` +
      (options.dryRun ? ' [DRY RUN]' : '')
  )
  log(
    options.deployCommand
      ? `Deploy command: ${options.deployCommand}`
      : `Deploy command: node scripts/deploy.js ${options.effectiveDeployArgs.join(' ')}`
  )
  if (
    !options.deployCommand &&
    !options.effectiveDeployArgs.includes('--no-push')
  ) {
    logError(
      'Warning: effective deploy.js args do not include --no-push — the deploy script may ' +
        'commit and PUSH to GitHub. The watcher itself never pushes; add --no-push unless you really want that.'
    )
  }
  tick()
}

main().catch((err) => {
  logError(`Fatal watcher error: ${err && err.stack ? err.stack : err}`)
  process.exit(1)
})
