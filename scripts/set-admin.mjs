#!/usr/bin/env node
/**
 * Create or reset an admin account.
 *
 *   node scripts/set-admin.mjs <username> <password>            # local D1
 *   node scripts/set-admin.mjs <username> <password> --remote   # deployed D1
 *
 * Passwords are hashed with PBKDF2-SHA256 (120k iterations), matching the
 * Worker's verifier in worker/index.ts. The plain password is never stored.
 */
import { pbkdf2Sync, randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const [username, password, ...flags] = process.argv.slice(2)
const remote = flags.includes('--remote')
const owner = flags.includes('--owner')

if (!username || !password) {
  console.error('Usage: node scripts/set-admin.mjs <username> <password> [--remote] [--owner]')
  process.exit(1)
}
if (password.length < 10) {
  console.error('Password must be at least 10 characters.')
  process.exit(1)
}

const ITERATIONS = 120_000
const salt = randomBytes(16)
const hash = pbkdf2Sync(password, salt, ITERATIONS, 32, 'sha256')
const stored = `pbkdf2$sha256$${ITERATIONS}$${salt.toString('base64')}$${hash.toString('base64')}`

const now = new Date().toISOString()
const id = crypto.randomUUID()

// Username matching is case-insensitive in the schema, so upsert on lower(username).

const sql = `
INSERT INTO admin_users (id, username, password_hash, is_owner, created_at)
VALUES ('${id}', '${username.replace(/'/g, "''")}', '${stored}', ${owner ? 1 : 0}, '${now}')
ON CONFLICT (username) DO UPDATE SET password_hash = excluded.password_hash, is_owner = excluded.is_owner;
DELETE FROM admin_sessions WHERE user_id IN (SELECT id FROM admin_users WHERE username = '${username.replace(/'/g, "''")}');
`

const dir = mkdtempSync(join(tmpdir(), 'wi-admin-'))
const file = join(dir, 'admin.sql')
writeFileSync(file, sql)

const args = ['wrangler', 'd1', 'execute', 'wedding-db', remote ? '--remote' : '--local', `--file=${file}`, '--yes']
const result = spawnSync('npx', args, { stdio: 'inherit' })
rmSync(dir, { recursive: true, force: true })

if (result.status !== 0) process.exit(result.status ?? 1)
console.log(`\nAdmin account "${username}" is ready${remote ? ' on the deployed database' : ' in the local database'}.`)
