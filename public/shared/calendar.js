/** A booked journey as a calendar entry: a Google Calendar link and a standard .ics file. */
import { CLASSES, STATIONS } from './reference.js';

/** Epoch milliseconds -> "20270105T234500Z" */
const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g, '');

/** Passenger names are left out: a Google link hands these details to Google. */
function entry(b) {
  return {
    title: `Train ${b.trainNo} ${b.trainName}: ${STATIONS[b.from]} to ${STATIONS[b.to]}`,
    place: `${STATIONS[b.from]} railway station`,
    notes: `PNR ${b.pnr} · ${CLASSES[b.cls].name} (${b.cls}) · departs ${b.j.depT}, arrives ${b.j.arrT} (IST). Demonstration ticket from RailSetu, not valid for travel.`,
  };
}

export function googleCalendarUrl(b) {
  const { title, place, notes } = entry(b);
  return `https://calendar.google.com/calendar/render?${new URLSearchParams({
    action: 'TEMPLATE',
    text: title,
    dates: `${stamp(b.j.depMs)}/${stamp(b.j.arrMs)}`,
    location: place,
    details: notes,
  })}`;
}

/** Lines longer than 75 bytes must be folded, without splitting a character. */
function fold(line) {
  const size = (s) => new TextEncoder().encode(s).length;
  const lines = [''];
  for (const ch of line) {
    if (size(lines.at(-1) + ch) > 74) lines.push(' ');
    lines[lines.length - 1] += ch;
  }
  return lines.join('\r\n');
}
const text = (s) => s.replace(/[\\;,]/g, '\\$&').replace(/\n/g, '\\n');

/** The UID stays the same for a PNR, so importing twice updates the entry instead of adding another. */
export function icsFile(b, now = Date.now()) {
  const { title, place, notes } = entry(b);
  return (
    [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//RailSetu//Ticket//EN',
      'BEGIN:VEVENT',
      `UID:${b.pnr}@railsetu`,
      `DTSTAMP:${stamp(now)}`,
      `DTSTART:${stamp(b.j.depMs)}`,
      `DTEND:${stamp(b.j.arrMs)}`,
      `SUMMARY:${text(title)}`,
      `LOCATION:${text(place)}`,
      `DESCRIPTION:${text(notes)}`,
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `DESCRIPTION:${text(title)}`,
      'TRIGGER:-PT3H',
      'END:VALARM',
      'END:VEVENT',
      'END:VCALENDAR',
    ]
      .map(fold)
      .join('\r\n') + '\r\n'
  );
}
