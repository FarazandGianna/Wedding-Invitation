/**
 * Wedding invitation — Cloudflare Worker API
 *
 * Replaces the old Supabase backend (Postgres + RLS + Storage + RPCs) with:
 *   - D1 for data          (binding: DB)
 *   - KV for gallery media  (binding: MEDIA_KV)
 *   - static assets for the built React app (binding: ASSETS, or ASSETS_KV)
 *   - cookie sessions + PBKDF2 password hashes for the admin area
 *
 * Every route lives under /api, /media or /auth-free static assets.
 */

export interface Env {
  DB: D1Database
  MEDIA_KV: KVNamespace
  ASSETS?: Fetcher
  ASSETS_KV?: KVNamespace
}

class HttpError extends Error {
  status: number
  code: string
  constructor(status: number, code: string) {
    super(code)
    this.status = status
    this.code = code
  }
}

const now = () => new Date().toISOString()

function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data ?? null), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers }
  })
}

function errorResponse(err: unknown): Response {
  if (err instanceof HttpError) {
    return json({ error: err.code }, err.status)
  }
  const message = err instanceof Error ? err.message : 'UNKNOWN_ERROR'
  return json({ error: message }, 500)
}

/* ------------------------------------------------------------------ */
/* Passwords (PBKDF2-SHA256 via WebCrypto)                             */
/* ------------------------------------------------------------------ */

const encoder = new TextEncoder()
const PBKDF2_ITERATIONS = 100_000

function toBase64(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let binary = ''
  for (const byte of arr) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i)
  return out
}

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as unknown as BufferSource, iterations },
    key,
    256
  )
  return toBase64(bits)
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const hash = await derive(password, salt, PBKDF2_ITERATIONS)
  return `pbkdf2$sha256$${PBKDF2_ITERATIONS}$${toBase64(salt)}$${hash}`
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$')
  if (parts.length !== 5 || parts[0] !== 'pbkdf2') return false
  const iterations = Number.parseInt(parts[2], 10)
  if (!Number.isFinite(iterations) || iterations <= 0) return false
  const expected = parts[4]
  const actual = await derive(password, fromBase64(parts[3]), iterations)
  if (actual.length !== expected.length) return false
  let diff = 0
  for (let i = 0; i < actual.length; i += 1) diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i)
  return diff === 0
}

/* ------------------------------------------------------------------ */
/* Sessions & cookies                                                  */
/* ------------------------------------------------------------------ */

const SESSION_COOKIE = 'wi_session'
const SESSION_DAYS = 14

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('Cookie')
  if (!header) return null
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=')
    if (key === name) return decodeURIComponent(rest.join('='))
  }
  return null
}

function sessionCookie(id: string, maxAgeSeconds: number): string {
  return `${SESSION_COOKIE}=${encodeURIComponent(id)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`
}

export interface AdminUser {
  id: string
  username: string
  display_name: string | null
  is_owner: number
}

async function currentUser(request: Request, env: Env): Promise<AdminUser | null> {
  const sessionId = readCookie(request, SESSION_COOKIE)
  if (!sessionId) return null
  const row = await env.DB.prepare(
    `SELECT u.id, u.username, u.display_name, u.is_owner, s.expires_at
       FROM admin_sessions s JOIN admin_users u ON u.id = s.user_id
      WHERE s.id = ?`
  )
    .bind(sessionId)
    .first<AdminUser & { expires_at: string }>()
  if (!row) return null
  if (new Date(row.expires_at).getTime() < Date.now()) {
    await env.DB.prepare('DELETE FROM admin_sessions WHERE id = ?').bind(sessionId).run()
    return null
  }
  return { id: row.id, username: row.username, display_name: row.display_name, is_owner: row.is_owner }
}

async function requireUser(request: Request, env: Env): Promise<AdminUser> {
  const user = await currentUser(request, env)
  if (!user) throw new HttpError(401, 'UNAUTHORIZED')
  return user
}

async function createSession(env: Env, userId: string): Promise<{ id: string; cookie: string }> {
  const id = toBase64(crypto.getRandomValues(new Uint8Array(32))).replace(/[+/=]/g, '')
  const expires = new Date(Date.now() + SESSION_DAYS * 86_400_000).toISOString()
  await env.DB.prepare('DELETE FROM admin_sessions WHERE user_id = ? AND expires_at < ?').bind(userId, now()).run()
  await env.DB.prepare('INSERT INTO admin_sessions (id, user_id, expires_at) VALUES (?, ?, ?)').bind(id, userId, expires).run()
  return { id, cookie: sessionCookie(id, SESSION_DAYS * 86_400) }
}

/* ------------------------------------------------------------------ */
/* Login throttle                                                      */
/* ------------------------------------------------------------------ */

const MAX_FAILURES = 8
const LOCK_MINUTES = 15

async function assertNotLocked(env: Env, keys: string[]): Promise<void> {
  for (const key of keys) {
    const row = await env.DB.prepare('SELECT locked_until FROM auth_throttle WHERE key = ?').bind(key).first<{ locked_until: string | null }>()
    if (row?.locked_until && new Date(row.locked_until).getTime() > Date.now()) {
      throw new HttpError(429, 'ADMIN_LOCKED')
    }
  }
}

async function recordFailure(env: Env, keys: string[]): Promise<void> {
  for (const key of keys) {
    const row = await env.DB.prepare('SELECT failures FROM auth_throttle WHERE key = ?').bind(key).first<{ failures: number }>()
    const failures = (row?.failures ?? 0) + 1
    const lockedUntil = failures >= MAX_FAILURES ? new Date(Date.now() + LOCK_MINUTES * 60_000).toISOString() : null
    await env.DB.prepare(
      `INSERT INTO auth_throttle (key, failures, locked_until, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET failures = excluded.failures, locked_until = excluded.locked_until, updated_at = excluded.updated_at`
    )
      .bind(key, failures, lockedUntil, now())
      .run()
  }
}

async function clearFailures(env: Env, keys: string[]): Promise<void> {
  for (const key of keys) {
    await env.DB.prepare('DELETE FROM auth_throttle WHERE key = ?').bind(key).run()
  }
}

/* ------------------------------------------------------------------ */
/* Table metadata / value coercion                                     */
/* ------------------------------------------------------------------ */

const TABLE_COLUMNS: Record<string, { columns: string[]; booleans: string[] }> = {
  invitations: {
    columns: [
      'id', 'slug', 'is_published', 'bride_name', 'groom_name', 'invitation_title', 'invitation_message',
      'tagline', 'font_style', 'wedding_date', 'wedding_time', 'timezone', 'venue_name', 'venue_address',
      'map_url', 'contact_name', 'contact_phone', 'rsvp_enabled', 'rsvp_deadline', 'max_guests_per_rsvp',
      'og_image_url', 'created_at', 'updated_at'
    ],
    booleans: ['is_published', 'rsvp_enabled']
  },
  invitation_sections: {
    columns: ['id', 'invitation_id', 'section_key', 'is_enabled', 'sort_order', 'created_at'],
    booleans: ['is_enabled']
  },
  gallery_items: {
    columns: ['id', 'invitation_id', 'storage_path', 'image_url', 'alt_text', 'title', 'content_type', 'sort_order', 'created_at'],
    booleans: []
  },
  rsvps: {
    columns: ['id', 'invitation_id', 'full_name', 'phone', 'attendance_status', 'guest_count', 'coming_from', 'message', 'submitted_at', 'updated_at'],
    booleans: []
  },
  wedding_events: {
    columns: ['id', 'invitation_id', 'title', 'description', 'event_date', 'event_time', 'timezone', 'venue_name', 'venue_address', 'map_url', 'dress_code', 'sort_order', 'created_at'],
    booleans: []
  },
  registry_items: {
    columns: ['id', 'invitation_id', 'title', 'description', 'url', 'button_label', 'image_url', 'sort_order', 'created_at'],
    booleans: []
  },
  page_settings: {
    columns: ['id', 'invitation_id', 'page_type', 'button_label', 'page_title', 'page_subtitle', 'is_enabled', 'sort_order', 'created_at', 'updated_at'],
    booleans: ['is_enabled']
  },
  page_items: {
    columns: ['id', 'invitation_id', 'page_type', 'label', 'value', 'sort_order', 'created_at', 'updated_at'],
    booleans: []
  },
  faq_items: {
    columns: ['id', 'invitation_id', 'question', 'answer', 'sort_order', 'created_at', 'updated_at'],
    booleans: []
  }
}

/** Tables the public (unauthenticated) site may read, scoped to published invitations. */
const PUBLIC_TABLES: Record<string, { parentColumn?: string }> = {
  invitations: {},
  invitation_sections: { parentColumn: 'invitation_id' },
  gallery_items: { parentColumn: 'invitation_id' },
  wedding_events: { parentColumn: 'invitation_id' },
  registry_items: { parentColumn: 'invitation_id' },
  page_settings: { parentColumn: 'invitation_id' },
  page_items: { parentColumn: 'invitation_id' },
  faq_items: { parentColumn: 'invitation_id' }
}

function coerceRow(table: string, row: Record<string, unknown>): Record<string, unknown> {
  const booleans = TABLE_COLUMNS[table]?.booleans ?? []
  const out: Record<string, unknown> = { ...row }
  for (const column of booleans) {
    if (column in out) out[column] = Boolean(out[column])
  }
  return out
}

function toSqlValue(value: unknown): unknown {
  if (value === null || value === undefined) return null
  if (typeof value === 'boolean') return value ? 1 : 0
  if (typeof value === 'number') return value
  if (value instanceof Date) return value.toISOString()
  return String(value)
}

/* ------------------------------------------------------------------ */
/* Query endpoint (replaces supabase.from(...).select()...)            */
/* ------------------------------------------------------------------ */

interface QueryFilter {
  column: string
  op?: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'in' | 'is'
  value: unknown
}

interface QueryBody {
  table: string
  select?: string
  filters?: QueryFilter[]
  order?: { column: string; ascending?: boolean }
  limit?: number
  single?: boolean
}

const OPERATORS: Record<string, string> = {
  eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=', is: 'IS'
}

async function handleQuery(env: Env, user: AdminUser | null, body: QueryBody): Promise<Response> {
  const meta = TABLE_COLUMNS[body.table]
  if (!meta) throw new HttpError(400, 'UNKNOWN_TABLE')

  const isPublicRead = !user
  if (isPublicRead && !PUBLIC_TABLES[body.table]) throw new HttpError(401, 'UNAUTHORIZED')

  // Resolve selected columns against the allow-list.
  let columns = meta.columns
  if (body.select && body.select.trim() !== '*') {
    const requested = body.select.split(',').map((c) => c.trim()).filter(Boolean)
    for (const column of requested) {
      if (!meta.columns.includes(column)) throw new HttpError(400, `UNKNOWN_COLUMN:${column}`)
    }
    columns = requested
  }

  const where: string[] = []
  const params: unknown[] = []

  for (const filter of body.filters ?? []) {
    if (!meta.columns.includes(filter.column)) throw new HttpError(400, `UNKNOWN_COLUMN:${filter.column}`)
    const op = filter.op ?? 'eq'
    if (op === 'in') {
      const list = Array.isArray(filter.value) ? filter.value : [filter.value]
      if (list.length === 0) {
        where.push('0 = 1')
        continue
      }
      where.push(`"${filter.column}" IN (${list.map(() => '?').join(', ')})`)
      params.push(...list.map(toSqlValue))
      continue
    }
    if (op === 'is') {
      where.push(`"${filter.column}" IS ${filter.value === null ? 'NULL' : 'NOT NULL'}`)
      continue
    }
    const sqlOp = OPERATORS[op]
    if (!sqlOp) throw new HttpError(400, `UNKNOWN_OPERATOR:${op}`)
    where.push(`"${filter.column}" ${sqlOp} ?`)
    params.push(toSqlValue(filter.value))
  }

  // Public reads are always narrowed to published invitations.
  if (isPublicRead) {
    const parentColumn = PUBLIC_TABLES[body.table].parentColumn
    if (parentColumn) {
      where.push(
        `EXISTS (SELECT 1 FROM invitations i WHERE i.id = "${body.table}"."${parentColumn}" AND i.is_published = 1)`
      )
    } else {
      where.push('"is_published" = 1')
    }
  }

  const orderColumn = body.order?.column
  if (orderColumn && !meta.columns.includes(orderColumn)) throw new HttpError(400, `UNKNOWN_COLUMN:${orderColumn}`)
  const direction = body.order?.ascending === false ? 'DESC' : 'ASC'
  const limit = Math.min(Math.max(Number(body.limit) || 500, 1), 1000)

  const sql = `SELECT ${columns.map((c) => `"${c}"`).join(', ')} FROM "${body.table}"
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ${orderColumn ? `ORDER BY "${orderColumn}" ${direction}` : ''}
    LIMIT ${limit}`

  const result = await env.DB.prepare(sql).bind(...params).all<Record<string, unknown>>()
  const rows = (result.results ?? []).map((row) => coerceRow(body.table, row))

  if (body.single) {
    return json({ data: rows[0] ?? null })
  }
  return json({ data: rows })
}

/* ------------------------------------------------------------------ */
/* Helpers for the admin RPC surface                                   */
/* ------------------------------------------------------------------ */

async function invitationIdBySlug(env: Env, slug: string): Promise<string> {
  const row = await env.DB.prepare('SELECT id FROM invitations WHERE slug = ?').bind(slug).first<{ id: string }>()
  if (!row) throw new HttpError(404, 'INVITATION_NOT_FOUND')
  return row.id
}

async function nextSortOrder(env: Env, table: string, invitationId: string, column = 'sort_order'): Promise<number> {
  const row = await env.DB.prepare(`SELECT COALESCE(MAX("${column}"), 0) + 1 AS next FROM "${table}" WHERE invitation_id = ?`)
    .bind(invitationId)
    .first<{ next: number }>()
  return row?.next ?? 1
}

const clamp = (value: string | null | undefined, max: number): string | null => {
  if (value === null || value === undefined) return null
  const trimmed = String(value).trim()
  if (trimmed === '') return null
  return trimmed.slice(0, max)
}

/* ------------------------------------------------------------------ */
/* Public RSVP submission (mirrors the old submit_rsvp RPC)            */
/* ------------------------------------------------------------------ */

async function submitRsvp(env: Env, p: Record<string, unknown>): Promise<Response> {
  const slug = String(p.p_invitation_slug ?? '')
  const invitation = await env.DB.prepare(
    'SELECT id, rsvp_enabled, rsvp_deadline, max_guests_per_rsvp, is_published FROM invitations WHERE slug = ?'
  )
    .bind(slug)
    .first<{ id: string; rsvp_enabled: number; rsvp_deadline: string | null; max_guests_per_rsvp: number; is_published: number }>()

  if (!invitation || !invitation.is_published) throw new HttpError(404, 'INVITATION_NOT_FOUND')
  if (!invitation.rsvp_enabled) throw new HttpError(403, 'RSVP_DISABLED')
  if (invitation.rsvp_deadline && new Date(invitation.rsvp_deadline).getTime() < Date.now()) {
    throw new HttpError(403, 'RSVP_CLOSED')
  }

  const name = String(p.p_full_name ?? '').trim()
  if (!name || name.length > 100) throw new HttpError(400, 'INVALID_NAME')

  const status = String(p.p_attendance_status ?? '')
  if (status !== 'attending' && status !== 'not_attending') throw new HttpError(400, 'INVALID_STATUS')

  const phoneRaw = String(p.p_phone ?? '').trim()
  if (phoneRaw.length > 30) throw new HttpError(400, 'INVALID_PHONE')
  const phone = phoneRaw === '' ? null : phoneRaw

  let guestCount: number | null = null
  if (status === 'attending') {
    const requested = Number(p.p_guest_count)
    guestCount = Number.isFinite(requested) && requested >= 1 ? Math.floor(requested) : 1
    guestCount = Math.min(guestCount, invitation.max_guests_per_rsvp)
  }

  const comingFrom = clamp(p.p_coming_from as string, 120)
  const message = clamp(p.p_message as string, 500)
  const mealChoice = status === 'attending' ? clamp(p.p_meal_choice as string, 40) : null
  const songRequest = clamp(p.p_song_request as string, 160)

  const timestamp = now()
  if (phone) {
    const existing = await env.DB.prepare('SELECT id FROM rsvps WHERE invitation_id = ? AND phone = ?')
      .bind(invitation.id, phone)
      .first<{ id: string }>()
    if (existing) {
      await env.DB.prepare(
        `UPDATE rsvps SET full_name = ?, attendance_status = ?, guest_count = ?, coming_from = ?, message = ?, meal_choice = ?, song_request = ?, updated_at = ?
          WHERE id = ?`
      )
        .bind(name, status, guestCount, comingFrom, message, mealChoice, songRequest, timestamp, existing.id)
        .run()
      const row = await env.DB.prepare('SELECT id, submitted_at FROM rsvps WHERE id = ?').bind(existing.id).first()
      return json({ data: [row] })
    }
  }

  const id = crypto.randomUUID()
  await env.DB.prepare(
    `INSERT INTO rsvps (id, invitation_id, full_name, phone, attendance_status, guest_count, coming_from, message, meal_choice, song_request, submitted_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(id, invitation.id, name, phone, status, guestCount, comingFrom, message, mealChoice, songRequest, timestamp, timestamp)
    .run()

  const row = await env.DB.prepare('SELECT id, submitted_at FROM rsvps WHERE id = ?').bind(id).first()
  return json({ data: [row] })
}

/* ------------------------------------------------------------------ */
/* Admin RPC handlers                                                  */
/* ------------------------------------------------------------------ */

type RpcHandler = (env: Env, p: Record<string, unknown>, user: AdminUser) => Promise<unknown>

const INVITATION_UPDATE_FIELDS: Record<string, (value: unknown) => unknown> = {
  bride_name: (v) => clamp(v as string, 100),
  groom_name: (v) => clamp(v as string, 100),
  invitation_title: (v) => clamp(v as string, 200),
  invitation_message: (v) => clamp(v as string, 1000),
  tagline: (v) => clamp(v as string, 500),
  font_style: (v) => (String(v) === 'serif' ? 'serif' : 'cursive'),
  wedding_date: (v) => clamp(v as string, 20),
  wedding_time: (v) => {
    const value = clamp(v as string, 10)
    if (!value) return null
    return value.length === 5 ? `${value}:00` : value.slice(0, 8)
  },
  timezone: (v) => clamp(v as string, 60) ?? 'UTC',
  venue_name: (v) => clamp(v as string, 200),
  venue_address: (v) => clamp(v as string, 300),
  map_url: (v) => clamp(v as string, 500),
  contact_name: (v) => clamp(v as string, 100),
  contact_phone: (v) => clamp(v as string, 30),
  rsvp_enabled: (v) => (v ? 1 : 0),
  rsvp_deadline: (v) => clamp(v as string, 40),
  max_guests_per_rsvp: (v) => Math.min(Math.max(Number(v) || 5, 1), 20),
  og_image_url: (v) => clamp(v as string, 500),
  is_published: (v) => (v ? 1 : 0)
}

const RPC: Record<string, RpcHandler> = {
  async admin_list_rsvps(env, p) {
    const invitationId = await invitationIdBySlug(env, String(p.p_slug))
    const result = await env.DB.prepare('SELECT * FROM rsvps WHERE invitation_id = ? ORDER BY submitted_at DESC')
      .bind(invitationId)
      .all()
    return result.results ?? []
  },

  async admin_list_wishes(env, p) {
    const invitationId = await invitationIdBySlug(env, String(p.p_slug))
    const result = await env.DB.prepare(
      'SELECT * FROM guest_wishes WHERE invitation_id = ? ORDER BY is_approved ASC, created_at DESC'
    )
      .bind(invitationId)
      .all()
    return result.results ?? []
  },

  async admin_approve_wish(env, p) {
    await env.DB.prepare('UPDATE guest_wishes SET is_approved = 1 WHERE id = ?')
      .bind(String(p.p_wish_id))
      .run()
    return { ok: true }
  },

  async admin_delete_wish(env, p) {
    await env.DB.prepare('DELETE FROM guest_wishes WHERE id = ?')
      .bind(String(p.p_wish_id))
      .run()
    return { ok: true }
  },

  async admin_summary(env, p) {
    const invitationId = await invitationIdBySlug(env, String(p.p_slug))
    const row = await env.DB.prepare(
      `SELECT
         SUM(CASE WHEN attendance_status = 'attending' THEN 1 ELSE 0 END) AS attending_parties,
         SUM(CASE WHEN attendance_status = 'not_attending' THEN 1 ELSE 0 END) AS declined_parties,
         COALESCE(SUM(CASE WHEN attendance_status = 'attending' THEN guest_count ELSE 0 END), 0) AS total_guests
       FROM rsvps WHERE invitation_id = ?`
    )
      .bind(invitationId)
      .first<{ attending_parties: number; declined_parties: number; total_guests: number }>()
    const invitation = await env.DB.prepare('SELECT rsvp_enabled, rsvp_deadline FROM invitations WHERE id = ?')
      .bind(invitationId)
      .first<{ rsvp_enabled: number; rsvp_deadline: string | null }>()
    return {
      attending_parties: row?.attending_parties ?? 0,
      declined_parties: row?.declined_parties ?? 0,
      total_guests: row?.total_guests ?? 0,
      rsvp_enabled: Boolean(invitation?.rsvp_enabled),
      rsvp_deadline: invitation?.rsvp_deadline ?? null
    }
  },

  async admin_delete_rsvp(env, p) {
    await env.DB.prepare('DELETE FROM rsvps WHERE id = ?').bind(String(p.p_rsvp_id)).run()
    return { ok: true }
  },

  async admin_update_invitation(env, p) {
    const invitationId = await invitationIdBySlug(env, String(p.p_slug))
    const updates = (p.p_updates ?? {}) as Record<string, unknown>
    const sets: string[] = []
    const params: unknown[] = []
    for (const [key, rawValue] of Object.entries(updates)) {
      const transform = INVITATION_UPDATE_FIELDS[key]
      if (!transform) throw new HttpError(400, `FIELD_NOT_ALLOWED:${key}`)
      sets.push(`"${key}" = ?`)
      params.push(toSqlValue(transform(rawValue)))
    }
    if (sets.length > 0) {
      // Required NOT NULL string columns keep their previous value when blanked.
      const protectedColumns = ['bride_name', 'groom_name', 'wedding_date']
      for (const column of protectedColumns) {
        const index = sets.findIndex((s) => s.startsWith(`"${column}"`))
        if (index !== -1 && (params[index] === null || params[index] === '')) {
          sets.splice(index, 1)
          params.splice(index, 1)
        }
      }
      sets.push('"updated_at" = ?')
      params.push(now())
      params.push(invitationId)
      await env.DB.prepare(`UPDATE invitations SET ${sets.join(', ')} WHERE id = ?`).bind(...params).run()
    }
    const row = await env.DB.prepare('SELECT * FROM invitations WHERE id = ?').bind(invitationId).first<Record<string, unknown>>()
    return { ok: true, invitation: row ? coerceRow('invitations', row) : null }
  },

  async admin_list_sections(env, p) {
    const invitationId = await invitationIdBySlug(env, String(p.p_slug))
    const result = await env.DB.prepare(
      'SELECT section_key, is_enabled, sort_order FROM invitation_sections WHERE invitation_id = ? ORDER BY sort_order ASC'
    )
      .bind(invitationId)
      .all()
    return (result.results ?? []).map((row) => coerceRow('invitation_sections', row as Record<string, unknown>))
  },

  async admin_list_gallery(env, p) {
    const invitationId = await invitationIdBySlug(env, String(p.p_slug))
    const result = await env.DB.prepare(
      'SELECT id, storage_path, image_url, alt_text, title, content_type, sort_order FROM gallery_items WHERE invitation_id = ? ORDER BY sort_order ASC'
    )
      .bind(invitationId)
      .all()
    return result.results ?? []
  },

  async admin_update_section(env, p) {
    const invitationId = await invitationIdBySlug(env, String(p.p_slug))
    const sectionKey = String(p.p_section_key)
    const enabled = p.p_is_enabled ? 1 : 0
    const existing = await env.DB.prepare('SELECT id, sort_order FROM invitation_sections WHERE invitation_id = ? AND section_key = ?')
      .bind(invitationId, sectionKey)
      .first<{ id: string; sort_order: number }>()
    if (existing) {
      await env.DB.prepare('UPDATE invitation_sections SET is_enabled = ? WHERE id = ?').bind(enabled, existing.id).run()
      if (p.p_sort_order !== null && p.p_sort_order !== undefined) {
        await env.DB.prepare('UPDATE invitation_sections SET sort_order = ? WHERE id = ?')
          .bind(Number(p.p_sort_order), existing.id)
          .run()
      }
    } else {
      const sortOrder = p.p_sort_order !== null && p.p_sort_order !== undefined
        ? Number(p.p_sort_order)
        : await nextSortOrder(env, 'invitation_sections', invitationId)
      await env.DB.prepare(
        'INSERT INTO invitation_sections (id, invitation_id, section_key, is_enabled, sort_order) VALUES (?, ?, ?, ?, ?)'
      )
        .bind(crypto.randomUUID(), invitationId, sectionKey, enabled, sortOrder)
        .run()
    }
    return { ok: true }
  },

  async admin_add_gallery_item(env, p) {
    const invitationId = await invitationIdBySlug(env, String(p.p_slug))
    const sortOrder = Number(p.p_sort_order) || (await nextSortOrder(env, 'gallery_items', invitationId))
    const id = crypto.randomUUID()
    await env.DB.prepare(
      'INSERT INTO gallery_items (id, invitation_id, storage_path, image_url, alt_text, title, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
      .bind(id, invitationId, String(p.p_image_url ?? ''), String(p.p_image_url ?? ''), clamp(p.p_alt_text as string, 200), clamp(p.p_title as string, 120), sortOrder)
      .run()
    return { ok: true, id }
  },

  async admin_add_uploaded_gallery_item(env, p) {
    const invitationId = await invitationIdBySlug(env, String(p.p_slug))
    const sortOrder = Number(p.p_sort_order) || (await nextSortOrder(env, 'gallery_items', invitationId))
    const id = crypto.randomUUID()
    await env.DB.prepare(
      `INSERT INTO gallery_items (id, invitation_id, storage_path, image_url, alt_text, title, content_type, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        id,
        invitationId,
        String(p.p_storage_path ?? ''),
        String(p.p_image_url ?? ''),
        clamp(p.p_alt_text as string, 200),
        clamp(p.p_title as string, 120),
        clamp(p.p_content_type as string, 100),
        sortOrder
      )
      .run()
    return { ok: true, id }
  },

  async admin_delete_gallery_item(env, p) {
    const id = String(p.p_item_id)
    const row = await env.DB.prepare('SELECT storage_path FROM gallery_items WHERE id = ?').bind(id).first<{ storage_path: string }>()
    await env.DB.prepare('DELETE FROM gallery_items WHERE id = ?').bind(id).run()
    if (row?.storage_path) {
      try {
        await env.MEDIA_KV.delete(row.storage_path)
      } catch {
        /* media may be an external URL — ignore */
      }
    }
    return { ok: true }
  },

  async admin_update_gallery_sort(env, p) {
    await env.DB.prepare('UPDATE gallery_items SET sort_order = ? WHERE id = ?')
      .bind(Number(p.p_sort_order) || 0, String(p.p_item_id))
      .run()
    return { ok: true }
  },

  async admin_update_gallery_title(env, p) {
    await env.DB.prepare('UPDATE gallery_items SET title = ? WHERE id = ?')
      .bind(clamp(p.p_title as string, 120), String(p.p_item_id))
      .run()
    return { ok: true }
  },

  async admin_list_wedding_events(env, p) {
    const invitationId = await invitationIdBySlug(env, String(p.p_slug))
    const result = await env.DB.prepare('SELECT * FROM wedding_events WHERE invitation_id = ? ORDER BY sort_order ASC, event_date ASC')
      .bind(invitationId)
      .all()
    return result.results ?? []
  },

  async admin_save_wedding_event(env, p) {
    const invitationId = await invitationIdBySlug(env, String(p.p_slug))
    const payload = (p.p_payload ?? {}) as Record<string, unknown>
    const fields = ['title', 'description', 'event_date', 'event_time', 'timezone', 'venue_name', 'venue_address', 'map_url', 'dress_code']
    const values = fields.map((field) => {
      if (field === 'title') return clamp(payload.title as string, 200)
      if (field === 'timezone') return clamp(payload.timezone as string, 60) ?? 'UTC'
      if (field === 'map_url') return clamp(payload.map_url as string, 500)
      if (field === 'description') return clamp(payload.description as string, 1000)
      return clamp(payload[field] as string, 300)
    })
    if (!values[0]) throw new HttpError(400, 'TITLE_REQUIRED')
    const eventId = p.p_event_id ? String(p.p_event_id) : null
    if (eventId) {
      await env.DB.prepare(
        `UPDATE wedding_events SET title = ?, description = ?, event_date = ?, event_time = ?, timezone = ?,
           venue_name = ?, venue_address = ?, map_url = ?, dress_code = ? WHERE id = ?`
      )
        .bind(...values, eventId)
        .run()
      return { ok: true, id: eventId }
    }
    const id = crypto.randomUUID()
    const sortOrder = Number(payload.sort_order) || (await nextSortOrder(env, 'wedding_events', invitationId))
    await env.DB.prepare(
      `INSERT INTO wedding_events (id, invitation_id, title, description, event_date, event_time, timezone, venue_name, venue_address, map_url, dress_code, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(id, invitationId, ...values, sortOrder)
      .run()
    return { ok: true, id }
  },

  async admin_delete_wedding_event(env, p) {
    await env.DB.prepare('DELETE FROM wedding_events WHERE id = ?').bind(String(p.p_event_id)).run()
    return { ok: true }
  },

  async admin_list_registry_items(env, p) {
    const invitationId = await invitationIdBySlug(env, String(p.p_slug))
    const result = await env.DB.prepare('SELECT * FROM registry_items WHERE invitation_id = ? ORDER BY sort_order ASC')
      .bind(invitationId)
      .all()
    return result.results ?? []
  },

  async admin_save_registry_item(env, p) {
    const invitationId = await invitationIdBySlug(env, String(p.p_slug))
    const payload = (p.p_payload ?? {}) as Record<string, unknown>
    const title = clamp(payload.title as string, 200)
    const url = clamp(payload.url as string, 500)
    if (!title) throw new HttpError(400, 'TITLE_REQUIRED')
    if (!url) throw new HttpError(400, 'URL_REQUIRED')
    const description = clamp(payload.description as string, 1000)
    const buttonLabel = clamp(payload.button_label as string, 60) ?? 'View'
    const imageUrl = clamp(payload.image_url as string, 500)
    const itemId = p.p_item_id ? String(p.p_item_id) : null
    if (itemId) {
      await env.DB.prepare(
        'UPDATE registry_items SET title = ?, description = ?, url = ?, button_label = ?, image_url = ? WHERE id = ?'
      )
        .bind(title, description, url, buttonLabel, imageUrl, itemId)
        .run()
      return { ok: true, id: itemId }
    }
    const id = crypto.randomUUID()
    const sortOrder = Number(payload.sort_order) || (await nextSortOrder(env, 'registry_items', invitationId))
    await env.DB.prepare(
      `INSERT INTO registry_items (id, invitation_id, title, description, url, button_label, image_url, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(id, invitationId, title, description, url, buttonLabel, imageUrl, sortOrder)
      .run()
    return { ok: true, id }
  },

  async admin_delete_registry_item(env, p) {
    await env.DB.prepare('DELETE FROM registry_items WHERE id = ?').bind(String(p.p_item_id)).run()
    return { ok: true }
  },

  async admin_list_page_settings(env, p) {
    const invitationId = await invitationIdBySlug(env, String(p.p_slug))
    const result = await env.DB.prepare('SELECT * FROM page_settings WHERE invitation_id = ? ORDER BY sort_order ASC')
      .bind(invitationId)
      .all()
    return (result.results ?? []).map((row) => coerceRow('page_settings', row as Record<string, unknown>))
  },

  async admin_save_page_settings(env, p) {
    const invitationId = await invitationIdBySlug(env, String(p.p_slug))
    const pageType = String(p.p_page_type)
    const values = [
      clamp(p.p_button_label as string, 60),
      clamp(p.p_page_title as string, 200),
      clamp(p.p_page_subtitle as string, 300),
      p.p_is_enabled ? 1 : 0,
      Number(p.p_sort_order) || 0
    ]
    const existing = await env.DB.prepare('SELECT id FROM page_settings WHERE invitation_id = ? AND page_type = ?')
      .bind(invitationId, pageType)
      .first<{ id: string }>()
    if (existing) {
      await env.DB.prepare(
        `UPDATE page_settings SET button_label = ?, page_title = ?, page_subtitle = ?, is_enabled = ?, sort_order = ?, updated_at = ? WHERE id = ?`
      )
        .bind(...values, now(), existing.id)
        .run()
    } else {
      await env.DB.prepare(
        `INSERT INTO page_settings (id, invitation_id, page_type, button_label, page_title, page_subtitle, is_enabled, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(crypto.randomUUID(), invitationId, pageType, ...values)
        .run()
    }
    return { ok: true }
  },

  async admin_list_page_items(env, p) {
    const invitationId = await invitationIdBySlug(env, String(p.p_slug))
    const result = await env.DB.prepare(
      'SELECT * FROM page_items WHERE invitation_id = ? AND page_type = ? ORDER BY sort_order ASC'
    )
      .bind(invitationId, String(p.p_page_type))
      .all()
    return result.results ?? []
  },

  async admin_save_page_item(env, p) {
    const invitationId = await invitationIdBySlug(env, String(p.p_slug))
    const label = clamp(p.p_label as string, 120)
    const value = clamp(p.p_value as string, 500)
    if (!label || !value) throw new HttpError(400, 'LABEL_AND_VALUE_REQUIRED')
    const itemId = p.p_item_id ? String(p.p_item_id) : null
    if (itemId) {
      await env.DB.prepare('UPDATE page_items SET label = ?, value = ?, updated_at = ? WHERE id = ?')
        .bind(label, value, now(), itemId)
        .run()
      return { ok: true, id: itemId }
    }
    const sortOrder = Number(p.p_sort_order) || (await nextSortOrder(env, 'page_items', invitationId))
    const id = crypto.randomUUID()
    await env.DB.prepare(
      'INSERT INTO page_items (id, invitation_id, page_type, label, value, sort_order) VALUES (?, ?, ?, ?, ?, ?)'
    )
      .bind(id, invitationId, String(p.p_page_type), label, value, sortOrder)
      .run()
    return { ok: true, id }
  },

  async admin_delete_page_item(env, p) {
    await env.DB.prepare('DELETE FROM page_items WHERE id = ?').bind(String(p.p_item_id)).run()
    return { ok: true }
  },

  async admin_list_faq_items(env, p) {
    const invitationId = await invitationIdBySlug(env, String(p.p_slug))
    const result = await env.DB.prepare('SELECT * FROM faq_items WHERE invitation_id = ? ORDER BY sort_order ASC')
      .bind(invitationId)
      .all()
    return result.results ?? []
  },

  async admin_save_faq_item(env, p) {
    const invitationId = await invitationIdBySlug(env, String(p.p_slug))
    const question = clamp(p.p_question as string, 300)
    const answer = clamp(p.p_answer as string, 2000)
    if (!question || !answer) throw new HttpError(400, 'QUESTION_AND_ANSWER_REQUIRED')
    const itemId = p.p_item_id ? String(p.p_item_id) : null
    if (itemId) {
      await env.DB.prepare('UPDATE faq_items SET question = ?, answer = ?, updated_at = ? WHERE id = ?')
        .bind(question, answer, now(), itemId)
        .run()
      return { ok: true, id: itemId }
    }
    const sortOrder = Number(p.p_sort_order) || (await nextSortOrder(env, 'faq_items', invitationId))
    const id = crypto.randomUUID()
    await env.DB.prepare('INSERT INTO faq_items (id, invitation_id, question, answer, sort_order) VALUES (?, ?, ?, ?, ?)')
      .bind(id, invitationId, question, answer, sortOrder)
      .run()
    return { ok: true, id }
  },

  async admin_delete_faq_item(env, p) {
    await env.DB.prepare('DELETE FROM faq_items WHERE id = ?').bind(String(p.p_item_id)).run()
    return { ok: true }
  },

  async admin_overview(env, p) {
    const invitationId = await invitationIdBySlug(env, String(p.p_slug))
    const counts = await env.DB.prepare(
      `SELECT
        (SELECT COUNT(*) FROM gallery_items WHERE invitation_id = ?1) AS gallery,
        (SELECT COUNT(*) FROM wedding_events WHERE invitation_id = ?1) AS events,
        (SELECT COUNT(*) FROM registry_items WHERE invitation_id = ?1) AS registry,
        (SELECT COUNT(*) FROM faq_items WHERE invitation_id = ?1) AS faq,
        (SELECT COUNT(*) FROM page_items WHERE invitation_id = ?1) AS page_items`
    )
      .bind(invitationId)
      .first<Record<string, number>>()
    const rsvp = await env.DB.prepare(
      `SELECT COUNT(*) AS responses,
              SUM(CASE WHEN attendance_status = 'attending' THEN 1 ELSE 0 END) AS attending_parties,
              COALESCE(SUM(CASE WHEN attendance_status = 'attending' THEN guest_count ELSE 0 END), 0) AS total_guests
         FROM rsvps WHERE invitation_id = ?`
    )
      .bind(invitationId)
      .first<Record<string, number>>()
    const recent = await env.DB.prepare(
      'SELECT full_name, attendance_status, guest_count, submitted_at FROM rsvps WHERE invitation_id = ? ORDER BY submitted_at DESC LIMIT 5'
    )
      .bind(invitationId)
      .all()
    return {
      gallery: counts?.gallery ?? 0,
      events: counts?.events ?? 0,
      registry: counts?.registry ?? 0,
      faq: counts?.faq ?? 0,
      page_items: counts?.page_items ?? 0,
      responses: rsvp?.responses ?? 0,
      attending_parties: rsvp?.attending_parties ?? 0,
      total_guests: rsvp?.total_guests ?? 0,
      recent: recent.results ?? []
    }
  }
}

/* ------------------------------------------------------------------ */
/* Auth endpoints                                                      */
/* ------------------------------------------------------------------ */

const MIN_PASSWORD_LENGTH = 10

async function handleLogin(request: Request, env: Env): Promise<Response> {
  const body = (await request.json().catch(() => ({}))) as { username?: string; password?: string }
  const username = String(body.username ?? '').trim()
  const password = String(body.password ?? '')
  if (!username || !password) throw new HttpError(400, 'MISSING_CREDENTIALS')

  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown'
  const throttleKeys = [`user:${username.toLowerCase()}`, `ip:${ip}`]
  await assertNotLocked(env, throttleKeys)

  const user = await env.DB.prepare('SELECT id, username, display_name, is_owner, password_hash FROM admin_users WHERE username = ?')
    .bind(username)
    .first<AdminUser & { password_hash: string }>()

  if (!user || !(await verifyPassword(password, user.password_hash))) {
    await recordFailure(env, throttleKeys)
    throw new HttpError(401, 'INVALID_CREDENTIALS')
  }

  await clearFailures(env, throttleKeys)
  await env.DB.prepare('UPDATE admin_users SET last_login_at = ? WHERE id = ?').bind(now(), user.id).run()
  const session = await createSession(env, user.id)
  return json(
    { user: { username: user.username, display_name: user.display_name, is_owner: Boolean(user.is_owner) } },
    200,
    { 'set-cookie': session.cookie }
  )
}

async function handleChangePassword(request: Request, env: Env, user: AdminUser): Promise<Response> {
  const body = (await request.json().catch(() => ({}))) as { current_password?: string; new_password?: string }
  const current = String(body.current_password ?? '')
  const next = String(body.new_password ?? '')
  if (next.length < MIN_PASSWORD_LENGTH) throw new HttpError(400, 'PASSWORD_TOO_SHORT')

  const row = await env.DB.prepare('SELECT password_hash FROM admin_users WHERE id = ?').bind(user.id).first<{ password_hash: string }>()
  if (!row || !(await verifyPassword(current, row.password_hash))) throw new HttpError(403, 'INVALID_CURRENT_PASSWORD')

  await env.DB.prepare('UPDATE admin_users SET password_hash = ? WHERE id = ?').bind(await hashPassword(next), user.id).run()
  // Sign out every other device.
  const sessionId = readCookie(request, SESSION_COOKIE)
  await env.DB.prepare('DELETE FROM admin_sessions WHERE user_id = ? AND id <> ?').bind(user.id, sessionId ?? '').run()
  return json({ ok: true })
}

async function handleCreateUser(request: Request, env: Env, user: AdminUser): Promise<Response> {
  if (!user.is_owner) throw new HttpError(403, 'OWNER_ONLY')
  const body = (await request.json().catch(() => ({}))) as { username?: string; password?: string; display_name?: string }
  const username = String(body.username ?? '').trim()
  const password = String(body.password ?? '')
  if (!/^[a-zA-Z0-9._-]{3,40}$/.test(username)) throw new HttpError(400, 'INVALID_USERNAME')
  if (password.length < MIN_PASSWORD_LENGTH) throw new HttpError(400, 'PASSWORD_TOO_SHORT')
  const existing = await env.DB.prepare('SELECT id FROM admin_users WHERE username = ?').bind(username).first()
  if (existing) throw new HttpError(409, 'USERNAME_TAKEN')
  const id = crypto.randomUUID()
  await env.DB.prepare('INSERT INTO admin_users (id, username, password_hash, display_name, is_owner) VALUES (?, ?, ?, ?, 0)')
    .bind(id, username, await hashPassword(password), clamp(body.display_name, 80))
    .run()
  return json({ ok: true, id })
}

async function handleDeleteUser(env: Env, user: AdminUser, targetId: string): Promise<Response> {
  if (!user.is_owner) throw new HttpError(403, 'OWNER_ONLY')
  if (targetId === user.id) throw new HttpError(400, 'CANNOT_DELETE_SELF')
  const rows = await env.DB.prepare('SELECT COUNT(*) AS total FROM admin_users').first<{ total: number }>()
  if ((rows?.total ?? 0) <= 1) throw new HttpError(400, 'LAST_USER')
  await env.DB.prepare('DELETE FROM admin_users WHERE id = ?').bind(targetId).run()
  return json({ ok: true })
}

/* ------------------------------------------------------------------ */
/* Media                                                               */
/* ------------------------------------------------------------------ */

const ALLOWED_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/bmp', 'image/svg+xml',
  'video/mp4', 'video/webm', 'video/quicktime'
])
const MAX_UPLOAD_BYTES = 24 * 1024 * 1024

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
  'image/bmp': 'bmp', 'image/svg+xml': 'svg', 'video/mp4': 'mp4', 'video/webm': 'webm',
  'video/quicktime': 'mov'
}

async function handleUpload(request: Request, env: Env): Promise<Response> {
  const form = await request.formData()
  const file = form.get('file')
  const slug = String(form.get('slug') ?? 'invitation')
  if (!(file instanceof File)) throw new HttpError(400, 'FILE_REQUIRED')
  if (!ALLOWED_TYPES.has(file.type)) throw new HttpError(415, 'UNSUPPORTED_TYPE')
  if (file.size > MAX_UPLOAD_BYTES) throw new HttpError(413, 'FILE_TOO_LARGE')

  const extension = EXTENSIONS[file.type] ?? 'bin'
  const key = `${slug.replace(/[^a-z0-9-]/gi, '')}/${Date.now()}-${crypto.randomUUID().slice(0, 8)}.${extension}`
  await env.MEDIA_KV.put(key, await file.arrayBuffer(), {
    metadata: { contentType: file.type }
  })
  return json({ path: key, publicUrl: `/media/${key}`, contentType: file.type })
}

async function handleMedia(env: Env, key: string): Promise<Response> {
  const hit = await env.MEDIA_KV.getWithMetadata<{ contentType?: string }>(key, { type: 'arrayBuffer' })
  if (!hit.value) return new Response('Not found', { status: 404 })
  const headers = new Headers()
  headers.set('content-type', hit.metadata?.contentType ?? 'application/octet-stream')
  headers.set('cache-control', 'public, max-age=31536000, immutable')
  return new Response(hit.value, { headers })
}

const CONTENT_TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg',
  jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', ico: 'image/x-icon', txt: 'text/plain; charset=utf-8',
  woff: 'font/woff', woff2: 'font/woff2', mp4: 'video/mp4', webm: 'video/webm', pdf: 'application/pdf'
}

/** Static site: prefer the real assets binding, fall back to a KV mirror. */
async function serveStatic(request: Request, env: Env): Promise<Response> {
  if (env.ASSETS) return env.ASSETS.fetch(request)
  if (!env.ASSETS_KV) return new Response('Not found', { status: 404 })

  const url = new URL(request.url)
  const key = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html'
  let body = await env.ASSETS_KV.get(key, { type: 'arrayBuffer' })
  let resolved = key
  if (!body) {
    body = await env.ASSETS_KV.get('index.html', { type: 'arrayBuffer' })
    resolved = 'index.html'
  }
  if (!body) return new Response('Not found', { status: 404 })
  const ext = resolved.split('.').pop()?.toLowerCase() ?? ''
  const immutable = /^assets\//.test(resolved)
  return new Response(body, {
    headers: {
      'content-type': CONTENT_TYPES[ext] ?? 'application/octet-stream',
      'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=0, must-revalidate'
    }
  })
}


/* ------------------------------------------------------------------ */
/* Guest wishes                                                        */
/* ------------------------------------------------------------------ */

async function handleWishSubmit(request: Request, env: Env): Promise<Response> {
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const slug = String(body.slug ?? '')
  const invitation = await env.DB.prepare('SELECT id FROM invitations WHERE slug = ? AND is_published = 1')
    .bind(slug)
    .first<{ id: string }>()
  if (!invitation) throw new HttpError(404, 'INVITATION_NOT_FOUND')

  const name = String(body.name ?? '').trim().slice(0, 80)
  const message = String(body.message ?? '').trim().slice(0, 600)
  if (!name) throw new HttpError(400, 'INVALID_NAME')
  if (message.length < 2) throw new HttpError(400, 'INVALID_MESSAGE')

  await env.DB.prepare(
    'INSERT INTO guest_wishes (id, invitation_id, guest_name, message, is_approved, created_at) VALUES (?, ?, ?, ?, 0, ?)'
  )
    .bind(crypto.randomUUID(), invitation.id, name, message, now())
    .run()
  return json({ ok: true, pending: true })
}

async function handleWishList(env: Env, slug: string): Promise<Response> {
  const rows = await env.DB.prepare(
    `SELECT w.id, w.guest_name, w.message, w.created_at
       FROM guest_wishes w
       JOIN invitations i ON i.id = w.invitation_id
      WHERE i.slug = ? AND w.is_approved = 1
      ORDER BY w.created_at DESC
      LIMIT 100`
  )
    .bind(slug)
    .all()
  return json({ data: rows.results ?? [] })
}

/* ------------------------------------------------------------------ */
/* Router                                                              */
/* ------------------------------------------------------------------ */

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    const path = url.pathname
    const method = request.method

    try {
      if (!path.startsWith('/api/') && !path.startsWith('/media/')) {
        return await serveStatic(request, env)
      }

      /* ---- public media ---- */
      if (path.startsWith('/media/') && method === 'GET') {
        return await handleMedia(env, decodeURIComponent(path.slice('/media/'.length)))
      }

      /* ---- auth ---- */
      if (path === '/api/auth/login' && method === 'POST') return await handleLogin(request, env)

      if (path === '/api/auth/logout' && method === 'POST') {
        const sessionId = readCookie(request, SESSION_COOKIE)
        if (sessionId) await env.DB.prepare('DELETE FROM admin_sessions WHERE id = ?').bind(sessionId).run()
        return json({ ok: true }, 200, { 'set-cookie': sessionCookie('', 0) })
      }

      if (path === '/api/auth/me' && method === 'GET') {
        const user = await currentUser(request, env)
        return json({ user: user ? { username: user.username, display_name: user.display_name, is_owner: Boolean(user.is_owner) } : null })
      }

      if (path === '/api/auth/password' && method === 'POST') {
        const user = await requireUser(request, env)
        return await handleChangePassword(request, env, user)
      }

      if (path === '/api/auth/users' && method === 'GET') {
        const user = await requireUser(request, env)
        if (!user.is_owner) throw new HttpError(403, 'OWNER_ONLY')
        const result = await env.DB.prepare('SELECT id, username, display_name, is_owner, last_login_at, created_at FROM admin_users ORDER BY created_at ASC').all()
        return json({ data: result.results ?? [] })
      }

      if (path === '/api/auth/users' && method === 'POST') {
        const user = await requireUser(request, env)
        return await handleCreateUser(request, env, user)
      }

      if (path.startsWith('/api/auth/users/') && method === 'DELETE') {
        const user = await requireUser(request, env)
        return await handleDeleteUser(env, user, path.slice('/api/auth/users/'.length))
      }

      /* ---- public reads ---- */
      if (path === '/api/query' && method === 'POST') {
        const user = await currentUser(request, env)
        const body = (await request.json()) as QueryBody
        return await handleQuery(env, user, body)
      }

      /* ---- guest wishes ---- */
      if (path === '/api/wishes' && method === 'GET') {
        return await handleWishList(env, url.searchParams.get('slug') ?? '')
      }

      if (path === '/api/wishes' && method === 'POST') {
        return await handleWishSubmit(request, env)
      }

      /* ---- public RSVP ---- */
      if (path === '/api/rsvp' && method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
        return await submitRsvp(env, body)
      }

      /* ---- admin RPC + uploads ---- */
      if (path === '/api/upload' && method === 'POST') {
        await requireUser(request, env)
        return await handleUpload(request, env)
      }

      if (path.startsWith('/api/rpc/') && method === 'POST') {
        const name = path.slice('/api/rpc/'.length)
        if (name === 'submit_rsvp') {
          const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
          return await submitRsvp(env, body)
        }
        const handler = RPC[name]
        if (!handler) throw new HttpError(404, 'UNKNOWN_RPC')
        const user = await requireUser(request, env)
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
        const data = await handler(env, body, user)
        return json({ data })
      }

      if (path === '/api/health') return json({ ok: true, time: now() })

      return json({ error: 'NOT_FOUND' }, 404)
    } catch (err) {
      return errorResponse(err)
    }
  }
} satisfies ExportedHandler<Env>
