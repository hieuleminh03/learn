import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { iconBody } from '../../src/components/icons';
import type { SyncDevice, SyncStatus } from '../../src/lib/types';
import { L, useLang, type Lang } from '../../src/islands/client/i18n';
import { toast } from '../../src/islands/client/toast';

interface CloudSyncStatus extends SyncStatus {
  cloudMode?: boolean;
  cloudUrl?: string;
  canAdmin?: boolean;
  role?: string;
}

interface PairResult {
  token: string;
  code: string;
  expiresAt: string;
  pairUrl: string;
  qrSvg: string;
}

interface OfflineEntry {
  key: string;
  title?: string;
  urls?: string[];
  bytes?: number;
  savedAt?: string;
}

interface ReleaseArtifactInfo {
  version: string;
  versionCode?: number;
  asset: string;
  size: number;
  sha256: string;
  downloadUrl: string;
  appSize?: number;
  appDownloadUrl?: string;
}

function compareSemverStr(a?: string | null, b?: string | null): number {
  const parse = (v?: string | null) => {
    const m = v?.trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)/);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  };
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i]! - pb[i]!;
  }
  return 0;
}

interface ReleaseFeed {
  available: boolean;
  version?: string;
  releasedAt?: string;
  notes?: string;
  desktop?: ReleaseArtifactInfo | null;
  android?: ReleaseArtifactInfo | null;
}

interface Props {
  initialStatus: CloudSyncStatus | null;
}

const fmtBytes = (n?: number) => {
  if (!n) return '';
  if (n >= 1048576) return `${(n / 1048576).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
};

const fmtRel = (iso: string | null | undefined, lang: Lang) => {
  if (!iso) return '—';
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return L(lang, 'just now', 'vừa xong');
  if (s < 3600) {
    const m = Math.round(s / 60);
    return L(lang, `${m}m ago`, `${m} phút trước`);
  }
  if (s < 86400) {
    const h = Math.round(s / 3600);
    return L(lang, `${h}h ago`, `${h} giờ trước`);
  }
  return iso.slice(0, 10);
};

const stateLabel = (state: string, lang: Lang): string => {
  if (state === 'offline') return L(lang, 'Offline', 'Ngoại tuyến');
  if (state === 'syncing') return L(lang, 'Syncing…', 'Đang đồng bộ…');
  if (state === 'pending') return L(lang, 'Pending changes', 'Có thay đổi chờ gửi');
  if (state === 'error') return L(lang, 'Sync issue', 'Lỗi đồng bộ');
  return L(lang, 'Synced', 'Đã đồng bộ');
};

export default function CloudSyncHub({ initialStatus }: Props) {
  const lang = useLang();
  const [status, setStatus] = useState<CloudSyncStatus | null>(initialStatus);
  const [syncState, setSyncState] = useState<string>(typeof window !== 'undefined' && navigator.onLine === false ? 'offline' : 'synced');
  const [pending, setPending] = useState<number>(0);
  const [lastSynced, setLastSynced] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);

  const [pair, setPair] = useState<PairResult | null>(null);
  const [pairBusy, setPairBusy] = useState(false);
  const [pairSecondsLeft, setPairSecondsLeft] = useState<number | null>(null);

  const [offlineList, setOfflineList] = useState<OfflineEntry[]>([]);
  const [cachingQueue, setCachingQueue] = useState(false);
  const [importing, setImporting] = useState(false);
  const [release, setRelease] = useState<ReleaseFeed | null>(null);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [desktopUpdateStatus, setDesktopUpdateStatus] = useState<string>('idle');
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const isAndroid = typeof window !== 'undefined' && Boolean(window.learnAndroid);
  const isDesktop = typeof window !== 'undefined' && Boolean(window.learnDesktop?.isDesktop);
  const liveOrigin = typeof window !== 'undefined' ? window.location.origin : (status?.cloudUrl ?? status?.localUrl ?? '');
  const canAdmin = status?.canAdmin ?? status?.isLoopback ?? true;

  const refreshStatus = useCallback(async () => {
    try {
      const r = await fetch('/api/sync/status', { credentials: 'same-origin' });
      if (r.ok) setStatus((await r.json()) as CloudSyncStatus);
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
    void fetch('/api/releases/latest', { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && typeof d === 'object') setRelease(d as ReleaseFeed);
      })
      .catch(() => {});
    if (window.learnDesktop?.getVersion) {
      void window.learnDesktop
        .getVersion()
        .then((v) => {
          if (v?.version) setAppVersion(v.version);
          if (v?.updateState?.status) setDesktopUpdateStatus(v.updateState.status);
        })
        .catch(() => {});
    } else if (window.learnAndroid?.getAppVersion) {
      try {
        const v = window.learnAndroid.getAppVersion();
        if (v) setAppVersion(v);
      } catch {}
    }
    const unsubDesktop = window.learnDesktop?.onUpdateState?.((st) => {
      if (st?.status) setDesktopUpdateStatus(st.status);
      if (st?.currentVersion) setAppVersion(st.currentVersion);
    });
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
      unsubDesktop?.();
      window.removeEventListener('learn:offline-change', onOff);
    };
  }, [refreshStatus, refreshOffline]);

  useEffect(() => {
    if (!pair?.expiresAt) {
      setPairSecondsLeft(null);
      return;
    }
    const tick = () => {
      const left = Math.max(0, Math.round((Date.parse(pair.expiresAt) - Date.now()) / 1000));
      setPairSecondsLeft(left);
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [pair]);

  const pairCountdownText =
    pairSecondsLeft === null
      ? ''
      : pairSecondsLeft <= 0
        ? L(lang, 'Expired', 'Đã hết hạn')
        : `${L(lang, 'Expires in', 'Hết hạn sau')} ${Math.floor(pairSecondsLeft / 60)}:${String(pairSecondsLeft % 60).padStart(2, '0')}`;

  async function doSyncNow() {
    if (syncing) return;
    setSyncing(true);
    setSyncState('syncing');
    try {
      const ok = window.learnSync?.syncNow ? await window.learnSync.syncNow() : navigator.onLine;
      await refreshStatus();
      await refreshOffline();
      const latest = window.learnSync?.getStatus?.();
      if (ok) {
        setLastSynced(latest?.lastSyncedAt || new Date().toISOString());
        setSyncState(navigator.onLine ? 'synced' : 'offline');
        window.learnAndroid?.haptic?.('confirm');
        toast(L(lang, 'Synced', 'Đã đồng bộ'));
      } else {
        setSyncState(latest ? (latest.online === false ? 'offline' : latest.state) : navigator.onLine ? 'error' : 'offline');
        toast(
          navigator.onLine ? L(lang, 'Sync failed', 'Đồng bộ thất bại') : L(lang, 'You are offline', 'Đang ngoại tuyến'),
          'error',
        );
      }
    } catch {
      setSyncState('error');
      toast(L(lang, 'Sync failed', 'Đồng bộ thất bại'), 'error');
    } finally {
      setSyncing(false);
    }
  }

  async function generatePair() {
    if (pairBusy) return;
    setPairBusy(true);
    try {
      const r = await fetch('/api/sync/pair', { method: 'POST', credentials: 'same-origin' });
      if (!r.ok) {
        const err = (await r.json().catch(() => null)) as { error?: string } | null;
        throw new Error(err?.error ?? `HTTP ${r.status}`);
      }
      setPair((await r.json()) as PairResult);
      window.learnAndroid?.haptic?.('tick');
    } catch (e) {
      toast((e as Error).message || L(lang, 'Could not generate pairing QR', 'Không tạo được mã QR ghép nối'), 'error');
    } finally {
      setPairBusy(false);
    }
  }

  async function revokeDevice(dev: SyncDevice) {
    try {
      const r = await fetch(`/api/sync/devices?id=${encodeURIComponent(dev.id)}`, { method: 'DELETE', credentials: 'same-origin' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      toast(L(lang, `Revoked ${dev.name}`, `Đã thu hồi quyền của ${dev.name}`));
      void refreshStatus();
    } catch {
      toast(L(lang, 'Could not revoke device', 'Không thu hồi được thiết bị'), 'error');
    }
  }

  async function cacheQueueOffline() {
    if (cachingQueue) return;
    setCachingQueue(true);
    try {
      const r = await fetch('/api/queue', { credentials: 'same-origin' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const raw = (await r.json()) as { docKey: string; title?: string }[] | { items?: { docKey: string; title?: string }[] };
      const items = Array.isArray(raw) ? raw : (raw.items ?? []);
      if (!items.length) {
        toast(L(lang, 'Your queue is empty', 'Hàng đợi đang trống'));
        return;
      }
      if (!window.learnSync?.saveOffline) {
        toast(L(lang, 'Offline cache unavailable in this browser', 'Trình duyệt không hỗ trợ lưu ngoại tuyến'), 'error');
        return;
      }
      for (const it of items) {
        await window.learnSync.saveOffline({ docKey: it.docKey, title: it.title });
      }
      await refreshOffline();
      window.learnAndroid?.haptic?.('confirm');
      toast(
        L(
          lang,
          `Cached ${items.length} queued ${items.length === 1 ? 'doc' : 'docs'} offline`,
          `Đã lưu ngoại tuyến ${items.length} tài liệu trong hàng đợi`,
        ),
      );
    } catch {
      toast(L(lang, 'Could not cache queue', 'Không lưu ngoại tuyến được hàng đợi'), 'error');
    } finally {
      setCachingQueue(false);
    }
  }

  async function removeOfflineItem(key: string) {
    try {
      await window.learnSync?.removeOffline?.(key);
      await refreshOffline();
      toast(L(lang, 'Removed offline copy', 'Đã xóa bản ngoại tuyến'));
    } catch {
      toast(L(lang, 'Could not remove offline copy', 'Không xóa được bản ngoại tuyến'), 'error');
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
        credentials: 'same-origin',
        body: JSON.stringify(parsed),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      toast(L(lang, 'Backup imported cleanly', 'Đã nhập bản sao lưu thành công'));
      void refreshStatus();
    } catch {
      toast(L(lang, 'Invalid backup file', 'Tệp sao lưu không hợp lệ'), 'error');
    } finally {
      setImporting(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  const copyText = (value: string, labelEn: string, labelVi: string) =>
    navigator.clipboard.writeText(value).then(
      () => toast(L(lang, `Copied ${labelEn}`, `Đã chép ${labelVi}`)),
      () => toast(L(lang, 'Copy failed', 'Không thể chép'), 'error'),
    );

  const cloudUrl = status?.cloudUrl || liveOrigin;
  const activeDevices = (status?.pairedDevices ?? []).filter((d) => !d.revokedAt);

  return (
    <div class="sync-hub">
      <section class="panel sync-card" aria-labelledby="sync-st-h">
        <div class="sync-head" style="width:100%;justify-content:space-between;align-items:center">
          <div>
            <p class="label" id="sync-st-h" style="margin-bottom:4px">
              {L(lang, 'Status', 'Trạng thái')}
            </p>
            <div class="sync-status-line">
              <span class="sync-dot" data-sync={syncState} />
              <strong>{stateLabel(syncState, lang)}</strong>
              {pending > 0 && <span class="count">· {L(lang, `${pending} pending`, `${pending} chờ gửi`)}</span>}
              {lastSynced && <span class="count">· {fmtRel(lastSynced, lang)}</span>}
            </div>
          </div>
          <div class="sync-head-acts">
            {isAndroid && (
              <button type="button" class="btn btn-sm" onClick={() => window.learnAndroid?.openServerSettings?.()}>
                {L(lang, 'Endpoints', 'Máy chủ')}
              </button>
            )}
            <button type="button" class="btn btn-primary btn-sm" disabled={syncing} onClick={() => void doSyncNow()}>
              <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('arrows-clockwise') }} />
              {syncing ? L(lang, 'Syncing…', 'Đang đồng bộ…') : L(lang, 'Sync now', 'Đồng bộ ngay')}
            </button>
          </div>
        </div>
      </section>

      <section class="panel sync-card" aria-labelledby="sync-pair-h">
        <div class="sync-head" style="width:100%;justify-content:space-between;align-items:center">
          <p class="label" id="sync-pair-h">
            {L(lang, 'Devices', 'Thiết bị')}
          </p>
          {canAdmin && (
            <button type="button" class="btn btn-sm" disabled={pairBusy} onClick={() => void generatePair()}>
              <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('qr-code') }} />
              {pairBusy
                ? L(lang, 'Generating…', 'Đang tạo…')
                : pair
                  ? L(lang, 'New QR', 'Mã QR mới')
                  : L(lang, 'Pair device', 'Ghép thiết bị')}
            </button>
          )}
        </div>

        {pair && (
          <div class="pair-box">
            <div class="pair-qr" aria-label={L(lang, 'Pairing QR code', 'Mã QR ghép nối')} dangerouslySetInnerHTML={{ __html: pair.qrSvg }} />
            <div class="pair-info">
              <p class="label">{pairCountdownText}</p>
              <div class="pair-code-row">
                <span class="pair-code mono">{pair.code}</span>
                <button type="button" class="btn btn-sm" onClick={() => void copyText(pair.code, 'code', 'mã')}>
                  {L(lang, 'Copy code', 'Chép mã')}
                </button>
                <button type="button" class="btn btn-sm" onClick={() => void copyText(pair.pairUrl, 'pair URL', 'liên kết')}>
                  {L(lang, 'Copy link', 'Chép liên kết')}
                </button>
              </div>
              <p class="count" style="word-break:break-all">
                {pair.pairUrl}
              </p>
            </div>
          </div>
        )}

        {cloudUrl && (
          <div class="sync-urls">
            <p class="label" style="margin-top:16px">
              {L(lang, 'Address', 'Địa chỉ')}
            </p>
            <ol class="rows" role="list">
              <li>
                <div class="row sync-url-row">
                  <span style="min-width:0">
                    <span class="row-title mono" style="display:block;font-size:13px">
                      {cloudUrl}
                    </span>
                  </span>
                  <button type="button" class="btn btn-sm" onClick={() => void copyText(cloudUrl, 'URL', 'địa chỉ')}>
                    {L(lang, 'Copy', 'Chép')}
                  </button>
                </div>
              </li>
            </ol>
          </div>
        )}

        <div style="margin-top:18px">
          <p class="label">
            <span>{L(lang, 'Paired', 'Đã ghép nối')}</span>
            <span class="count">{activeDevices.length}</span>
          </p>
          {activeDevices.length === 0 ? (
            <p class="muted" style="font-size:13px">
              {L(lang, 'No paired devices yet.', 'Chưa có thiết bị nào.')}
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
                      <span class="count">{fmtRel(d.lastSeenAt, lang)}</span>
                    </span>
                    {canAdmin && (
                      <button type="button" class="btn btn-danger btn-sm" onClick={() => void revokeDevice(d)}>
                        {L(lang, 'Revoke', 'Thu hồi')}
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>
      </section>

      <section class="panel sync-card" aria-labelledby="sync-off-h">
        <div class="sync-head" style="width:100%;justify-content:space-between;align-items:center">
          <p class="label" id="sync-off-h">
            {L(lang, 'Offline cache', 'Lưu ngoại tuyến')}
          </p>
          <button type="button" class="btn btn-sm" disabled={cachingQueue} onClick={() => void cacheQueueOffline()}>
            <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('cloud-down') }} />
            {cachingQueue ? L(lang, 'Caching…', 'Đang lưu…') : L(lang, 'Cache queue', 'Lưu hàng đợi')}
          </button>
        </div>

        {offlineList.length === 0 ? (
          <p class="muted" style="font-size:13px;margin-top:12px">
            {L(lang, 'No cached chapters yet.', 'Chưa lưu chương nào ngoại tuyến.')}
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
                      {item.urls ? L(lang, `${item.urls.length} files`, `${item.urls.length} tệp`) : L(lang, 'cached', 'đã lưu')}
                      {item.bytes ? ` · ${fmtBytes(item.bytes)}` : ''}
                      {item.savedAt ? ` · ${fmtRel(item.savedAt, lang)}` : ''}
                    </span>
                  </span>
                  <button
                    type="button"
                    class="icon-btn"
                    onClick={() => void removeOfflineItem(item.key)}
                    aria-label={L(lang, 'Remove offline copy', 'Xóa bản ngoại tuyến')}
                    title={L(lang, 'Remove', 'Xóa')}
                  >
                    <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('trash') }} />
                  </button>
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section class="panel sync-card" aria-labelledby="sync-bak-h">
        <div class="sync-head" style="width:100%;justify-content:space-between;align-items:center">
          <p class="label" id="sync-bak-h">
            {L(lang, 'Backup', 'Sao lưu')}
          </p>
          <div class="sync-head-acts">
            <a class="btn btn-sm" href="/api/sync/export" download>
              <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('download') }} />
              {L(lang, 'Export JSON', 'Xuất JSON')}
            </a>
            <button type="button" class="btn btn-sm" disabled={importing} onClick={() => fileRef.current?.click()}>
              <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('upload') }} />
              {importing ? L(lang, 'Importing…', 'Đang nhập…') : L(lang, 'Import JSON', 'Nhập JSON')}
            </button>
            <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={(e) => void handleImport((e.target as HTMLInputElement).files?.[0])} />
          </div>
        </div>
      </section>

      {(isDesktop || isAndroid || release?.available) && (
        <section class="panel sync-card" aria-labelledby="sync-apps-h">
          <div class="sync-head" style="width:100%;justify-content:space-between;align-items:center">
            <p class="label" id="sync-apps-h">
              <span>{L(lang, 'Apps', 'Ứng dụng')}</span>
              {appVersion && <span class="count mono">v{appVersion}</span>}
            </p>
            {(isDesktop || isAndroid) && (
              <button
                type="button"
                class="btn btn-sm"
                disabled={checkingUpdate}
                onClick={() => {
                  if (isDesktop && window.learnDesktop?.checkForUpdates) {
                    setCheckingUpdate(true);
                    void window.learnDesktop.checkForUpdates().finally(() => setCheckingUpdate(false));
                  } else if (isAndroid && window.learnAndroid?.checkForUpdates) {
                    window.learnAndroid.checkForUpdates();
                  }
                }}
              >
                {checkingUpdate ? L(lang, 'Checking…', 'Đang kiểm tra…') : L(lang, 'Check updates', 'Kiểm tra cập nhật')}
              </button>
            )}
          </div>
          {release?.available && (release.desktop || release.android) && (
            <ol class="rows" role="list" style="margin-top:14px">
              {release.desktop && (() => {
                const desk = release.desktop;
                const deskNewer = isDesktop && appVersion ? compareSemverStr(desk.version, appVersion) > 0 : false;
                const deltaBytes = desk.appSize && desk.appSize > 0 ? desk.appSize : desk.size;
                return (
                  <li>
                    <div class="row sync-url-row">
                      <span style="min-width:0">
                        <span class="row-title" style="display:block">
                          {isDesktop ? `Windows · v${desk.version}` : `${L(lang, 'Windows Installer', 'Bộ cài Windows')} · v${desk.version}`}
                        </span>
                        <span class="count mono">
                          {isDesktop
                            ? deskNewer
                              ? `${L(lang, 'Auto-update', 'Tự cập nhật')} · ${fmtBytes(deltaBytes)}`
                              : L(lang, 'Installed · Auto-updates enabled', 'Đã cài đặt · Tự động cập nhật')
                            : `Lib Setup.exe · ${fmtBytes(desk.size)}`}
                        </span>
                      </span>
                      {isDesktop ? (
                        deskNewer ? (
                          <button
                            type="button"
                            class="btn btn-primary btn-sm"
                            disabled={desktopUpdateStatus === 'downloading' || desktopUpdateStatus === 'applying'}
                            onClick={() => {
                              void window.learnDesktop?.installUpdate?.();
                            }}
                          >
                            {desktopUpdateStatus === 'downloading'
                              ? L(lang, 'Downloading…', 'Đang tải…')
                              : desktopUpdateStatus === 'applying'
                                ? L(lang, 'Restarting…', 'Đang khởi động lại…')
                                : desktopUpdateStatus === 'ready'
                                  ? L(lang, 'Restart to apply', 'Khởi động lại để áp dụng')
                                  : L(lang, 'Update & Restart', 'Cập nhật ngay')}
                          </button>
                        ) : (
                          <span class="count">{L(lang, 'Up to date', 'Đã mới nhất')}</span>
                        )
                      ) : (
                        <a class="btn btn-sm" href={desk.downloadUrl} download>
                          {L(lang, 'Download', 'Tải bộ cài')}
                        </a>
                      )}
                    </div>
                  </li>
                );
              })()}
              {release.android && (
                <li>
                  <div class="row sync-url-row">
                    <span style="min-width:0">
                      <span class="row-title" style="display:block">
                        Android · v{release.android.version}
                      </span>
                      <span class="count mono">
                        {release.android.asset} · {fmtBytes(release.android.size)}
                      </span>
                    </span>
                    <a class="btn btn-sm" href={release.android.downloadUrl} download>
                      {L(lang, 'Download', 'Tải xuống')}
                    </a>
                  </div>
                </li>
              )}
            </ol>
          )}
        </section>
      )}
    </div>
  );
}
