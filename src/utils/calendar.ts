import type { Invitation } from '../types/invitation'
import { zonedWallTimeToInstant } from './time'

/**
 * Builds a standards-compliant .ics calendar file for the wedding so guests
 * can add it to Apple Calendar, Google Calendar or Outlook in one tap.
 * Times are written in UTC, derived from the invitation's own timezone.
 */

const DEFAULT_DURATION_MINUTES = 240

function toIcsUtc(ms: number): string {
  return `${new Date(ms).toISOString().replace(/[-:]/g, '').split('.')[0]}Z`
}

function escapeText(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n')
}

export function buildWeddingIcs(invitation: Invitation, url?: string): string {
  const start = zonedWallTimeToInstant(invitation.wedding_date, invitation.wedding_time, invitation.timezone)
  if (Number.isNaN(start)) throw new Error('Invalid wedding date')

  const end = start + DEFAULT_DURATION_MINUTES * 60000
  const couple = [invitation.bride_name, invitation.groom_name].filter(Boolean).join(' & ')
  const summary = `${couple || 'Our'} - Wedding`
  const location = [invitation.venue_name, invitation.venue_address].filter(Boolean).join(', ')
  const description = [
    invitation.invitation_message ?? '',
    url ? `Invitation: ${url}` : ''
  ]
    .filter(Boolean)
    .join('\n\n')

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Wedding Invitation//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${invitation.slug}@wedding-invitation`,
    `DTSTAMP:${toIcsUtc(Date.now())}`,
    `DTSTART:${toIcsUtc(start)}`,
    `DTEND:${toIcsUtc(end)}`,
    `SUMMARY:${escapeText(summary)}`,
    location ? `LOCATION:${escapeText(location)}` : '',
    description ? `DESCRIPTION:${escapeText(description)}` : '',
    'BEGIN:VALARM',
    'TRIGGER:-P1D',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escapeText(summary)}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR'
  ].filter(Boolean)

  return lines.join('\r\n')
}

export function downloadWeddingIcs(invitation: Invitation, url?: string): void {
  const ics = buildWeddingIcs(invitation, url)
  const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' })
  const href = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = href
  link.download = `${invitation.slug}-wedding.ics`
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(href), 1000)
}
