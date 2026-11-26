import { useEffect, useRef, useState } from 'preact/hooks';
import { iconBody } from '../components/icons';
import type { Card } from '../lib/types';
import { toast } from './client/toast';

export interface CardComposeDetail {
  id?: string;
  docKey?: string | null;
  docLabel?: string;
  front?: string;
  back?: string;
  onSaved?: (card: Card) => void;
}

interface Props {
  /** Default doc context when opened via shortcut `c` inside the reader. */
  defaultDocKey?: string | null;
  defaultDocLabel?: string;
}

const apiFetch = (input: RequestInfo | URL, init?: RequestInit) =>
  window.learnSync ? window.learnSync.apiFetch(input, init) : fetch(input, init);

/** Clean modal for creating or editing a flashcard (supports Markdown + KaTeX/Shiki preview). */
export default function CardComposer({ defaultDocKey = null, defaultDocLabel }: Props) {
  const [open, setOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [docKey, setDocKey] = useState<string | null>(defaultDocKey);
  const [docLabel, setDocLabel] = useState<string | undefined>(defaultDocLabel);
  const [front, setFront] = useState('');
  const [back, setBack] = useState('');
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  const [previewFront, setPreviewFront] = useState('');
  const [previewBack, setPreviewBack] = useState('');
  const [previewBusy, setPreviewBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const onSavedRef = useRef<((card: Card) => void) | undefined>(undefined);
  const frontRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const onCompose = (e: Event) => {
      const d = (e as CustomEvent<CardComposeDetail | undefined>).detail ?? {};
      setEditId(d.id ?? null);
      setDocKey(d.docKey !== undefined ? d.docKey : defaultDocKey);
      setDocLabel(d.docLabel ?? defaultDocLabel);
      setFront(d.front ?? '');
      setBack(d.back ?? '');
      setTab('write');
      setPreviewFront('');
      setPreviewBack('');
      onSavedRef.current = d.onSaved;
      setOpen(true);
    };
    const closeOther = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== 'card-modal') setOpen(false);
    };
    window.addEventListener('card:compose', onCompose);
    window.addEventListener('overlays:close', closeOther);
    return () => {
      window.removeEventListener('card:compose', onCompose);
      window.removeEventListener('overlays:close', closeOther);
    };
  }, [defaultDocKey, defaultDocLabel]);

  useEffect(() => {
    const root = document.documentElement;
    if (open) {
      window.dispatchEvent(new CustomEvent('overlays:close', { detail: 'card-modal' }));
      root.setAttribute('data-overlay', 'card-modal');
      requestAnimationFrame(() => frontRef.current?.focus());
    } else if (root.getAttribute('data-overlay') === 'card-modal') {
      root.removeAttribute('data-overlay');
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        void submit();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, front, back, editId, docKey, saving]);

  async function renderMd(md: string): Promise<string> {
    if (!md.trim()) return '<p class="faint">(Empty)</p>';
    const r = await fetch('/api/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ markdown: md }),
    });
    if (!r.ok) return `<p>${md.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c]!)}</p>`;
    const d = (await r.json()) as { html?: string };
    return d.html || '<p class="faint">(Empty)</p>';
  }

  async function openPreview() {
    setTab('preview');
    setPreviewBusy(true);
    try {
      const [f, b] = await Promise.all([renderMd(front), renderMd(back)]);
      setPreviewFront(f);
      setPreviewBack(b);
    } finally {
      setPreviewBusy(false);
    }
  }

  async function submit() {
    const f = front.trim();
    const b = back.trim();
    if (!f || !b || saving) {
      if (!f || !b) toast('Fill in both front and back', 'error');
      return;
    }
    setSaving(true);
    try {
      const method = editId ? 'PATCH' : 'POST';
      const payload = editId ? { id: editId, front: f, back: b } : { docKey, front: f, back: b };
      const r = await apiFetch('/api/cards', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const saved = (await r.json()) as Card;
      window.learnAndroid?.haptic?.('confirm');
      toast(editId ? 'Card updated' : 'Card added');
      onSavedRef.current?.(saved);
      window.dispatchEvent(new CustomEvent('learn:cards-changed', { detail: saved }));
      setOpen(false);
    } catch {
      toast('Could not save card', 'error');
    } finally {
      setSaving(false);
    }
  }

  if (!open) return null;

  return (
    <div class="modal-root" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div class="modal overlay" role="dialog" aria-modal="true" aria-labelledby="cardModalTitle">
        <div class="modal-head">
          <div style="display:flex;align-items:center;gap:10px;min-width:0">
            <h2 id="cardModalTitle">{editId ? 'Edit flashcard' : 'New flashcard'}</h2>
            <div class="tabs" role="tablist" aria-label="Mode">
              <button type="button" role="tab" aria-selected={tab === 'write'} onClick={() => setTab('write')}>
                Write
              </button>
              <button type="button" role="tab" aria-selected={tab === 'preview'} onClick={() => void openPreview()}>
                Preview
              </button>
            </div>
          </div>
          <button type="button" class="icon-btn" onClick={() => setOpen(false)} aria-label="Close">
            <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('x') }} />
          </button>
        </div>

        <div class="modal-body">
          {docLabel && (
            <p class="kicker" style="margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
              Linked · {docLabel}
            </p>
          )}
          {tab === 'write' ? (
            <>
              <label style="display:grid;gap:6px">
                <span class="label" style="margin:0">
                  Prompt (front)
                </span>
                <textarea
                  ref={frontRef}
                  class="textarea mono"
                  rows={3}
                  value={front}
                  onInput={(e) => setFront((e.target as HTMLTextAreaElement).value)}
                  placeholder="Question, term, or theorem… (Markdown, $math$, `code`)"
                />
              </label>
              <label style="display:grid;gap:6px">
                <span class="label" style="margin:0">
                  Answer (back)
                </span>
                <textarea
                  class="textarea mono"
                  rows={5}
                  value={back}
                  onInput={(e) => setBack((e.target as HTMLTextAreaElement).value)}
                  placeholder="Concise explanation, proof sketch, or code snippet…"
                />
              </label>
            </>
          ) : (
            <div style="display:grid;gap:14px">
              <div class="panel" style="padding:14px 16px">
                <p class="label">Front</p>
                <div class="prose" style="font-size:15.5px" dangerouslySetInnerHTML={{ __html: previewBusy ? '<p class="faint">Rendering…</p>' : previewFront }} />
              </div>
              <div class="panel" style="padding:14px 16px">
                <p class="label">Back</p>
                <div class="prose" style="font-size:15.5px" dangerouslySetInnerHTML={{ __html: previewBusy ? '<p class="faint">Rendering…</p>' : previewBack }} />
              </div>
            </div>
          )}
        </div>

        <div class="modal-foot">
          <span class="count" style="margin-right:auto">
            Ctrl ↵ to save
          </span>
          <button type="button" class="btn btn-ghost" onClick={() => setOpen(false)}>
            Cancel
          </button>
          <button type="button" class="btn btn-primary" disabled={saving || !front.trim() || !back.trim()} onClick={() => void submit()}>
            {saving ? 'Saving…' : editId ? 'Save changes' : 'Add card'}
          </button>
        </div>
      </div>
    </div>
  );
}
