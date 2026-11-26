import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { iconBody } from '../components/icons';
import type { SyncDevice, SyncStatus } from '../lib/types';
import { toast } from './client/toast';

interface PairResult {
  token: string;
  code: string;
  expiresAt: string;
  pairUrl: string;
  qrSvg: string;
  urls?: { label?: string; url: string }[];
}

interface OfflineEntry {
  key: string;
  title?: string;
  urls?: string[];
  bytes?: number;
  savedAt?: string;
}

interface Props {
  initialStatus: SyncStatus | null;
}

const fmtBytes = (n?: number) => {
  if (!n) return '';
  if (n >= 1048576) return `${(n / 1048576).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
};

const fmtRel = (iso?: string | null) => {
  if (!iso) return '—';
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return iso.slice(0, 10);
};

export default function SyncHub({ initialStatus }: Props) {
  const [status, setStatus] = useState<SyncStatus | null>(initialStatus);
  const [syncState, setSyncState] = useState<string>(typeof window !== 'undefined' && navigator.onLine === false ? 'offline' : 'synced');
  const [pending, setPending] = useState<number>(0);
  const [lastSynced, setLastSynced] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);

  const [pair, setPair] = useState<PairResult | null>(null);
  const [pairBusy, setPairBusy] = useState(false);
  const [pairCountdown, setPairCountdown] = useState('');

  const [offlineList, setOfflineList] = useState<OfflineEntry[]>([]);
  const [cachingQueue, setCachingQueue] = useState(false);
  const [importing, setImporting] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const isAndroid = typeof window !== 'undefined' && Boolean(window.learnAndroid);

  const refreshStatus = useCallback(async () => {
    try {
      const r = await fetch('/api/sync/status');
      if (r.ok) setStatus((await r.json()) as SyncStatus);
    } catch {}
  }, []);

  const refreshOffline = useCallback(async () => {
    try {
      const list = (await window.learnSync?.listOffline?.()) ?? [];
      setOfflineList(list);
    } catch {}
  }, []);

  useEffect(() => {
    void refreshStatus();
    void refreshOffline();
    const st = window.learnSync?.getStatus?.();
    if (st) {
      setSyncState(st.online === false ? 'offline' : st.state);
      setPending(st.pendingCount);
      setLastSynced(st.lastSyncedAt);
    }
    const unsub = window.learnSync?.subscribe?.((next) => {
      setSyncState(next.online === false ? 'offline' : next.state);
      setPending(next.pendingCount);
      if (next.lastSyncedAt) setLastSynced(next.lastSyncedAt);
    });
    const onOff = () => void refreshOffline();
    window.addEventListener('learn:offline-change', onOff);
    return () => {
      unsub?.();
      window.removeEventListener('learn:offline-change', onOff);
    };
  }, [refreshStatus, refreshOffline]);

  useEffect(() => {
    if (!pair?.expiresAt) return;
    const tick = () => {
      const left = Math.max(0, Math.round((Date.parse(pair.expiresAt) - Date.now()) / 1000));
      if (left <= 0) {
        setPairCountdown('Expired');
        return;
      }
      const m = Math.floor(left / 60);
      const s = left % 60;
      setPairCountdown(`${m}:${String(s).padStart(2, '0')}`);
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [pair]);

  async function doSyncNow() {
    if (syncing) return;
    setSyncing(true);
    setSyncState('syncing');
    try {
      if (window.learnSync?.syncNow) await window.learnSync.syncNow();
      await refreshStatus();
      await refreshOffline();
      setLastSynced(new Date().toISOString());
      setSyncState(navigator.onLine ? 'synced' : 'offline');
      window.learnAndroid?.haptic?.('confirm');
      toast('Synced');
    } catch {
      setSyncState('error');
      toast('Sync failed', 'error');
    } finally {
      setSyncing(false);
    }
  }

  async function generatePair() {
    if (pairBusy) return;
    setPairBusy(true);
    try {
      const r = await fetch('/api/sync/pair', { method: 'POST' });
      if (!r.ok) {
        const err = (await r.json().catch(() => null)) as { error?: string } | null;
        throw new Error(err?.error ?? `HTTP ${r.status}`);
      }
      setPair((await r.json()) as PairResult);
      window.learnAndroid?.haptic?.('tick');
    } catch (e) {
      toast((e as Error).message || 'Could not start pairing', 'error');
    } finally {
      setPairBusy(false);
    }
  }

  async function revokeDevice(dev: SyncDevice) {
    try {
      const r = await fetch(`/api/sync/devices?id=${encodeURIComponent(dev.id)}`, { method: 'DELETE' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      toast(`Revoked ${dev.name}`);
      void refreshStatus();
    } catch {
      toast('Could not revoke device', 'error');
    }
  }

  async function cacheQueueOffline() {
    if (cachingQueue) return;
    setCachingQueue(true);
    try {
      const r = await fetch('/api/queue');
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const raw = (await r.json()) as { docKey: string; title?: string }[] | { items?: { docKey: string; title?: string }[] };
      const items = Array.isArray(raw) ? raw : (raw.items ?? []);
      if (!items.length) {
        toast('Your queue is empty');
        return;
      }
      if (!window.learnSync?.saveOffline) {
        toast('Offline cache unavailable in this browser', 'error');
        return;
      }
      for (const it of items) {
        await window.learnSync.saveOffline({ docKey: it.docKey, title: it.title });
      }
      await refreshOffline();
      window.learnAndroid?.haptic?.('confirm');
      toast(`Cached ${items.length} queued ${items.length === 1 ? 'doc' : 'docs'} offline`);
    } catch {
      toast('Could not cache queue', 'error');
    } finally {
      setCachingQueue(false);
    }
  }

  async function removeOfflineItem(key: string) {
    try {
      await window.learnSync?.removeOffline?.(key);
      await refreshOffline();
      toast('Removed offline copy');
    } catch {
      toast('Could not remove offline copy', 'error');
    }
  }

  async function handleImport(file: File | undefined) {
    if (!file || importing) return;
    setImporting(true);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      const r = await fetch('/api/sync/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      toast('Backup imported cleanly');
      void refreshStatus();
    } catch {
      toast('Invalid backup file', 'error');
    } finally {
      setImporting(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  const copyText = (value: string, label: string) =>
    navigator.clipboard.writeText(value).then(
      () => toast(`Copied ${label}`),
      () => toast('Copy failed', 'error'),
    );

  const remoteUrls: { label: string; url: string }[] = [];
  if (status?.tailscaleHttpsUrl) remoteUrls.push({ label: 'Tailscale HTTPS (5G / anywhere)', url: status.tailscaleHttpsUrl });
  if (status?.tailscaleIpUrl) remoteUrls.push({ label: 'Tailscale direct IP', url: status.tailscaleIpUrl });
  for (const lan of status?.lanUrls ?? []) remoteUrls.push({ label: 'Wi-Fi LAN (fastest at home)', url: lan });

  const activeDevices = (status?.pairedDevices ?? []).filter((d) => !d.revokedAt);

  return (
    <div class="sync-hub">
      {/* Status strip */}
      <section class="panel sync-card" aria-labelledby="sync-st-h">
        <div class="sync-head">
          <div>
            <p class="label" id="sync-st-h" style="margin-bottom:4px">
              Connection
            </p>
            <div class="sync-status-line">
              <span class="sync-dot" data-sync={syncState} />
              <strong style="text-transform:capitalize">{syncState}</strong>
              {pending > 0 && <span class="count">· {pending} pending changes</span>}
              {lastSynced && <span class="count">· last {fmtRel(lastSynced)}</span>}
              {status && <span class="count">· {status.remoteEnabled ? 'LAN/Tailscale active' : 'Local loopback only'}</span>}
            </div>
          </div>
          <div class="sync-head-acts">
            {isAndroid && (
              <button type="button" class="btn btn-sm" onClick={() => window.learnAndroid?.openServerSettings?.()}>
                Endpoints
              </button>
            )}
            <button type="button" class="btn btn-primary btn-sm" disabled={syncing} onClick={() => void doSyncNow()}>
              <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('arrows-clockwise') }} />
              {syncing ? 'Syncing…' : 'Sync now'}
            </button>
          </div>
        </div>
      </section>

      {/* Pair Phone (Desktop/Loopback) */}
      <section class="panel sync-card" aria-labelledby="sync-pair-h">
        <div class="sync-head">
          <div>
            <p class="label" id="sync-pair-h" style="margin-bottom:4px">
              Pair Android phone (Samsung Galaxy A14 5G)
            </p>
            <p class="muted" style="font-size:13.5px">
              Scan the QR code from your phone camera or enter the 6-character code on <code>/pair</code>. Loopback desktop stays frictionless.
            </p>
          </div>
          {status?.isLoopback !== false && (
            <button type="button" class="btn btn-sm" disabled={pairBusy} onClick={() => void generatePair()}>
              <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('qr-code') }} />
              {pairBusy ? 'Generating…' : pair ? 'Regenerate QR' : 'Generate pairing QR'}
            </button>
          )}
        </div>

        {pair && (
          <div class="pair-box">
            <div class="pair-qr" aria-label="Pairing QR code" dangerouslySetInnerHTML={{ __html: pair.qrSvg }} />
            <div class="pair-info">
              <p class="label">One-time pairing code · expires {pairCountdown}</p>
              <div class="pair-code-row">
                <span class="pair-code mono">{pair.code}</span>
                <button type="button" class="btn btn-sm" onClick={() => void copyText(pair.code, 'code')}>
                  Copy code
                </button>
                <button type="button" class="btn btn-sm" onClick={() => void copyText(pair.pairUrl, 'pair URL')}>
                  Copy link
                </button>
              </div>
              <p class="count" style="word-break:break-all">
                {pair.pairUrl}
              </p>
            </div>
          </div>
        )}

        {remoteUrls.length > 0 && (
          <div class="sync-urls">
            <p class="label" style="margin-top:16px">
              Reachable addresses
            </p>
            <ol class="rows" role="list">
              {remoteUrls.map((u) => (
                <li key={u.url}>
                  <div class="row sync-url-row">
                    <span style="min-width:0">
                      <span class="row-title mono" style="display:block;font-size:13px">
                        {u.url}
                      </span>
                      <span class="count">{u.label}</span>
                    </span>
                    <button type="button" class="btn btn-sm" onClick={() => void copyText(u.url, 'URL')}>
                      Copy
                    </button>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        )}

        <div style="margin-top:18px">
          <p class="label">
            <span>Paired devices</span>
            <span class="count">{activeDevices.length}</span>
          </p>
          {activeDevices.length === 0 ? (
            <p class="muted" style="font-size:13px">
              No paired devices yet.
            </p>
          ) : (
            <ol class="rows" role="list">
              {activeDevices.map((d) => (
                <li key={d.id}>
                  <div class="row sync-dev-row">
                    <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('device-mobile') }} />
                    <span style="min-width:0">
                      <span class="row-title" style="display:block">
                        {d.name}
                      </span>
                      <span class="count">
                        paired {fmtRel(d.createdAt)} · last seen {fmtRel(d.lastSeenAt)}
                      </span>
                    </span>
                    {status?.isLoopback !== false && (
                      <button type="button" class="btn btn-danger btn-sm" onClick={() => void revokeDevice(d)}>
                        Revoke
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>
      </section>

      {/* Offline Library */}
      <section class="panel sync-card" aria-labelledby="sync-off-h">
        <div class="sync-head">
          <div>
            <p class="label" id="sync-off-h" style="margin-bottom:4px">
              Offline library (this device)
            </p>
            <p class="muted" style="font-size:13.5px">
              Chapters and PDFs saved here open cleanly without network or when your PC is asleep.
            </p>
          </div>
          <button type="button" class="btn btn-sm" disabled={cachingQueue} onClick={() => void cacheQueueOffline()}>
            <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('cloud-down') }} />
            {cachingQueue ? 'Caching…' : 'Cache my Queue offline'}
          </button>
        </div>

        {offlineList.length === 0 ? (
          <p class="muted" style="font-size:13px;margin-top:12px">
            Nothing cached on this device yet. Click the cloud icon in any chapter or cache your reading queue above.
          </p>
        ) : (
          <ol class="rows" role="list" style="margin-top:14px">
            {offlineList.map((item) => (
              <li key={item.key}>
                <div class="row sync-off-row">
                  <span style="min-width:0">
                    <span class="row-title" style="display:block">
                      {item.title || item.key}
                    </span>
                    <span class="count">
                      {item.urls ? `${item.urls.length} files` : 'cached'}
                      {item.bytes ? ` · ${fmtBytes(item.bytes)}` : ''}
                      {item.savedAt ? ` · ${fmtRel(item.savedAt)}` : ''}
                    </span>
                  </span>
                  <button type="button" class="icon-btn" onClick={() => void removeOfflineItem(item.key)} aria-label="Remove offline copy" title="Remove">
                    <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('trash') }} />
                  </button>
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>

      {/* Backup */}
      <section class="panel sync-card" aria-labelledby="sync-bak-h">
        <div class="sync-head">
          <div>
            <p class="label" id="sync-bak-h" style="margin-bottom:4px">
              Backup &amp; restore
            </p>
            <p class="muted" style="font-size:13.5px">
              Full personal snapshot: progress, notes, bookmarks, highlights, flashcards, queue, practice, and reading activity.
            </p>
          </div>
          <div class="sync-head-acts">
            <a class="btn btn-sm" href="/api/sync/export" download>
              <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('download') }} />
              Export JSON
            </a>
            <button type="button" class="btn btn-sm" disabled={importing} onClick={() => fileRef.current?.click()}>
              <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('upload') }} />
              {importing ? 'Importing…' : 'Import JSON'}
            </button>
            <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={(e) => void handleImport((e.target as HTMLInputElement).files?.[0])} />
          </div>
        </div>
      </section>
    </div>
  );
}
