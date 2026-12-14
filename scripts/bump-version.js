/**
 * Version Bumping Script for Bikefix (adapted from Habitual)
 *
 * Usage:
 *   node scripts/bump-version.js          -> Prompts user to select bump type
 *   node scripts/bump-version.js show     -> Displays current version
 *   node scripts/bump-version.js bugfix   -> Bumps bugfix version (0.0.0 -> 0.0.1)
 *   node scripts/bump-version.js minor    -> Bumps minor version  (0.0.0 -> 0.1.0)
 *   node scripts/bump-version.js major    -> Bumps major version  (0.0.0 -> 1.0.0)
 *   node scripts/bump-version.js 1.2.3    -> Sets explicit version
 */

import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const rootDir = path.dirname(path.dirname(__filename))
const packageJsonPath = path.join(rootDir, 'package.json')

function getCurrentVersion() {
  const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'))
  return pkg.version
}

function showCurrentVersion() {
  const version = getCurrentVersion()
  console.log(`Current version: ${version}`)
  return version
}

function parseVersion(vStr) {
  const parts = vStr.split('.').map(Number)
  if (parts.length !== 3 || parts.some(Number.isNaN)) {
    throw new Error(`Invalid M.m.b version format: "${vStr}"`)
  }
  return { major: parts[0], minor: parts[1], bugfix: parts[2] }
}

function promptUser(currentVersion, { major, minor, bugfix }) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout
    })

    const patchPreview = `${major}.${minor}.${bugfix + 1}`
    const minorPreview = `${major}.${minor + 1}.0`
    const majorPreview = `${major + 1}.0.0`

    console.log(`Current version: ${currentVersion}\n`)
    console.log('Select version bump type:')
    console.log(`  1) Bug fix  (${currentVersion} -> ${patchPreview}) [default]`)
    console.log(`  2) Minor    (${currentVersion} -> ${minorPreview})`)
    console.log(`  3) Major    (${currentVersion} -> ${majorPreview})`)
    console.log(`  4) Custom   (enter specific version string)\n`)

    rl.question('Enter choice [1-4] (default: 1): ', (answer) => {
      rl.close()
      const choice = answer.trim().toLowerCase()

      if (!choice || choice === '1' || choice === 'bugfix' || choice === 'patch' || choice === 'fix') {
        resolve('bugfix')
      } else if (choice === '2' || choice === 'minor') {
        resolve('minor')
      } else if (choice === '3' || choice === 'major') {
        resolve('major')
      } else if (choice === '4' || choice === 'custom') {
        const rl2 = readline.createInterface({
          input: process.stdin,
          output: process.stdout
        })
        rl2.question('Enter custom version (e.g. 1.2.3): ', (customVer) => {
          rl2.close()
          resolve(customVer.trim())
        })
      } else if (/^\d+\.\d+\.\d+$/.test(choice)) {
        resolve(choice)
      } else {
        console.log(`Unrecognized option "${answer}". Defaulting to bugfix.\n`)
        resolve('bugfix')
      }
    })
  })
}

async function main() {
  const rawArg = (process.argv[2] || '').trim()
  const arg = rawArg === 'M' ? 'M' : rawArg.toLowerCase()

  if (['show', 'current', 'version', '-v', '--version', 'get', 'v'].includes(arg)) {
    showCurrentVersion()
    process.exit(0)
  }

  if (arg === '-h' || arg === '--help') {
    const currentVersion = getCurrentVersion()
    console.log(`Current version: ${currentVersion}\n`)
    console.log('Usage: node scripts/bump-version.js [<type|version|show>]\n')
    console.log('  (no args)             Interactive prompt to choose bump type')
    console.log('  show | current | -v   Show current version without bumping')
    console.log('  bugfix | patch | fix  Bump bugfix version (M.m.b+1)')
    console.log('  minor                 Bump minor version  (M.m+1.0)')
    console.log('  major                 Bump major version  (M+1.0.0)')
    console.log('  <M.m.b>               Set explicit version (e.g. 1.2.0)')
    process.exit(0)
  }

  const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'))
  const currentVersion = pkg.version
  const { major, minor, bugfix } = parseVersion(currentVersion)

  let bumpChoice = arg
  if (!bumpChoice) {
    bumpChoice = await promptUser(currentVersion, { major, minor, bugfix })
  }

  let newVersion = ''
  if (['bugfix', 'bug', 'patch', 'fix', 'b'].includes(bumpChoice)) {
    newVersion = `${major}.${minor}.${bugfix + 1}`
  } else if (['minor', 'm'].includes(bumpChoice)) {
    newVersion = `${major}.${minor + 1}.0`
  } else if (['major', 'M'].includes(bumpChoice)) {
    newVersion = `${major + 1}.0.0`
  } else if (/^\d+\.\d+\.\d+$/.test(bumpChoice)) {
    newVersion = bumpChoice
  } else {
    console.error(`Error: Unknown bump type or invalid version format "${bumpChoice}"`)
    console.error('Expected: bugfix, minor, major, show, or a specific version like 1.2.3')
    process.exit(1)
  }

  console.log(`\nBumping version: ${currentVersion} -> ${newVersion}\n`)

  pkg.version = newVersion
  fs.writeFileSync(packageJsonPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8')
  console.log(` [✓] Updated package.json -> ${newVersion}`)

  // Update index.html version string if present
  const indexHtmlPath = path.join(rootDir, 'index.html')
  if (fs.existsSync(indexHtmlPath)) {
    const htmlContent = fs.readFileSync(indexHtmlPath, 'utf8')
    const updatedHtml = htmlContent.replace(/v\d+\.\d+\.\d+/g, `v${newVersion}`)
    if (updatedHtml !== htmlContent) {
      fs.writeFileSync(indexHtmlPath, updatedHtml, 'utf8')
      console.log(` [✓] Updated index.html -> v${newVersion}`)
    }
  }

  // Update public/sw.js cache version if present
  const swPath = path.join(rootDir, 'public', 'sw.js')
  if (fs.existsSync(swPath)) {
    const swContent = fs.readFileSync(swPath, 'utf8')
    const updatedSw = swContent.replace(/bikefix-v\d+\.\d+\.\d+/g, `bikefix-v${newVersion}`)
    if (updatedSw !== swContent) {
      fs.writeFileSync(swPath, updatedSw, 'utf8')
      console.log(` [✓] Updated public/sw.js -> bikefix-v${newVersion}`)
    }
  }
}

main().catch((err) => {
  console.error('Version bump failed:', err)
  process.exit(1)
})
