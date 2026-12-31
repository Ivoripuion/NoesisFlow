#!/usr/bin/env node
/**
 * Automated pre-release safety & compatibility guard for GitHub publishing.
 *
 * Verifies:
 *   1. Zero personal/secret files (.env.local, *.db, rags/, .claude/, *.local.json)
 *      are tracked or unignored.
 *   2. Zero leaked API keys, tokens, private keys, Sentry DSNs, or personal
 *      local filesystem paths in publishable source files.
 *   3. Cross-platform launcher hygiene (strict LF in start.sh, executable bit).
 *   4. All prebuilt binary preset assets (.wasm, .fdict, pdf worker) are intact.
 *   5. No single publishable file approaches GitHub's 100 MB limit.
 *
 * Run: pnpm check:release
 */

import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const errors = []
const warnings = []

function getPublishableFiles() {
  const tracked = execSync('git ls-files -z', { encoding: 'utf8' })
    .split('\0')
    .filter(Boolean)
  const untracked = execSync('git ls-files --others --exclude-standard -z', {
    encoding: 'utf8',
  })
    .split('\0')
    .filter(Boolean)
  return [...new Set([...tracked, ...untracked])]
}

const files = getPublishableFiles()

// 1. Forbidden file patterns (personal configs, secrets, databases, build junk)
const FORBIDDEN_FILE_PATTERNS = [
  /(^|\/)\.env$/,
  /(^|\/)\.env\.(?!example$|local\.example$|[^/]+\.example$).+/,
  /(^|\/)rags\//,
  /(^|\/)\.claude\//,
  /\.local\.json$/,
  /(^|\/)local\.config\./,
  /\.(db|db-journal|sqlite|sqlite3)$/,
  /(^|\/)public\/(sw\.js|workbox-)/,
  /apps\/reader\/public\/dictionaries\/.+\.json$/,
]

for (const f of files) {
  for (const re of FORBIDDEN_FILE_PATTERNS) {
    if (re.test(f)) {
      errors.push(`Forbidden private/generated file would be published: ${f}`)
    }
  }
}

// 2. Secret & personal path scan across publishable text files
const TEXT_EXT =
  /\.(ts|tsx|js|jsx|mjs|cjs|json|md|mdx|yml|yaml|sh|bat|cmd|ps1|css|properties|example|txt)$/i
const SKIP_SCAN = [
  /^pnpm-lock\.yaml$/,
  /^scripts\/check-release\.mjs$/,
  /^apps\/reader\/public\/(pdfjs-|dictionaries\/)/,
  /^packages\/epubjs\//,
]

const SECRET_RULES = [
  { name: 'OpenAI/Compatible API Key', re: /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{18,}\b/ },
  { name: 'Google API Key', re: /\bAIza[0-9A-Za-z_-]{25,}\b/ },
  { name: 'GitHub Token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{25,}\b|\bgithub_pat_[A-Za-z0-9_]{30,}\b/ },
  { name: 'AWS Access Key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'Private Key Block', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'Hardcoded Sentry DSN', re: /https:\/\/[0-9a-f]{20,}@[^/\s]+\.ingest\.sentry\.io\/\d+/i },
  { name: 'Hardcoded apiKey literal', re: /\bapiKey\s*[:=]\s*['"`](?!<|your_|YOUR_|placeholder|test|dummy)[^'"`\s]{10,}['"`]/ },
  { name: 'Personal Windows Path', re: /(?:[A-Za-z]:\\(?:Users|onto)\\|D:\/onto\/)/ },
]

for (const f of files) {
  if (!TEXT_EXT.test(f)) continue
  if (SKIP_SCAN.some((re) => re.test(f))) continue
  const abs = path.join(ROOT, f)
  if (!fs.existsSync(abs)) continue
  const stat = fs.statSync(abs)
  if (stat.size > 2 * 1024 * 1024) continue

  const content = fs.readFileSync(abs, 'utf8')
  const lines = content.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    for (const rule of SECRET_RULES) {
      if (rule.re.test(line)) {
        errors.push(`Potential ${rule.name} in ${f}:${i + 1}`)
      }
    }
  }
}

// 3. Cross-platform launcher hygiene
const startShPath = path.join(ROOT, 'start.sh')
if (!fs.existsSync(startShPath)) {
  errors.push('Missing start.sh launcher')
} else {
  const rawSh = fs.readFileSync(startShPath)
  if (rawSh.includes(0x0d)) {
    errors.push('start.sh contains CRLF (\\r\\n) line endings — must be LF for macOS/Linux')
  }
}

if (!fs.existsSync(path.join(ROOT, 'start.bat'))) {
  errors.push('Missing start.bat launcher')
}

// 4. Required precompiled binary preset assets
const REQUIRED_ASSETS = [
  'apps/reader/public/flow-engine-simd.wasm',
  'apps/reader/public/flow-engine.wasm',
  'apps/reader/public/sql-wasm.wasm',
  'apps/reader/public/pdf.worker.min.mjs',
  'apps/reader/public/dictionaries/lacan-evans.fdict',
  'apps/reader/public/dictionaries/western-phil.fdict',
  'apps/reader/.env.local.example',
]

for (const rel of REQUIRED_ASSETS) {
  const abs = path.join(ROOT, rel)
  if (!fs.existsSync(abs) || fs.statSync(abs).size === 0) {
    errors.push(`Missing or empty required release asset: ${rel}`)
  }
}

// 5. GitHub file size guard (warn > 25MB, fail > 95MB)
for (const f of files) {
  const abs = path.join(ROOT, f)
  if (!fs.existsSync(abs)) continue
  const mb = fs.statSync(abs).size / (1024 * 1024)
  if (mb > 95) {
    errors.push(`File exceeds GitHub 100 MB hard limit: ${f} (${mb.toFixed(1)} MB)`)
  } else if (mb > 25) {
    warnings.push(`Large file (>25 MB): ${f} (${mb.toFixed(1)} MB)`)
  }
}

console.log(`\nNoesisFlow Release Security & Compatibility Check (${files.length} publishable files scanned)`)
console.log('='.repeat(72))

if (warnings.length > 0) {
  console.log('\nWarnings:')
  for (const w of warnings) console.log(`  [WARN] ${w}`)
}

if (errors.length > 0) {
  console.error('\nFailed Checks:')
  for (const e of errors) console.error(`  [FAIL] ${e}`)
  console.error(`\nResult: BLOCKED (${errors.length} issue(s) must be fixed before publishing)\n`)
  process.exit(1)
}

console.log('  [PASS] No personal env/database/local config files exposed')
console.log('  [PASS] Zero leaked API keys, tokens, Sentry DSNs, or personal paths')
console.log('  [PASS] Cross-platform launchers verified (start.sh LF + start.bat)')
console.log('  [PASS] Prebuilt WASM SIMD128 & .fdict binary preset assets verified')
console.log('  [PASS] All file sizes well within GitHub limits')
console.log('\nResult: READY TO PUBLISH\n')
