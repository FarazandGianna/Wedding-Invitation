import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import './index.css'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {/* Clean paths: the invitation lives at "/", with /details, /venue,
        /faq, /gallery, /guest and /admin as sibling pages. The Worker falls
        back to index.html for unknown paths, so deep links work. */}
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>
)
