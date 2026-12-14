/**
 * Cloudflare API client.
 *
 * The app talks to the Worker in `worker/index.ts` — no Supabase any more.
 * Two layers live here:
 *   1. `api`  — the real, typed client used by the admin UI.
 *   2. `db`   — a tiny Supabase-compatible shim (`.from().select().eq()` +
 *               `.rpc()`) so the existing read paths and gallery keep working
 *               unchanged while every call goes to Cloudflare.
 */

const BASE = '/api'

export interface ApiResult<T> {
  data: T | null
  error: { message: string } | null
}

async function request<T>(path: string, init: RequestInit = {}): Promise<ApiResult<T>> {
  try {
    const response = await fetch(`${BASE}${path}`, {
      credentials: 'same-origin',
      headers: init.body ? { 'content-type': 'application/json', ...(init.headers ?? {}) } : init.headers,
      ...init
    })
    const payload = await response.json().catch(() => null)
    if (!response.ok) {
      const message = (payload && typeof payload === 'object' && 'error' in payload ? String((payload as { error: unknown }).error) : null) ?? `HTTP_${response.status}`
      return { data: null, error: { message } }
    }
    return { data: (payload as { data?: T })?.data ?? (payload as T) ?? null, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : 'NETWORK_ERROR' } }
  }
}

/* ------------------------------------------------------------------ */
/* Auth                                                               */
/* ------------------------------------------------------------------ */

export interface SessionUser {
  username: string
  display_name: string | null
  is_owner: boolean
}

export const auth = {
  async login(username: string, password: string): Promise<ApiResult<{ user: SessionUser }>> {
    return request<{ user: SessionUser }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password })
    })
  },
  async logout(): Promise<ApiResult<{ ok: boolean }>> {
    return request('/auth/logout', { method: 'POST', body: '{}' })
  },
  async me(): Promise<ApiResult<{ user: SessionUser | null }>> {
    return request<{ user: SessionUser | null }>('/auth/me')
  },
  async changePassword(currentPassword: string, newPassword: string): Promise<ApiResult<{ ok: boolean }>> {
    return request('/auth/password', {
      method: 'POST',
      body: JSON.stringify({ current_password: currentPassword, new_password: newPassword })
    })
  },
  async listUsers(): Promise<ApiResult<Array<{ id: string; username: string; display_name: string | null; is_owner: number; last_login_at: string | null }>>> {
    return request('/auth/users')
  },
  async createUser(username: string, password: string, displayName?: string): Promise<ApiResult<{ ok: boolean }>> {
    return request('/auth/users', {
      method: 'POST',
      body: JSON.stringify({ username, password, display_name: displayName })
    })
  },
  async deleteUser(id: string): Promise<ApiResult<{ ok: boolean }>> {
    return request(`/auth/users/${id}`, { method: 'DELETE' })
  }
}

/* ------------------------------------------------------------------ */
/* Files                                                              */
/* ------------------------------------------------------------------ */

export async function uploadMedia(file: File, slug: string): Promise<ApiResult<{ path: string; publicUrl: string; contentType: string }>> {
  const form = new FormData()
  form.append('file', file)
  form.append('slug', slug)
  try {
    const response = await fetch(`${BASE}/upload`, { method: 'POST', body: form, credentials: 'same-origin' })
    const payload = await response.json().catch(() => null)
    if (!response.ok) {
      return { data: null, error: { message: String((payload as { error?: string })?.error ?? `HTTP_${response.status}`) } }
    }
    return { data: payload as { path: string; publicUrl: string; contentType: string }, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : 'NETWORK_ERROR' } }
  }
}

export function mediaUrl(path: string | null | undefined): string {
  if (!path) return ''
  if (/^https?:\/\//i.test(path)) return path
  return `/media/${path}`
}

/* ------------------------------------------------------------------ */
/* Supabase-compatible shim                                           */
/* ------------------------------------------------------------------ */

type Filter = { column: string; op: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'in'; value: unknown }

class QueryBuilder<T = any> implements PromiseLike<ApiResult<T[]>> {
  private filters: Filter[] = []
  private orderBy: { column: string; ascending: boolean } | null = null
  private limitValue: number | null = null
  private single = false

  constructor(private table: string, private columns = '*') {}

  select(columns: string): this {
    this.columns = columns
    return this
  }

  eq(column: string, value: unknown): this {
    this.filters.push({ column, op: 'eq', value })
    return this
  }

  neq(column: string, value: unknown): this {
    this.filters.push({ column, op: 'neq', value })
    return this
  }

  order(column: string, options?: { ascending?: boolean }): this {
    this.orderBy = { column, ascending: options?.ascending !== false }
    return this
  }

  limit(count: number): this {
    this.limitValue = count
    return this
  }

  maybeSingle<U = T>(): Promise<ApiResult<U | null>> {
    this.single = true
    return this.runSingle<U>()
  }

  private body() {
    return JSON.stringify({
      table: this.table,
      select: this.columns,
      filters: this.filters,
      order: this.orderBy,
      limit: this.limitValue ?? undefined,
      single: this.single
    })
  }

  private async execute(): Promise<ApiResult<T[]>> {
    return request<T[]>('/query', { method: 'POST', body: this.body() })
  }

  private async runSingle<U>(): Promise<ApiResult<U | null>> {
    return request<U | null>('/query', { method: 'POST', body: this.body() })
  }

  then<R1 = ApiResult<T[]>, R2 = never>(
    onfulfilled?: ((value: ApiResult<T[]>) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null
  ): PromiseLike<R1 | R2> {
    return this.execute().then(onfulfilled, onrejected)
  }
}

export const db = {
  from<T = any>(table: string) {
    return new QueryBuilder<T>(table)
  },
  async rpc<T = unknown>(name: string, params: Record<string, unknown> = {}): Promise<ApiResult<T>> {
    const path = name === 'submit_rsvp' ? '/rsvp' : `/rpc/${name}`
    return request<T>(path, { method: 'POST', body: JSON.stringify(params) })
  },
  storage: {
    from() {
      return {
        getPublicUrl(path: string) {
          return { data: { publicUrl: mediaUrl(path) } }
        }
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* Typed admin helpers                                                */
/* ------------------------------------------------------------------ */

export const api = {
  auth,
  uploadMedia,
  mediaUrl,
  db,
  /** Calls an admin RPC and unwraps `data`. */
  async rpc<T = unknown>(name: string, params: Record<string, unknown> = {}): Promise<ApiResult<T>> {
    return db.rpc<T>(name, params)
  },
  async overview(slug: string): Promise<ApiResult<Record<string, unknown>>> {
    return db.rpc('admin_overview', { p_slug: slug })
  }
}
