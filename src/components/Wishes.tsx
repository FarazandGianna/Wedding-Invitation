import { useCallback, useEffect, useState } from 'react'
import type { Invitation } from '../types/invitation'

interface Wish {
  id: string
  guest_name: string
  message: string
  created_at: string
}

/**
 * Guest wishes: a small message wall that any guest can add to. New wishes
 * stay hidden until the couple approves them in the admin, which keeps the
 * public page free of spam without asking guests to sign in.
 */
export default function Wishes({ invitation }: { invitation: Invitation }) {
  const [wishes, setWishes] = useState<Wish[]>([])
  const [name, setName] = useState('')
  const [message, setMessage] = useState('')
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle')
  const [error, setError] = useState('')

  const load = useCallback(() => {
    fetch(`/api/wishes?slug=${encodeURIComponent(invitation.slug)}`)
      .then((res) => res.json())
      .then((payload) => setWishes(Array.isArray(payload.data) ? payload.data : []))
      .catch(() => setWishes([]))
  }, [invitation.slug])

  useEffect(load, [load])

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (state === 'sending') return
    setState('sending')
    setError('')
    try {
      const res = await fetch('/api/wishes', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ slug: invitation.slug, name, message })
      })
      if (!res.ok) {
        const payload = await res.json().catch(() => ({}))
        setError(payload.error === 'INVALID_MESSAGE' ? 'Please write a few words first.' : 'That did not send. Please try again.')
        setState('error')
        return
      }
      setName('')
      setMessage('')
      setState('sent')
    } catch {
      setError('That did not send. Please try again.')
      setState('error')
    }
  }

  return (
    <section id="wishes" className="mx-auto max-w-2xl px-6 py-16 sm:py-20">
      <div className="text-center">
        <p className="text-xs uppercase tracking-widest2 text-clay">Guest Book</p>
        <h2 className="mt-4 font-serif text-3xl text-ink">Wishes for the couple</h2>
        <div className="mx-auto mt-5 h-px w-12 bg-line" />
      </div>

      {wishes.length > 0 && (
        <ul className="mt-10 space-y-6">
          {wishes.map((wish) => (
            <li key={wish.id} className="border-l border-gold/40 pl-5">
              <p className="font-serif text-lg leading-relaxed text-ink/90">{wish.message}</p>
              <p className="mt-2 text-[11px] uppercase tracking-widest2 text-clay">{wish.guest_name}</p>
            </li>
          ))}
        </ul>
      )}

      {state === 'sent' ? (
        <p className="mt-10 text-center text-sm text-ink/70">
          Thank you. Your wish will appear once it has been approved.
        </p>
      ) : (
        <form onSubmit={submit} className="mt-10 space-y-4">
          <label className="block">
            <span className="text-[11px] uppercase tracking-widest2 text-clay">Your name</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={80}
              required
              className="mt-1.5 w-full border border-line/50 bg-transparent px-3 py-2.5 text-sm text-ink outline-none transition-colors placeholder:text-ink/30 focus:border-gold/70"
              placeholder="Who is wishing"
            />
          </label>
          <label className="block">
            <span className="text-[11px] uppercase tracking-widest2 text-clay">Your wish</span>
            <textarea
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              maxLength={600}
              rows={3}
              required
              className="mt-1.5 w-full resize-none border border-line/50 bg-transparent px-3 py-2.5 text-sm text-ink outline-none transition-colors placeholder:text-ink/30 focus:border-gold/70"
              placeholder="A few words for Gianna and Faraz"
            />
          </label>
          {error && <p className="text-xs text-rose-300">{error}</p>}
          <button
            type="submit"
            disabled={state === 'sending'}
            className="inline-flex min-h-11 w-full items-center justify-center border border-gold/60 px-6 py-2.5 text-[11px] uppercase tracking-widest2 text-clay transition-colors hover:border-gold hover:text-gold disabled:opacity-50"
          >
            {state === 'sending' ? 'Sending' : 'Leave a wish'}
          </button>
        </form>
      )}
    </section>
  )
}
