/** True while focus is in a text field, where single-key shortcuts must not fire. */
export function isTyping(e: Event): boolean {
  const t = e.target as HTMLElement | null;
  if (!t) return false;
  if (t.isContentEditable) return true;
  const tag = t.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (t as HTMLInputElement).type;
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color'].includes(type);
  }
  return false;
}

/** A plain key press: no Ctrl/Meta/Alt, not inside a text field. */
export const plainKey = (e: KeyboardEvent) => !e.ctrlKey && !e.metaKey && !e.altKey && !isTyping(e);

/** True when any overlay (palette, sheet, notes) currently owns the keyboard. */
export const overlayOpen = () => document.documentElement.hasAttribute('data-overlay');
