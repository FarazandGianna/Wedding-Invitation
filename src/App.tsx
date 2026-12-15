import { Navigate, Route, Routes } from 'react-router-dom'
import AdminPage from './pages/AdminPage'
import DetailsPage from './pages/DetailsPage'
import FAQPage from './pages/FAQPage'
import GalleryPage from './pages/GalleryPage'
import GuestPage from './pages/GuestPage'
import InvitationPage from './pages/InvitationPage'
import NotFoundPage from './pages/NotFound'
import VenuePage from './pages/VenuePage'

// The public site is a single wedding, so the invitation lives at "/" and the
// extra pages use short paths. Admin stays at /admin.
export default function App() {
  return (
    <Routes>
      <Route path="/" element={<InvitationPage />} />
      <Route path="/details" element={<DetailsPage />} />
      <Route path="/venue" element={<VenuePage />} />
      <Route path="/faq" element={<FAQPage />} />
      <Route path="/gallery" element={<GalleryPage />} />
      <Route path="/guest" element={<GuestPage />} />
      <Route path="/admin" element={<AdminPage />} />
      {/* Old /invite/<slug> links land on the single public invitation. */}
      <Route path="/invite/*" element={<Navigate to="/" replace />} />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  )
}
