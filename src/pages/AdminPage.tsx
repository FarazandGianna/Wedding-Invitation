import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, auth, mediaUrl, uploadMedia, type SessionUser } from '../lib/api'
import BrandQr, { downloadQr } from '../components/BrandQr'
import type {
  AdminFaqItem,
  AdminPageItem,
  AdminRegistryItem,
  AdminRsvpRow,
  AdminSummary,
  AdminWeddingEvent,
  Invitation,
  PageSettings,
  SectionKey
} from '../types/invitation'

/* ================================================================== */
/* Navigation model — everything grouped by what it edits             */
/* ================================================================== */

type TabKey =
  | 'dashboard'
  | 'invitation'
  | 'sections'
  | 'pages'
  | 'details-items'
  | 'venue-items'
  | 'faq'
  | 'gallery'
  | 'guests'
  | 'wishes'
  | 'share'
  | 'events'
  | 'registry'
  | 'access'

const NAV: { group: string; items: { key: TabKey; label: string }[] }[] = [
  { group: 'Overview', items: [{ key: 'dashboard', label: 'Dashboard' }] },
  {
    group: 'Invitation content',
    items: [
      { key: 'invitation', label: 'Couple & event details' },
      { key: 'sections', label: 'Sections on the page' },
      { key: 'pages', label: 'Page titles & buttons' },
      { key: 'details-items', label: 'Details page items' },
      { key: 'venue-items', label: 'Venue page items' },
      { key: 'faq', label: 'FAQ' }
    ]
  },
  { group: 'Photos', items: [{ key: 'gallery', label: 'Gallery' }] },
  {
    group: 'Guests',
    items: [
      { key: 'guests', label: 'RSVP list' },
      { key: 'wishes', label: 'Guest book' },
      { key: 'share', label: 'Share & QR code' }
    ]
  },
  {
    group: 'Extras',
    items: [
      { key: 'events', label: 'Events / itinerary' },
      { key: 'registry', label: 'Gift registry' }
    ]
  },
  { group: 'Settings', items: [{ key: 'access', label: 'Access & security' }] }
]

const SECTION_LABELS: Record<SectionKey, string> = {
  hero: 'Hero — names and date',
  couple: 'Couple introduction',
  message: 'Couple message',
  countdown: 'Countdown',
  details: 'Details (when / contact)',
  venue: 'Venue (where / map)',
  gallery: 'Gallery',
  itinerary: 'Itinerary',
  rsvp: 'RSVP form',
  registry: 'Gift registry',
  contact: 'Contact',
  wishes: 'Guest book',
  footer: 'Footer'
}

/* ================================================================== */
/* Small shared UI pieces                                             */
/* ================================================================== */

const inputCls =
  'w-full min-h-11 border border-line/40 bg-ink/5 px-3 py-2 text-sm text-ink placeholder:text-ink/35 outline-none transition-colors focus:border-gold/70'
const labelCls = 'block text-[11px] uppercase tracking-widest2 text-clay'
const btnPrimary =
  'inline-flex min-h-10 items-center justify-center border border-ink bg-ink px-5 py-2 text-[11px] uppercase tracking-widest2 text-paper transition-opacity hover:opacity-90 disabled:opacity-40'
const btnGhost =
  'inline-flex min-h-10 items-center justify-center border border-line/50 px-4 py-2 text-[11px] uppercase tracking-widest2 text-ink transition-colors hover:border-gold disabled:opacity-40'
const card = 'border border-line/30 bg-ink/[0.04] p-5'

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className={labelCls}>{label}</span>
      <div className="mt-1.5">{children}</div>
      {hint && <span className="mt-1 block text-[11px] text-ink/50">{hint}</span>}
    </label>
  )
}

function Status({ message }: { message: { kind: 'ok' | 'error'; text: string } | null }) {
  if (!message) return null
  return (
    <p
      role="status"
      className={`text-xs ${message.kind === 'ok' ? 'text-emerald-300' : 'text-rose-300'}`}
    >
      {message.text}
    </p>
  )
}

function Spinner({ label = 'Loading…' }: { label?: string }) {
  return <p className="py-10 text-center text-xs uppercase tracking-widest2 text-clay">{label}</p>
}

function CardHeader({ title, description, action }: { title: string; description?: string; action?: React.ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h3 className="font-serif text-lg text-ink">{title}</h3>
        {description && <p className="mt-1 max-w-xl text-xs text-ink/60">{description}</p>}
      </div>
      {action}
    </div>
  )
}

/* ================================================================== */
/* Auth gate                                                          */
/* ================================================================== */

export default function AdminPage() {
  const [user, setUser] = useState<SessionUser | null>(null)
  const [checking, setChecking] = useState(true)

  useEffect(() => {
    let cancelled = false
    auth.me().then(({ data }) => {
      if (cancelled) return
      setUser(data?.user ?? null)
      setChecking(false)
    })
    return () => {
      cancelled = true
    }
  }, [])

  if (checking) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-paper">
        <Spinner label="Checking session…" />
      </div>
    )
  }

  if (!user) return <LoginScreen onSignedIn={setUser} />

  return (
    <Dashboard
      user={user}
      onSignOut={() => {
        auth.logout()
        setUser(null)
      }}
      onUserUpdate={setUser}
    />
  )
}

function LoginScreen({ onSignedIn }: { onSignedIn: (user: SessionUser) => void }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError(null)
    const { data, error } = await auth.login(username.trim(), password)
    setBusy(false)
    if (error || !data?.user) {
      const code = error?.message ?? ''
      setError(
        code.includes('ADMIN_LOCKED')
          ? 'Too many attempts. Try again in 15 minutes.'
          : code.includes('INVALID_CREDENTIALS')
            ? 'Wrong username or password.'
            : 'Could not sign in. Please try again.'
      )
      return
    }
    onSignedIn(data.user)
  }

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-paper px-6">
      <form onSubmit={submit} className="w-full max-w-sm">
        <p className="text-center text-xs uppercase tracking-widest2 text-clay">Admin</p>
        <h1 className="mt-3 text-center font-serif text-3xl text-ink">Sign in</h1>
        <div className="mt-8 space-y-4">
          <Field label="Username">
            <input
              className={inputCls}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              autoFocus
            />
          </Field>
          <Field label="Password">
            <input
              className={inputCls}
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
            />
          </Field>
        </div>
        {error && (
          <p role="alert" className="mt-3 text-xs text-rose-300">
            {error}
          </p>
        )}
        <button type="submit" className={`${btnPrimary} mt-6 w-full`} disabled={busy || !username || !password}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </div>
  )
}

/* ================================================================== */
/* Dashboard shell                                                    */
/* ================================================================== */

function Dashboard({
  user,
  onSignOut,
  onUserUpdate
}: {
  user: SessionUser
  onSignOut: () => void
  onUserUpdate: (user: SessionUser) => void
}) {
  const [tab, setTab] = useState<TabKey>('dashboard')
  const [slug, setSlug] = useState<string | null>(null)
  const [invitations, setInvitations] = useState<{ slug: string; bride_name: string; groom_name: string }[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    api
      .db.from<{ slug: string; bride_name: string; groom_name: string }>('invitations')
      .select('slug, bride_name, groom_name')
      .order('created_at', { ascending: true })
      .then(({ data, error }) => {
        if (cancelled) return
        if (error) {
          setLoadError(error.message)
          return
        }
        const rows = data ?? []
        setInvitations(rows)
        setSlug(rows[0]?.slug ?? null)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const title = useMemo(() => {
    const current = invitations.find((row) => row.slug === slug)
    return current ? `${current.bride_name} & ${current.groom_name}` : 'Wedding invitation'
  }, [invitations, slug])

  if (loadError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-paper px-6 text-center">
        <div>
          <h1 className="font-serif text-2xl text-ink">Could not load the invitation</h1>
          <p className="mt-2 text-xs text-ink/60">{loadError}</p>
          <button className={`${btnGhost} mt-6`} onClick={onSignOut}>
            Sign out
          </button>
        </div>
      </div>
    )
  }

  if (!slug) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-paper">
        <Spinner label="Loading invitation…" />
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-paper">
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-6 sm:px-6 lg:flex-row lg:gap-10 lg:py-10">
        {/* Sidebar / mobile nav */}
        <aside className="lg:w-60 lg:shrink-0">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-[11px] uppercase tracking-widest2 text-clay">Admin</p>
              <h1 className="mt-1 font-serif text-xl text-ink">{title}</h1>
              <p className="mt-1 text-[11px] text-ink/50">Signed in as {user.username}</p>
            </div>
            <button className="text-[11px] uppercase tracking-widest2 text-clay underline lg:hidden" onClick={onSignOut}>
              Sign out
            </button>
          </div>

          {invitations.length > 1 && (
            <div className="mt-4">
              <Field label="Invitation">
                <select className={inputCls} value={slug} onChange={(e) => setSlug(e.target.value)}>
                  {invitations.map((row) => (
                    <option key={row.slug} value={row.slug}>
                      {row.bride_name} &amp; {row.groom_name}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          )}

          <nav className="mt-6 space-y-5 lg:mt-8 lg:space-y-6">
            {NAV.map((group) => (
              <div key={group.group}>
                <p className="text-[10px] uppercase tracking-widest2 text-clay/70">{group.group}</p>
                <ul className="mt-2 space-y-1">
                  {group.items.map((item) => (
                    <li key={item.key}>
                      <button
                        onClick={() => setTab(item.key)}
                        className={`w-full border-l-2 px-3 py-1.5 text-left text-xs transition-colors ${
                          tab === item.key
                            ? 'border-ink text-ink'
                            : 'border-transparent text-ink/60 hover:border-ink/30 hover:text-ink'
                        }`}
                      >
                        {item.label}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            <button
              onClick={onSignOut}
              className="hidden w-full border-l-2 border-transparent px-3 py-1.5 text-left text-xs text-ink/50 hover:text-ink lg:block"
            >
              Sign out
            </button>
          </nav>
        </aside>

        <main className="min-w-0 flex-1 pb-16">
          {tab === 'dashboard' && <DashboardTab slug={slug} onNavigate={setTab} />}
          {tab === 'invitation' && <InvitationTab slug={slug} />}
          {tab === 'sections' && <SectionsTab slug={slug} />}
          {tab === 'pages' && <PagesTab slug={slug} />}
          {tab === 'details-items' && <PageItemsTab slug={slug} pageType="details" />}
          {tab === 'venue-items' && <PageItemsTab slug={slug} pageType="venue" />}
          {tab === 'faq' && <FaqTab slug={slug} />}
          {tab === 'gallery' && <GalleryTab slug={slug} />}
          {tab === 'guests' && <GuestsTab slug={slug} />}
          {tab === 'wishes' && <WishesTab slug={slug} />}
          {tab === 'share' && <ShareTab slug={slug} />}
          {tab === 'events' && <EventsTab slug={slug} />}
          {tab === 'registry' && <RegistryTab slug={slug} />}
          {tab === 'access' && <AccessTab user={user} onUserUpdate={onUserUpdate} />}
        </main>
      </div>
    </div>
  )
}

/* ================================================================== */
/* Dashboard overview                                                 */
/* ================================================================== */

interface Overview {
  gallery: number
  events: number
  registry: number
  faq: number
  page_items: number
  responses: number
  attending_parties: number
  total_guests: number
  recent: { full_name: string; attendance_status: string; guest_count: number | null; submitted_at: string }[]
}

function DashboardTab({ slug, onNavigate }: { slug: string; onNavigate: (tab: TabKey) => void }) {
  const [data, setData] = useState<Overview | null>(null)

  useEffect(() => {
    let cancelled = false
    api.rpc<Overview>('admin_overview', { p_slug: slug }).then(({ data }) => {
      if (!cancelled) setData(data)
    })
    return () => {
      cancelled = true
    }
  }, [slug])

  if (!data) return <Spinner />

  const stats: { label: string; value: number | string; tab: TabKey }[] = [
    { label: 'RSVP responses', value: data.responses, tab: 'guests' },
    { label: 'Attending parties', value: data.attending_parties, tab: 'guests' },
    { label: 'Total guests', value: data.total_guests, tab: 'guests' },
    { label: 'Gallery items', value: data.gallery, tab: 'gallery' },
    { label: 'Events', value: data.events, tab: 'events' },
    { label: 'Registry items', value: data.registry, tab: 'registry' }
  ]

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-serif text-3xl text-ink">Dashboard</h2>
        <p className="mt-1 text-xs text-ink/60">Everything on your invitation, at a glance.</p>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {stats.map((stat) => (
          <button key={stat.label} onClick={() => onNavigate(stat.tab)} className={`${card} text-left hover:border-ink/40`}>
            <span className="block text-[10px] uppercase tracking-widest2 text-clay">{stat.label}</span>
            <span className="mt-2 block font-serif text-3xl text-ink">{stat.value}</span>
          </button>
        ))}
      </div>

      <div className={card}>
        <CardHeader title="Latest RSVPs" description="The five most recent responses." />
        {data.recent.length === 0 ? (
          <p className="text-xs text-ink/50">No responses yet.</p>
        ) : (
          <ul className="divide-y divide-ink/10">
            {data.recent.map((row, index) => (
              <li key={`${row.full_name}-${index}`} className="flex items-center justify-between gap-3 py-2 text-sm">
                <span className="truncate text-ink">{row.full_name}</span>
                <span className="shrink-0 text-[11px] uppercase tracking-widest2 text-clay">
                  {row.attendance_status === 'attending' ? `${row.guest_count ?? 1} attending` : 'Declined'}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {[
          { label: 'Edit couple & event details', tab: 'invitation' as TabKey },
          { label: 'Choose visible sections', tab: 'sections' as TabKey },
          { label: 'Upload gallery photos', tab: 'gallery' as TabKey },
          { label: 'Manage the guest list', tab: 'guests' as TabKey }
        ].map((action) => (
          <button key={action.label} onClick={() => onNavigate(action.tab)} className={`${btnGhost} justify-start`}>
            {action.label}
          </button>
        ))}
      </div>
    </div>
  )
}

/* ================================================================== */
/* Invitation details                                                 */
/* ================================================================== */

type FieldType = 'text' | 'textarea' | 'date' | 'time' | 'datetime' | 'number' | 'select' | 'toggle'

interface FieldSpec {
  key: string
  label: string
  type: FieldType
  hint?: string
  options?: { value: string; label: string }[]
}

const FIELD_GROUPS: { title: string; description: string; fields: FieldSpec[] }[] = [
  {
    title: 'The couple',
    description: 'Names as guests should see them.',
    fields: [
      { key: 'bride_name', label: 'Bride name', type: 'text' },
      { key: 'groom_name', label: 'Groom name', type: 'text' },
      { key: 'tagline', label: 'Tagline', type: 'text', hint: 'Small line above the names, e.g. “You are invited”.' },
      { key: 'invitation_title', label: 'Invitation title', type: 'text' },
      { key: 'invitation_message', label: 'Invitation message', type: 'textarea' }
    ]
  },
  {
    title: 'When and where',
    description: 'The main ceremony details.',
    fields: [
      { key: 'wedding_date', label: 'Wedding date', type: 'date' },
      { key: 'wedding_time', label: 'Wedding time', type: 'time' },
      { key: 'timezone', label: 'Timezone', type: 'text', hint: 'IANA name, e.g. Asia/Riyadh' },
      { key: 'venue_name', label: 'Venue name', type: 'text' },
      { key: 'venue_address', label: 'Venue address', type: 'text' },
      { key: 'map_url', label: 'Map link', type: 'text' },
      { key: 'og_image_url', label: 'Share preview image URL', type: 'text', hint: 'Shown when the link is shared on WhatsApp or social media.' }
    ]
  },
  {
    title: 'Contact',
    description: 'Who guests can reach with questions.',
    fields: [
      { key: 'contact_name', label: 'Contact name', type: 'text' },
      { key: 'contact_phone', label: 'Contact phone', type: 'text' }
    ]
  },
  {
    title: 'RSVP',
    description: 'Control the form and its deadline.',
    fields: [
      { key: 'rsvp_enabled', label: 'Accept RSVPs', type: 'toggle' },
      { key: 'rsvp_deadline', label: 'RSVP deadline', type: 'datetime' },
      { key: 'max_guests_per_rsvp', label: 'Max guests per RSVP', type: 'number' }
    ]
  },
  {
    title: 'Look and visibility',
    description: 'How the page is styled and whether it is live.',
    fields: [
      {
        key: 'font_style',
        label: 'Name lettering',
        type: 'select',
        options: [
          { value: 'cursive', label: 'Cursive' },
          { value: 'serif', label: 'Serif' }
        ]
      },
      { key: 'is_published', label: 'Invitation is published', type: 'toggle', hint: 'Turn off to hide the page from guests while you edit.' }
    ]
  }
]

function InvitationTab({ slug }: { slug: string }) {
  const [invitation, setInvitation] = useState<Invitation | null>(null)
  const [draft, setDraft] = useState<Record<string, string | boolean>>({})
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => {
    api.db
      .from<Invitation>('invitations')
      .select('*')
      .eq('slug', slug)
      .maybeSingle<Invitation>()
      .then(({ data }) => {
        if (!data) return
        setInvitation(data)
        const next: Record<string, string | boolean> = {}
        for (const group of FIELD_GROUPS) {
          for (const field of group.fields) {
            const value = (data as unknown as Record<string, unknown>)[field.key]
            if (field.type === 'toggle') next[field.key] = Boolean(value)
            else if (field.type === 'datetime') next[field.key] = value ? String(value).slice(0, 16) : ''
            else if (field.type === 'time') next[field.key] = value ? String(value).slice(0, 5) : ''
            else next[field.key] = value === null || value === undefined ? '' : String(value)
          }
        }
        setDraft(next)
      })
  }, [slug])

  useEffect(load, [load])

  if (!invitation) return <Spinner />

  async function save() {
    setBusy(true)
    setStatus(null)
    const updates: Record<string, unknown> = {}
    for (const group of FIELD_GROUPS) {
      for (const field of group.fields) {
        const value = draft[field.key]
        if (field.type === 'toggle') updates[field.key] = Boolean(value)
        else if (field.type === 'number') updates[field.key] = Number(value) || 1
        else if (field.type === 'datetime') {
          const text = String(value ?? '')
          updates[field.key] = text ? new Date(text).toISOString() : null
        } else updates[field.key] = value === '' ? null : value
      }
    }
    const { error } = await api.rpc('admin_update_invitation', { p_slug: slug, p_updates: updates })
    setBusy(false)
    if (error) {
      setStatus({ kind: 'error', text: error.message })
      return
    }
    setStatus({ kind: 'ok', text: 'Saved.' })
    load()
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-serif text-3xl text-ink">Couple &amp; event details</h2>
          <p className="mt-1 text-xs text-ink/60">The core information guests see first.</p>
        </div>
        <div className="flex items-center gap-3">
          <Status message={status} />
          <button className={btnPrimary} onClick={save} disabled={busy}>
            {busy ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </div>

      {FIELD_GROUPS.map((group) => (
        <section key={group.title} className={card}>
          <CardHeader title={group.title} description={group.description} />
          <div className="grid gap-4 sm:grid-cols-2">
            {group.fields.map((field) => {
              const value = draft[field.key]
              if (field.type === 'toggle') {
                return (
                  <label key={field.key} className="flex items-center gap-3 py-2">
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-ink"
                      checked={Boolean(value)}
                      onChange={(e) => setDraft((prev) => ({ ...prev, [field.key]: e.target.checked }))}
                    />
                    <span className="text-sm text-ink">{field.label}</span>
                  </label>
                )
              }
              return (
                <div key={field.key} className={field.type === 'textarea' ? 'sm:col-span-2' : ''}>
                  <Field label={field.label} hint={field.hint}>
                    {field.type === 'textarea' ? (
                      <textarea
                        className={`${inputCls} min-h-24`}
                        value={String(value ?? '')}
                        onChange={(e) => setDraft((prev) => ({ ...prev, [field.key]: e.target.value }))}
                      />
                    ) : field.type === 'select' ? (
                      <select
                        className={inputCls}
                        value={String(value ?? '')}
                        onChange={(e) => setDraft((prev) => ({ ...prev, [field.key]: e.target.value }))}
                      >
                        {field.options?.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        className={inputCls}
                        type={
                          field.type === 'date'
                            ? 'date'
                            : field.type === 'time'
                              ? 'time'
                              : field.type === 'datetime'
                                ? 'datetime-local'
                                : field.type === 'number'
                                  ? 'number'
                                  : 'text'
                        }
                        value={String(value ?? '')}
                        onChange={(e) => setDraft((prev) => ({ ...prev, [field.key]: e.target.value }))}
                      />
                    )}
                  </Field>
                </div>
              )
            })}
          </div>
        </section>
      ))}

      <div className="flex justify-end">
        <button className={btnPrimary} onClick={save} disabled={busy}>
          {busy ? 'Saving…' : 'Save changes'}
        </button>
      </div>
    </div>
  )
}

/* ================================================================== */
/* Sections                                                           */
/* ================================================================== */

function SectionsTab({ slug }: { slug: string }) {
  const [rows, setRows] = useState<{ section_key: SectionKey; is_enabled: boolean; sort_order: number }[] | null>(null)
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  const load = useCallback(() => {
    api
      .rpc<{ section_key: SectionKey; is_enabled: boolean; sort_order: number }[]>('admin_list_sections', { p_slug: slug })
      .then(({ data }) => setRows(data ?? []))
  }, [slug])

  useEffect(load, [load])

  if (!rows) return <Spinner />

  async function update(sectionKey: SectionKey, enabled: boolean, sortOrder?: number) {
    const { error } = await api.rpc('admin_update_section', {
      p_slug: slug,
      p_section_key: sectionKey,
      p_is_enabled: enabled,
      p_sort_order: sortOrder ?? null
    })
    if (error) {
      setStatus({ kind: 'error', text: error.message })
      return
    }
    setStatus({ kind: 'ok', text: 'Updated.' })
    load()
  }

  async function move(index: number, direction: -1 | 1) {
    const target = rows?.[index + direction]
    const current = rows?.[index]
    if (!target || !current) return
    await update(current.section_key, current.is_enabled, target.sort_order)
    await update(target.section_key, target.is_enabled, current.sort_order)
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-serif text-3xl text-ink">Sections on the page</h2>
          <p className="mt-1 text-xs text-ink/60">Turn parts of the invitation on or off, and change their order.</p>
        </div>
        <Status message={status} />
      </div>

      <div className={card}>
        <ul className="divide-y divide-ink/10">
          {[...rows].sort((a, b) => a.sort_order - b.sort_order).map((row, index) => (
            <li key={row.section_key} className="flex items-center justify-between gap-4 py-3">
              <div className="flex items-center gap-3">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-ink"
                  checked={row.is_enabled}
                  onChange={(e) => update(row.section_key, e.target.checked)}
                />
                <span className="text-sm text-ink">{SECTION_LABELS[row.section_key] ?? row.section_key}</span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  className="px-2 py-1 text-xs text-ink/50 hover:text-ink disabled:opacity-30"
                  onClick={() => move(index, -1)}
                  disabled={index === 0}
                  aria-label="Move up"
                >
                  ↑
                </button>
                <button
                  className="px-2 py-1 text-xs text-ink/50 hover:text-ink disabled:opacity-30"
                  onClick={() => move(index, 1)}
                  disabled={index === rows.length - 1}
                  aria-label="Move down"
                >
                  ↓
                </button>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

/* ================================================================== */
/* Sub-page titles & buttons                                          */
/* ================================================================== */

const PAGE_TYPES: { value: string; label: string }[] = [
  { value: 'details', label: 'Details page' },
  { value: 'venue', label: 'Venue page' },
  { value: 'gallery', label: 'Gallery page' },
  { value: 'faq', label: 'FAQ page' }
]

function PagesTab({ slug }: { slug: string }) {
  const [settings, setSettings] = useState<PageSettings[] | null>(null)
  const [drafts, setDrafts] = useState<Record<string, { button_label: string; page_title: string; page_subtitle: string; is_enabled: boolean; sort_order: string }>>({})
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  const load = useCallback(() => {
    api.rpc<PageSettings[]>('admin_list_page_settings', { p_slug: slug }).then(({ data }) => {
      const rows = data ?? []
      setSettings(rows)
      const next: typeof drafts = {}
      for (const pageType of PAGE_TYPES) {
        const row = rows.find((item) => item.page_type === pageType.value)
        next[pageType.value] = {
          button_label: row?.button_label ?? pageType.label.replace(' page', ''),
          page_title: row?.page_title ?? '',
          page_subtitle: row?.page_subtitle ?? '',
          is_enabled: row ? Boolean(row.is_enabled) : true,
          sort_order: String(row?.sort_order ?? 0)
        }
      }
      setDrafts(next)
    })
  }, [slug])

  useEffect(load, [load])

  if (!settings) return <Spinner />

  async function save(pageType: string) {
    const draft = drafts[pageType]
    const { error } = await api.rpc('admin_save_page_settings', {
      p_slug: slug,
      p_page_type: pageType,
      p_button_label: draft.button_label || null,
      p_page_title: draft.page_title || null,
      p_page_subtitle: draft.page_subtitle || null,
      p_is_enabled: draft.is_enabled,
      p_sort_order: Number(draft.sort_order) || 0
    })
    setStatus(error ? { kind: 'error', text: error.message } : { kind: 'ok', text: 'Saved.' })
    if (!error) load()
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-serif text-3xl text-ink">Page titles &amp; buttons</h2>
          <p className="mt-1 text-xs text-ink/60">Control the button label and heading for each sub-page.</p>
        </div>
        <Status message={status} />
      </div>

      {PAGE_TYPES.map((pageType) => {
        const draft = drafts[pageType.value]
        if (!draft) return null
        return (
          <section key={pageType.value} className={card}>
            <CardHeader
              title={pageType.label}
              description="Leave a field blank to fall back to the default wording."
              action={
                <button className={btnGhost} onClick={() => save(pageType.value)}>
                  Save
                </button>
              }
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Button label">
                <input
                  className={inputCls}
                  value={draft.button_label}
                  onChange={(e) => setDrafts((prev) => ({ ...prev, [pageType.value]: { ...prev[pageType.value], button_label: e.target.value } }))}
                />
              </Field>
              <Field label="Page heading">
                <input
                  className={inputCls}
                  value={draft.page_title}
                  onChange={(e) => setDrafts((prev) => ({ ...prev, [pageType.value]: { ...prev[pageType.value], page_title: e.target.value } }))}
                />
              </Field>
              <div className="sm:col-span-2">
                <Field label="Subtitle">
                  <input
                    className={inputCls}
                    value={draft.page_subtitle}
                    onChange={(e) => setDrafts((prev) => ({ ...prev, [pageType.value]: { ...prev[pageType.value], page_subtitle: e.target.value } }))}
                  />
                </Field>
              </div>
              <label className="flex items-center gap-3 py-2">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-ink"
                  checked={draft.is_enabled}
                  onChange={(e) => setDrafts((prev) => ({ ...prev, [pageType.value]: { ...prev[pageType.value], is_enabled: e.target.checked } }))}
                />
                <span className="text-sm text-ink">Show this page</span>
              </label>
            </div>
          </section>
        )
      })}
    </div>
  )
}

/* ================================================================== */
/* Page items (details / venue)                                       */
/* ================================================================== */

function PageItemsTab({ slug, pageType }: { slug: string; pageType: 'details' | 'venue' }) {
  const [items, setItems] = useState<AdminPageItem[] | null>(null)
  const [draft, setDraft] = useState({ label: '', value: '' })
  const [editingId, setEditingId] = useState<string | null>(null)
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  const load = useCallback(() => {
    api
      .rpc<AdminPageItem[]>('admin_list_page_items', { p_slug: slug, p_page_type: pageType })
      .then(({ data }) => setItems(data ?? []))
  }, [slug, pageType])

  useEffect(load, [load])

  if (!items) return <Spinner />

  async function save() {
    if (!draft.label.trim() || !draft.value.trim()) {
      setStatus({ kind: 'error', text: 'Both a label and a value are required.' })
      return
    }
    const { error } = await api.rpc('admin_save_page_item', {
      p_slug: slug,
      p_item_id: editingId,
      p_page_type: pageType,
      p_label: draft.label,
      p_value: draft.value,
      p_sort_order: 0
    })
    if (error) {
      setStatus({ kind: 'error', text: error.message })
      return
    }
    setDraft({ label: '', value: '' })
    setEditingId(null)
    setStatus({ kind: 'ok', text: 'Saved.' })
    load()
  }

  async function remove(id: string) {
    const { error } = await api.rpc('admin_delete_page_item', { p_item_id: id })
    setStatus(error ? { kind: 'error', text: error.message } : { kind: 'ok', text: 'Removed.' })
    load()
  }

  const title = pageType === 'details' ? 'Details page items' : 'Venue page items'
  const description =
    pageType === 'details'
      ? 'Rows shown on the Details page, e.g. “Smoking — No smoking”.'
      : 'Rows shown on the Venue page, e.g. “Parking — Free on site”.'

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-serif text-3xl text-ink">{title}</h2>
          <p className="mt-1 text-xs text-ink/60">{description}</p>
        </div>
        <Status message={status} />
      </div>

      <section className={card}>
        <CardHeader title={editingId ? 'Edit item' : 'Add an item'} />
        <div className="grid gap-3 sm:grid-cols-[1fr_1.4fr_auto]">
          <Field label="Label">
            <input className={inputCls} value={draft.label} onChange={(e) => setDraft((prev) => ({ ...prev, label: e.target.value }))} />
          </Field>
          <Field label="Value">
            <input className={inputCls} value={draft.value} onChange={(e) => setDraft((prev) => ({ ...prev, value: e.target.value }))} />
          </Field>
          <div className="flex items-end gap-2">
            <button className={btnPrimary} onClick={save}>
              {editingId ? 'Update' : 'Add'}
            </button>
            {editingId && (
              <button className={btnGhost} onClick={() => { setEditingId(null); setDraft({ label: '', value: '' }) }}>
                Cancel
              </button>
            )}
          </div>
        </div>
      </section>

      <section className={card}>
        {items.length === 0 ? (
          <p className="text-xs text-ink/50">No items yet.</p>
        ) : (
          <ul className="divide-y divide-ink/10">
            {items.map((item) => (
              <li key={item.id} className="flex items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="text-[11px] uppercase tracking-widest2 text-clay">{item.label}</p>
                  <p className="truncate text-sm text-ink">{item.value}</p>
                </div>
                <div className="flex shrink-0 gap-2">
                  <button
                    className="text-[11px] uppercase tracking-widest2 text-clay hover:text-ink"
                    onClick={() => { setEditingId(item.id); setDraft({ label: item.label, value: item.value }) }}
                  >
                    Edit
                  </button>
                  <button className="text-[11px] uppercase tracking-widest2 text-rose-300 hover:text-rose-200" onClick={() => remove(item.id)}>
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

/* ================================================================== */
/* FAQ                                                                */
/* ================================================================== */

function FaqTab({ slug }: { slug: string }) {
  const [items, setItems] = useState<AdminFaqItem[] | null>(null)
  const [draft, setDraft] = useState({ question: '', answer: '' })
  const [editingId, setEditingId] = useState<string | null>(null)
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  const load = useCallback(() => {
    api.rpc<AdminFaqItem[]>('admin_list_faq_items', { p_slug: slug }).then(({ data }) => setItems(data ?? []))
  }, [slug])

  useEffect(load, [load])

  if (!items) return <Spinner />

  async function save() {
    if (!draft.question.trim() || !draft.answer.trim()) {
      setStatus({ kind: 'error', text: 'Both a question and an answer are required.' })
      return
    }
    const { error } = await api.rpc('admin_save_faq_item', {
      p_slug: slug,
      p_item_id: editingId,
      p_question: draft.question,
      p_answer: draft.answer,
      p_sort_order: 0
    })
    if (error) {
      setStatus({ kind: 'error', text: error.message })
      return
    }
    setDraft({ question: '', answer: '' })
    setEditingId(null)
    setStatus({ kind: 'ok', text: 'Saved.' })
    load()
  }

  async function remove(id: string) {
    const { error } = await api.rpc('admin_delete_faq_item', { p_item_id: id })
    setStatus(error ? { kind: 'error', text: error.message } : { kind: 'ok', text: 'Removed.' })
    load()
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-serif text-3xl text-ink">FAQ</h2>
          <p className="mt-1 text-xs text-ink/60">Questions guests commonly ask, with your answers.</p>
        </div>
        <Status message={status} />
      </div>

      <section className={card}>
        <CardHeader title={editingId ? 'Edit question' : 'Add a question'} />
        <div className="space-y-3">
          <Field label="Question">
            <input className={inputCls} value={draft.question} onChange={(e) => setDraft((prev) => ({ ...prev, question: e.target.value }))} />
          </Field>
          <Field label="Answer">
            <textarea className={`${inputCls} min-h-24`} value={draft.answer} onChange={(e) => setDraft((prev) => ({ ...prev, answer: e.target.value }))} />
          </Field>
          <div className="flex gap-2">
            <button className={btnPrimary} onClick={save}>
              {editingId ? 'Update' : 'Add'}
            </button>
            {editingId && (
              <button className={btnGhost} onClick={() => { setEditingId(null); setDraft({ question: '', answer: '' }) }}>
                Cancel
              </button>
            )}
          </div>
        </div>
      </section>

      <section className={card}>
        {items.length === 0 ? (
          <p className="text-xs text-ink/50">No questions yet.</p>
        ) : (
          <ul className="divide-y divide-ink/10">
            {items.map((item) => (
              <li key={item.id} className="py-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm text-ink">{item.question}</p>
                    <p className="mt-1 text-xs text-ink/60">{item.answer}</p>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <button
                      className="text-[11px] uppercase tracking-widest2 text-clay hover:text-ink"
                      onClick={() => { setEditingId(item.id); setDraft({ question: item.question, answer: item.answer }) }}
                    >
                      Edit
                    </button>
                    <button className="text-[11px] uppercase tracking-widest2 text-rose-300 hover:text-rose-200" onClick={() => remove(item.id)}>
                      Delete
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

/* ================================================================== */
/* Gallery                                                            */
/* ================================================================== */

const ALLOWED_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/bmp', 'image/svg+xml',
  'video/mp4', 'video/webm', 'video/quicktime'
])
const MAX_BYTES = 50 * 1024 * 1024

interface GalleryRow {
  id: string
  storage_path: string
  image_url: string | null
  alt_text: string | null
  title: string | null
  content_type: string | null
  sort_order: number
}

function GalleryTab({ slug }: { slug: string }) {
  const [items, setItems] = useState<GalleryRow[] | null>(null)
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [uploading, setUploading] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)

  const load = useCallback(() => {
    api.rpc<GalleryRow[]>('admin_list_gallery', { p_slug: slug }).then(({ data }) => setItems(data ?? []))
  }, [slug])

  useEffect(load, [load])

  async function uploadFiles(files: FileList | File[]) {
    const list = Array.from(files)
    if (list.length === 0) return
    setUploading(true)
    setStatus(null)
    for (const file of list) {
      if (!ALLOWED_TYPES.has(file.type)) {
        setStatus({ kind: 'error', text: `${file.name}: unsupported file type.` })
        setUploading(false)
        return
      }
      if (file.size > MAX_BYTES) {
        setStatus({ kind: 'error', text: `${file.name}: larger than 50 MB.` })
        setUploading(false)
        return
      }
      const uploaded = await uploadMedia(file, slug)
      if (uploaded.error || !uploaded.data) {
        setStatus({ kind: 'error', text: `${file.name}: ${uploaded.error?.message ?? 'upload failed'}` })
        setUploading(false)
        return
      }
      const { error } = await api.rpc('admin_add_uploaded_gallery_item', {
        p_slug: slug,
        p_storage_path: uploaded.data.path,
        p_image_url: uploaded.data.publicUrl,
        p_alt_text: file.name.replace(/\.[^.]+$/, ''),
        p_content_type: uploaded.data.contentType,
        p_title: null,
        p_sort_order: 0
      })
      if (error) {
        setStatus({ kind: 'error', text: `${file.name}: ${error.message}` })
        setUploading(false)
        return
      }
    }
    setUploading(false)
    setStatus({ kind: 'ok', text: 'Upload complete.' })
    load()
  }

  async function remove(id: string) {
    const { error } = await api.rpc('admin_delete_gallery_item', { p_item_id: id })
    setStatus(error ? { kind: 'error', text: error.message } : { kind: 'ok', text: 'Removed.' })
    load()
  }

  async function move(index: number, direction: -1 | 1) {
    const current = items?.[index]
    const target = items?.[index + direction]
    if (!current || !target) return
    await api.rpc('admin_update_gallery_sort', { p_item_id: current.id, p_sort_order: target.sort_order })
    await api.rpc('admin_update_gallery_sort', { p_item_id: target.id, p_sort_order: current.sort_order })
    load()
  }

  async function setTitle(id: string, title: string) {
    await api.rpc('admin_update_gallery_title', { p_item_id: id, p_title: title })
    load()
  }

  if (!items) return <Spinner />

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-serif text-3xl text-ink">Gallery</h2>
          <p className="mt-1 text-xs text-ink/60">Photos and videos shown on the Gallery page. JPG, PNG, WebP, GIF, SVG, MP4 or MOV up to 50 MB.</p>
        </div>
        <Status message={status} />
      </div>

      <section className={card}>
        <CardHeader
          title="Add media"
          description="You can select several files at once."
          action={
            <button className={btnPrimary} onClick={() => fileInput.current?.click()} disabled={uploading}>
              {uploading ? 'Uploading…' : 'Choose files'}
            </button>
          }
        />
        <input
          ref={fileInput}
          type="file"
          multiple
          accept={Array.from(ALLOWED_TYPES).join(',')}
          className="hidden"
          onChange={(e) => {
            if (e.target.files) uploadFiles(e.target.files)
            e.target.value = ''
          }}
        />
        <div
          className="border border-dashed border-line/40 px-4 py-8 text-center text-xs text-ink/50"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault()
            if (e.dataTransfer.files) uploadFiles(e.dataTransfer.files)
          }}
        >
          Drag files here, or use the button above.
        </div>
      </section>

      <section className={card}>
        <CardHeader title={`${items.length} item${items.length === 1 ? '' : 's'}`} />
        {items.length === 0 ? (
          <p className="text-xs text-ink/50">Nothing uploaded yet.</p>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {items.map((item, index) => {
              const isVideo = (item.content_type ?? '').startsWith('video/')
              return (
                <figure key={item.id} className="border border-line/30 bg-ink/[0.04] p-2">
                  <div className="relative aspect-square overflow-hidden bg-ink/5">
                    {isVideo ? (
                      <video src={item.image_url ?? mediaUrl(item.storage_path)} className="h-full w-full object-cover" muted />
                    ) : (
                      <img
                        src={item.image_url ?? mediaUrl(item.storage_path)}
                        alt={item.alt_text ?? ''}
                        className="h-full w-full object-cover"
                        loading="lazy"
                      />
                    )}
                  </div>
                  <input
                    className="mt-2 w-full border border-ink/15 bg-transparent px-2 py-1 text-xs text-ink"
                    defaultValue={item.title ?? ''}
                    placeholder="Caption (optional)"
                    onBlur={(e) => {
                      if (e.target.value !== (item.title ?? '')) setTitle(item.id, e.target.value)
                    }}
                  />
                  <div className="mt-2 flex items-center justify-between text-[10px] uppercase tracking-widest2 text-clay">
                    <div className="flex gap-1">
                      <button onClick={() => move(index, -1)} disabled={index === 0} className="px-1 disabled:opacity-30" aria-label="Move earlier">
                        ↑
                      </button>
                      <button onClick={() => move(index, 1)} disabled={index === items.length - 1} className="px-1 disabled:opacity-30" aria-label="Move later">
                        ↓
                      </button>
                    </div>
                    <button className="text-rose-300 hover:text-rose-200" onClick={() => remove(item.id)}>
                      Delete
                    </button>
                  </div>
                </figure>
              )
            })}
          </div>
        )}
      </section>
    </div>
  )
}

/* ================================================================== */
/* Guests / RSVPs                                                     */
/* ================================================================== */

interface AdminWish {
  id: string
  guest_name: string
  message: string
  is_approved: number
  created_at: string
}

function WishesTab({ slug }: { slug: string }) {
  const [rows, setRows] = useState<AdminWish[] | null>(null)
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  const load = useCallback(() => {
    api.rpc<AdminWish[]>('admin_list_wishes', { p_slug: slug }).then(({ data }) => setRows(data ?? []))
  }, [slug])

  useEffect(load, [load])

  async function act(kind: 'approve' | 'delete', id: string) {
    const rpc = kind === 'approve' ? 'admin_approve_wish' : 'admin_delete_wish'
    const { error } = await api.rpc(rpc, { p_wish_id: id })
    if (error) {
      setStatus({ kind: 'error', text: error.message })
      return
    }
    setStatus({ kind: 'ok', text: kind === 'approve' ? 'Wish published.' : 'Wish deleted.' })
    load()
  }

  if (!rows) return <Spinner />

  const pending = rows.filter((row) => !row.is_approved)
  const published = rows.filter((row) => row.is_approved)

  return (
    <div className="space-y-6">
      <div className={card}>
        <CardHeader
          title="Waiting for approval"
          description="Wishes guests left on the invitation. They stay hidden until you publish them."
        />
        {pending.length === 0 ? (
          <p className="text-sm text-ink/60">Nothing waiting.</p>
        ) : (
          <ul className="space-y-4">
            {pending.map((row) => (
              <li key={row.id} className="border-l border-gold/40 pl-4">
                <p className="text-sm text-ink/85">{row.message}</p>
                <p className="mt-1 text-[11px] uppercase tracking-widest2 text-clay">{row.guest_name}</p>
                <div className="mt-3 flex gap-2">
                  <button type="button" className={btnGhost} onClick={() => act('approve', row.id)}>
                    Publish
                  </button>
                  <button type="button" className={btnGhost} onClick={() => act('delete', row.id)}>
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-4">
          <Status message={status} />
        </div>
      </div>

      <div className={card}>
        <CardHeader title="Published wishes" description="These appear on the invitation page." />
        {published.length === 0 ? (
          <p className="text-sm text-ink/60">No published wishes yet.</p>
        ) : (
          <ul className="space-y-4">
            {published.map((row) => (
              <li key={row.id} className="flex flex-wrap items-start justify-between gap-3 border-b border-line/20 pb-4 last:border-0 last:pb-0">
                <div className="min-w-0">
                  <p className="text-sm text-ink/85">{row.message}</p>
                  <p className="mt-1 text-[11px] uppercase tracking-widest2 text-clay">{row.guest_name}</p>
                </div>
                <button type="button" className={btnGhost} onClick={() => act('delete', row.id)}>
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

function ShareTab({ slug }: { slug: string }) {
  const [names, setNames] = useState('Gianna & Faraz')
  const [png, setPng] = useState<string | null>(null)
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  const link = `${window.location.origin}/#/invite/${slug}`

  useEffect(() => {
    let cancelled = false
    api.db
      .from<{ bride_name: string | null; groom_name: string | null }>('invitations')
      .select('bride_name, groom_name')
      .eq('slug', slug)
      .maybeSingle()
      .then(({ data }) => {
        if (cancelled || !data) return
        const both = [data.bride_name, data.groom_name].filter(Boolean)
        if (both.length === 2) setNames(`${both[0]} & ${both[1]}`)
      })
    return () => {
      cancelled = true
    }
  }, [slug])

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link)
      setStatus({ kind: 'ok', text: 'Link copied.' })
    } catch {
      setStatus({ kind: 'error', text: 'Copy failed — select the link and copy it manually.' })
    }
  }

  function printCard() {
    if (!png) return
    const win = window.open('', '_blank', 'width=720,height=720')
    if (!win) return
    win.document.write(
      `<html><head><title>Invitation QR</title><style>body{margin:0;padding:24px;background:#f0e2d0}img{width:100%;max-width:640px;display:block;margin:0 auto}</style></head><body><img src="${png}" onload="window.print()"></body></html>`
    )
    win.document.close()
  }

  return (
    <div className="space-y-6">
      <div className={card}>
        <CardHeader
          title="Invitation link"
          description="This is the address guests open. It is safe to share anywhere."
        />
        <div className="flex flex-wrap items-center gap-3">
          <code className="min-w-0 flex-1 overflow-x-auto border border-line/30 bg-ink/5 px-3 py-3 text-xs text-ink/80">
            {link}
          </code>
          <div className="flex gap-2">
            <button type="button" className={btnGhost} onClick={copyLink}>
              Copy
            </button>
            <a className={btnGhost} href={link} target="_blank" rel="noreferrer">
              Open
            </a>
          </div>
        </div>
        <div className="mt-3">
          <Status message={status} />
        </div>
      </div>

      <div className={card}>
        <CardHeader
          title="QR code"
          description="Print it on the invitation cards or share it on WhatsApp — guests scan it to open the site."
          action={
            <div className="flex gap-2">
              <button
                type="button"
                className={btnGhost}
                onClick={() => png && downloadQr(png, `invitation-qr-${slug}.png`)}
                disabled={!png}
              >
                Download
              </button>
              <button type="button" className={btnGhost} onClick={printCard} disabled={!png}>
                Print
              </button>
            </div>
          }
        />
        <div className="grid gap-6 md:grid-cols-[320px,1fr] md:items-start">
          <BrandQr url={link} names={names} onReady={setPng} />
          <ul className="space-y-3 text-sm text-ink/70">
            <li>Wine modules on a cream card, with the gold double rule and the FG monogram in the centre.</li>
            <li>Error correction is set high, so the monogram never blocks a scan.</li>
            <li>Download gives a 1080px PNG — sharp enough for print at business-card size or larger.</li>
            <li>Test one scan from your phone before sending it out.</li>
          </ul>
        </div>
      </div>
    </div>
  )
}

function GuestsTab({ slug }: { slug: string }) {
  const [rows, setRows] = useState<AdminRsvpRow[] | null>(null)
  const [summary, setSummary] = useState<AdminSummary | null>(null)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | 'attending' | 'not_attending'>('all')
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  const load = useCallback(() => {
    Promise.all([
      api.rpc<AdminRsvpRow[]>('admin_list_rsvps', { p_slug: slug }),
      api.rpc<AdminSummary>('admin_summary', { p_slug: slug })
    ]).then(([list, stats]) => {
      setRows(list.data ?? [])
      setSummary(stats.data)
    })
  }, [slug])

  useEffect(load, [load])

  const visible = useMemo(() => {
    const term = query.trim().toLowerCase()
    return (rows ?? []).filter((row) => {
      if (filter !== 'all' && row.attendance_status !== filter) return false
      if (!term) return true
      return (
        row.full_name.toLowerCase().includes(term) ||
        (row.phone ?? '').toLowerCase().includes(term) ||
        (row.coming_from ?? '').toLowerCase().includes(term)
      )
    })
  }, [rows, query, filter])

  if (!rows) return <Spinner />

  async function remove(id: string) {
    const { error } = await api.rpc('admin_delete_rsvp', { p_rsvp_id: id })
    setStatus(error ? { kind: 'error', text: error.message } : { kind: 'ok', text: 'Response deleted.' })
    load()
  }

  function exportCsv() {
    const header = ['Name', 'Phone', 'Attending', 'Guests', 'Coming from', 'Meal', 'Song request', 'Message', 'Submitted']
    const lines = visible.map((row) =>
      [
        row.full_name,
        row.phone ?? '',
        row.attendance_status === 'attending' ? 'Yes' : 'No',
        row.guest_count ?? '',
        row.coming_from ?? '',
        row.meal_choice ?? '',
        row.song_request ?? '',
        (row.message ?? '').replace(/\s+/g, ' '),
        row.submitted_at
      ]
        .map((value) => `"${String(value).replace(/"/g, '""')}"`)
        .join(',')
    )
    const blob = new Blob([[header.join(','), ...lines].join('\n')], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `rsvps-${slug}.csv`
    link.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-serif text-3xl text-ink">RSVP list</h2>
          <p className="mt-1 text-xs text-ink/60">Every guest response, newest first.</p>
        </div>
        <div className="flex items-center gap-3">
          <Status message={status} />
          <button className={btnGhost} onClick={exportCsv}>
            Export CSV
          </button>
        </div>
      </div>

      {summary && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            { label: 'Attending parties', value: summary.attending_parties },
            { label: 'Declined', value: summary.declined_parties },
            { label: 'Total guests', value: summary.total_guests },
            { label: 'RSVP open', value: summary.rsvp_enabled ? 'Yes' : 'No' }
          ].map((stat) => (
            <div key={stat.label} className={card}>
              <span className="block text-[10px] uppercase tracking-widest2 text-clay">{stat.label}</span>
              <span className="mt-2 block font-serif text-2xl text-ink">{stat.value}</span>
            </div>
          ))}
        </div>
      )}

      <section className={card}>
        <div className="mb-4 flex flex-wrap gap-3">
          <input
            className={`${inputCls} max-w-xs`}
            placeholder="Search name, phone or city"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <select className={`${inputCls} max-w-[12rem]`} value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
            <option value="all">Everyone</option>
            <option value="attending">Attending</option>
            <option value="not_attending">Not attending</option>
          </select>
        </div>

        {visible.length === 0 ? (
          <p className="text-xs text-ink/50">No responses match.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead>
                <tr className="border-b border-ink/15 text-[10px] uppercase tracking-widest2 text-clay">
                  <th className="py-2 pr-3">Name</th>
                  <th className="py-2 pr-3">Phone</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Guests</th>
                  <th className="py-2 pr-3">Coming from</th>
                  <th className="py-2 pr-3">Meal</th>
                  <th className="py-2 pr-3">Message</th>
                  <th className="py-2" />
                </tr>
              </thead>
              <tbody>
                {visible.map((row) => (
                  <tr key={row.id} className="border-b border-ink/10 align-top">
                    <td className="py-2 pr-3 text-ink">{row.full_name}</td>
                    <td className="py-2 pr-3 text-ink/70">{row.phone ?? '—'}</td>
                    <td className="py-2 pr-3">
                      <span className={row.attendance_status === 'attending' ? 'text-emerald-300' : 'text-rose-300'}>
                        {row.attendance_status === 'attending' ? 'Attending' : 'Declined'}
                      </span>
                    </td>
                    <td className="py-2 pr-3 text-ink/70">{row.guest_count ?? '—'}</td>
                    <td className="py-2 pr-3 text-ink/70">{row.coming_from ?? '—'}</td>
                    <td className="py-2 pr-3 text-ink/70">{row.meal_choice ?? '—'}</td>
                    <td className="max-w-[16rem] py-2 pr-3 text-ink/60">{row.message ?? '—'}</td>
                    <td className="py-2 text-right">
                      <button className="text-[10px] uppercase tracking-widest2 text-rose-300 hover:text-rose-200" onClick={() => remove(row.id)}>
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}

/* ================================================================== */
/* Events / itinerary                                                 */
/* ================================================================== */

const EMPTY_EVENT = {
  title: '',
  description: '',
  event_date: '',
  event_time: '',
  timezone: 'Asia/Riyadh',
  venue_name: '',
  venue_address: '',
  map_url: '',
  dress_code: ''
}

function EventsTab({ slug }: { slug: string }) {
  const [events, setEvents] = useState<AdminWeddingEvent[] | null>(null)
  const [draft, setDraft] = useState<Record<string, string>>({ ...EMPTY_EVENT })
  const [editingId, setEditingId] = useState<string | null>(null)
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  const load = useCallback(() => {
    api.rpc<AdminWeddingEvent[]>('admin_list_wedding_events', { p_slug: slug }).then(({ data }) => setEvents(data ?? []))
  }, [slug])

  useEffect(load, [load])

  if (!events) return <Spinner />

  async function save() {
    if (!draft.title.trim()) {
      setStatus({ kind: 'error', text: 'A title is required.' })
      return
    }
    const { error } = await api.rpc('admin_save_wedding_event', {
      p_slug: slug,
      p_event_id: editingId,
      p_payload: draft
    })
    if (error) {
      setStatus({ kind: 'error', text: error.message })
      return
    }
    setDraft({ ...EMPTY_EVENT })
    setEditingId(null)
    setStatus({ kind: 'ok', text: 'Saved.' })
    load()
  }

  async function remove(id: string) {
    const { error } = await api.rpc('admin_delete_wedding_event', { p_event_id: id })
    setStatus(error ? { kind: 'error', text: error.message } : { kind: 'ok', text: 'Removed.' })
    load()
  }

  const fields: { key: keyof typeof EMPTY_EVENT; label: string; type?: string }[] = [
    { key: 'title', label: 'Title' },
    { key: 'event_date', label: 'Date', type: 'date' },
    { key: 'event_time', label: 'Time', type: 'time' },
    { key: 'timezone', label: 'Timezone' },
    { key: 'venue_name', label: 'Venue name' },
    { key: 'venue_address', label: 'Venue address' },
    { key: 'map_url', label: 'Map link' },
    { key: 'dress_code', label: 'Dress code' }
  ]

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-serif text-3xl text-ink">Events / itinerary</h2>
          <p className="mt-1 text-xs text-ink/60">Multi-day celebrations such as Mehndi, Barat or Walima.</p>
        </div>
        <Status message={status} />
      </div>

      <section className={card}>
        <CardHeader title={editingId ? 'Edit event' : 'Add an event'} />
        <div className="grid gap-3 sm:grid-cols-2">
          {fields.map((field) => (
            <Field key={field.key} label={field.label}>
              <input
                className={inputCls}
                type={field.type ?? 'text'}
                value={draft[field.key] ?? ''}
                onChange={(e) => setDraft((prev) => ({ ...prev, [field.key]: e.target.value }))}
              />
            </Field>
          ))}
          <div className="sm:col-span-2">
            <Field label="Description">
              <textarea
                className={`${inputCls} min-h-20`}
                value={draft.description}
                onChange={(e) => setDraft((prev) => ({ ...prev, description: e.target.value }))}
              />
            </Field>
          </div>
        </div>
        <div className="mt-4 flex gap-2">
          <button className={btnPrimary} onClick={save}>
            {editingId ? 'Update event' : 'Add event'}
          </button>
          {editingId && (
            <button className={btnGhost} onClick={() => { setEditingId(null); setDraft({ ...EMPTY_EVENT }) }}>
              Cancel
            </button>
          )}
        </div>
      </section>

      <section className={card}>
        {events.length === 0 ? (
          <p className="text-xs text-ink/50">No events yet.</p>
        ) : (
          <ul className="divide-y divide-ink/10">
            {events.map((event) => (
              <li key={event.id} className="flex items-start justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="text-sm text-ink">{event.title}</p>
                  <p className="mt-0.5 text-xs text-ink/60">
                    {[event.event_date, event.event_time?.slice(0, 5), event.venue_name].filter(Boolean).join(' · ') || 'No date set'}
                  </p>
                </div>
                <div className="flex shrink-0 gap-2">
                  <button
                    className="text-[11px] uppercase tracking-widest2 text-clay hover:text-ink"
                    onClick={() => {
                      setEditingId(event.id)
                      setDraft({
                        title: event.title,
                        description: event.description ?? '',
                        event_date: event.event_date ?? '',
                        event_time: event.event_time?.slice(0, 5) ?? '',
                        timezone: event.timezone ?? 'UTC',
                        venue_name: event.venue_name ?? '',
                        venue_address: event.venue_address ?? '',
                        map_url: event.map_url ?? '',
                        dress_code: event.dress_code ?? ''
                      })
                    }}
                  >
                    Edit
                  </button>
                  <button className="text-[11px] uppercase tracking-widest2 text-rose-300 hover:text-rose-200" onClick={() => remove(event.id)}>
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

/* ================================================================== */
/* Registry                                                           */
/* ================================================================== */

const EMPTY_REGISTRY = { title: '', description: '', url: '', button_label: 'View', image_url: '' }

function RegistryTab({ slug }: { slug: string }) {
  const [items, setItems] = useState<AdminRegistryItem[] | null>(null)
  const [draft, setDraft] = useState<Record<string, string>>({ ...EMPTY_REGISTRY })
  const [editingId, setEditingId] = useState<string | null>(null)
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  const load = useCallback(() => {
    api.rpc<AdminRegistryItem[]>('admin_list_registry_items', { p_slug: slug }).then(({ data }) => setItems(data ?? []))
  }, [slug])

  useEffect(load, [load])

  if (!items) return <Spinner />

  async function save() {
    if (!draft.title.trim() || !draft.url.trim()) {
      setStatus({ kind: 'error', text: 'A title and a link are required.' })
      return
    }
    const { error } = await api.rpc('admin_save_registry_item', {
      p_slug: slug,
      p_item_id: editingId,
      p_payload: draft
    })
    if (error) {
      setStatus({ kind: 'error', text: error.message })
      return
    }
    setDraft({ ...EMPTY_REGISTRY })
    setEditingId(null)
    setStatus({ kind: 'ok', text: 'Saved.' })
    load()
  }

  async function remove(id: string) {
    const { error } = await api.rpc('admin_delete_registry_item', { p_item_id: id })
    setStatus(error ? { kind: 'error', text: error.message } : { kind: 'ok', text: 'Removed.' })
    load()
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-serif text-3xl text-ink">Gift registry</h2>
          <p className="mt-1 text-xs text-ink/60">Links to stores or funds guests can contribute to.</p>
        </div>
        <Status message={status} />
      </div>

      <section className={card}>
        <CardHeader title={editingId ? 'Edit item' : 'Add an item'} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Title">
            <input className={inputCls} value={draft.title} onChange={(e) => setDraft((prev) => ({ ...prev, title: e.target.value }))} />
          </Field>
          <Field label="Link">
            <input className={inputCls} value={draft.url} onChange={(e) => setDraft((prev) => ({ ...prev, url: e.target.value }))} />
          </Field>
          <Field label="Button label">
            <input className={inputCls} value={draft.button_label} onChange={(e) => setDraft((prev) => ({ ...prev, button_label: e.target.value }))} />
          </Field>
          <Field label="Image URL">
            <input className={inputCls} value={draft.image_url} onChange={(e) => setDraft((prev) => ({ ...prev, image_url: e.target.value }))} />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Description">
              <textarea
                className={`${inputCls} min-h-20`}
                value={draft.description}
                onChange={(e) => setDraft((prev) => ({ ...prev, description: e.target.value }))}
              />
            </Field>
          </div>
        </div>
        <div className="mt-4 flex gap-2">
          <button className={btnPrimary} onClick={save}>
            {editingId ? 'Update item' : 'Add item'}
          </button>
          {editingId && (
            <button className={btnGhost} onClick={() => { setEditingId(null); setDraft({ ...EMPTY_REGISTRY }) }}>
              Cancel
            </button>
          )}
        </div>
      </section>

      <section className={card}>
        {items.length === 0 ? (
          <p className="text-xs text-ink/50">No registry items yet.</p>
        ) : (
          <ul className="divide-y divide-ink/10">
            {items.map((item) => (
              <li key={item.id} className="flex items-start justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="text-sm text-ink">{item.title}</p>
                  <p className="mt-0.5 truncate text-xs text-ink/50">{item.url}</p>
                </div>
                <div className="flex shrink-0 gap-2">
                  <button
                    className="text-[11px] uppercase tracking-widest2 text-clay hover:text-ink"
                    onClick={() => {
                      setEditingId(item.id)
                      setDraft({
                        title: item.title,
                        description: item.description ?? '',
                        url: item.url,
                        button_label: item.button_label,
                        image_url: item.image_url ?? ''
                      })
                    }}
                  >
                    Edit
                  </button>
                  <button className="text-[11px] uppercase tracking-widest2 text-rose-300 hover:text-rose-200" onClick={() => remove(item.id)}>
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

/* ================================================================== */
/* Access & security                                                  */
/* ================================================================== */

function AccessTab({ user, onUserUpdate }: { user: SessionUser; onUserUpdate: (user: SessionUser) => void }) {
  const [passwords, setPasswords] = useState({ current: '', next: '', confirm: '' })
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [users, setUsers] = useState<{ id: string; username: string; display_name: string | null; is_owner: number; last_login_at: string | null }[]>([])
  const [newUser, setNewUser] = useState({ username: '', password: '', display_name: '' })

  useEffect(() => {
    if (!user.is_owner) return
    auth.listUsers().then(({ data }) => setUsers(data ?? []))
  }, [user.is_owner])

  async function changePassword(event: React.FormEvent) {
    event.preventDefault()
    if (passwords.next.length < 10) {
      setStatus({ kind: 'error', text: 'Use at least 10 characters.' })
      return
    }
    if (passwords.next !== passwords.confirm) {
      setStatus({ kind: 'error', text: 'The new passwords do not match.' })
      return
    }
    const { error } = await auth.changePassword(passwords.current, passwords.next)
    if (error) {
      setStatus({ kind: 'error', text: error.message.includes('INVALID_CURRENT_PASSWORD') ? 'Current password is wrong.' : error.message })
      return
    }
    setPasswords({ current: '', next: '', confirm: '' })
    setStatus({ kind: 'ok', text: 'Password updated. Other devices were signed out.' })
  }

  async function addUser(event: React.FormEvent) {
    event.preventDefault()
    const { error } = await auth.createUser(newUser.username.trim(), newUser.password, newUser.display_name || undefined)
    if (error) {
      setStatus({ kind: 'error', text: error.message })
      return
    }
    setNewUser({ username: '', password: '', display_name: '' })
    setStatus({ kind: 'ok', text: 'Account created.' })
    const { data } = await auth.listUsers()
    setUsers(data ?? [])
    onUserUpdate(user)
  }

  async function removeUser(id: string) {
    const { error } = await auth.deleteUser(id)
    if (error) {
      setStatus({ kind: 'error', text: error.message })
      return
    }
    const { data } = await auth.listUsers()
    setUsers(data ?? [])
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-serif text-3xl text-ink">Access &amp; security</h2>
          <p className="mt-1 text-xs text-ink/60">Your sign-in details and who can edit the invitation.</p>
        </div>
        <Status message={status} />
      </div>

      <section className={card}>
        <CardHeader title="Change your password" description="You stay signed in here; other devices are signed out." />
        <form className="grid gap-3 sm:grid-cols-3" onSubmit={changePassword}>
          <Field label="Current password">
            <input className={inputCls} type="password" value={passwords.current} onChange={(e) => setPasswords((prev) => ({ ...prev, current: e.target.value }))} />
          </Field>
          <Field label="New password">
            <input className={inputCls} type="password" value={passwords.next} onChange={(e) => setPasswords((prev) => ({ ...prev, next: e.target.value }))} />
          </Field>
          <Field label="Confirm new password">
            <input className={inputCls} type="password" value={passwords.confirm} onChange={(e) => setPasswords((prev) => ({ ...prev, confirm: e.target.value }))} />
          </Field>
          <div className="sm:col-span-3">
            <button className={btnPrimary} type="submit">
              Update password
            </button>
          </div>
        </form>
      </section>

      {user.is_owner && (
        <>
          <section className={card}>
            <CardHeader title="Editors" description="Everyone who can sign in and edit this invitation." />
            <ul className="divide-y divide-ink/10">
              {users.map((row) => (
                <li key={row.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                  <span className="text-ink">
                    {row.username}
                    {row.is_owner ? <span className="ml-2 text-[10px] uppercase tracking-widest2 text-clay">Owner</span> : null}
                  </span>
                  <span className="flex items-center gap-3">
                    <span className="text-[10px] uppercase tracking-widest2 text-clay">
                      {row.last_login_at ? `Last in ${new Date(row.last_login_at).toLocaleDateString()}` : 'Never signed in'}
                    </span>
                    {!row.is_owner && (
                      <button className="text-[10px] uppercase tracking-widest2 text-rose-300 hover:text-rose-200" onClick={() => removeUser(row.id)}>
                        Remove
                      </button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <section className={card}>
            <CardHeader title="Add an editor" description="Useful for a wedding planner or family member." />
            <form className="grid gap-3 sm:grid-cols-3" onSubmit={addUser}>
              <Field label="Username">
                <input className={inputCls} value={newUser.username} onChange={(e) => setNewUser((prev) => ({ ...prev, username: e.target.value }))} />
              </Field>
              <Field label="Password" hint="At least 10 characters.">
                <input className={inputCls} type="password" value={newUser.password} onChange={(e) => setNewUser((prev) => ({ ...prev, password: e.target.value }))} />
              </Field>
              <Field label="Display name (optional)">
                <input className={inputCls} value={newUser.display_name} onChange={(e) => setNewUser((prev) => ({ ...prev, display_name: e.target.value }))} />
              </Field>
              <div className="sm:col-span-3">
                <button className={btnPrimary} type="submit">
                  Create account
                </button>
              </div>
            </form>
          </section>
        </>
      )}
    </div>
  )
}
