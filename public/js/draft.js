/** Passenger details being typed, kept in this tab only until the booking is made or the user signs out. */
import { S } from './ui.js';

const KEY = 'rs_draft';

export const saveDraft = (draft) =>
  sessionStorage.setItem(KEY, JSON.stringify({ ...draft, user: S.user.id }));
export const clearDraft = () => sessionStorage.removeItem(KEY);
export function loadDraft() {
  try {
    const draft = JSON.parse(sessionStorage.getItem(KEY));
    return draft?.user === S.user.id && draft.pax?.length ? draft : null;
  } catch {
    return null;
  }
}
