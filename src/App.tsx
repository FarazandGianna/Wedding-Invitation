import { useEffect, useState } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { db } from './lib/api'
import AdminPage from './pages/AdminPage'
import DetailsPage from './pages/DetailsPage'
import FAQPage from './pages/FAQPage'
import GalleryPage from './pages/GalleryPage'
import InvitationPage from './pages/InvitationPage'
import NotFoundPage from './pages/NotFound'
import VenuePage from './pages/VenuePage'

// Single-wedding deployments can set VITE_DEFAULT_INVITE_SLUG so "/" opens
// the invitation directly; otherwise "/" resolves the published invitation
// from the database instead of linking to a placeholder slug.
const DEFAULT_SLUG = import.meta.env.VITE_DEFAULT_INVITE_SLUG as string | undefined

function RootRedirect() {
  const [slug, setSlug] = useState<string | null | undefined>(DEFAULT_SLUG)

  useEffect(() => {
    if (DEFAULT_SLUG) return
    let cancelled = false
    db.from<{ slug: string }>('invitations')
      .select('slug')
      .eq('is_published', true)
      .order('slug', { ascending: true })
      .limit(1)
      .then(({ data, error }) => {
        if (!cancelled) setSlug(error ? null : data?.[0]?.slug ?? null)
      })
    return () => {
      cancelled = true
    }
  }, [])

  if (slug === undefined) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-paper px-6 text-center">
        <p className="text-xs uppercase tracking-widest2 text-clay">Opening the invitation</p>
      </div>
    )
  }
  if (!slug) return <NotFoundPage />
  return <Navigate to={`/invite/${slug}`} replace />
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<RootRedirect />} />
      <Route path="/invite/:slug" element={<InvitationPage />} />
      <Route path="/invite/:slug/details" element={<DetailsPage />} />
      <Route path="/invite/:slug/venue" element={<VenuePage />} />
      <Route path="/invite/:slug/faq" element={<FAQPage />} />
      <Route path="/invite/:slug/gallery" element={<GalleryPage />} />
      {/* Admin-only guest manager (passcode-gated at the RPC level). */}
      <Route path="/admin" element={<AdminPage />} />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  )
}
