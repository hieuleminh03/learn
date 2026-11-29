// Standalone CSP-compliant bilingual client script for /pair (supports ?token=, 6-char pairing code, AND owner Passcode login).
import { applyDomI18n, getLang, L, setLang } from '../../src/islands/client/i18n';

const wrap = document.querySelector<HTMLElement>('.pair-wrap');
const form = document.getElementById('pairForm') as HTMLFormElement | null;
const codeGroup = document.getElementById('pairCodeGroup') as HTMLElement | null;
const passGroup = document.getElementById('pairPassGroup') as HTMLElement | null;
const codeInput = document.getElementById('pairCode') as HTMLInputElement | null;
const passInput = document.getElementById('pairPasscode') as HTMLInputElement | null;
const submitBtn = document.getElementById('pairSubmit') as HTMLButtonElement | null;
const guestBtn = document.getElementById('pairGuestBtn') as HTMLButtonElement | null;
const statusEl = document.getElementById('pairStatus');
const errorEl = document.getElementById('pairError');
const modeBtns = [...document.querySelectorAll<HTMLButtonElement>('[data-pair-mode]')];

const nextUrl = wrap?.dataset.next || '/';
const urlToken = wrap?.dataset.token || '';
let mode: 'passcode' | 'code' = (wrap?.dataset.defaultMode as 'passcode' | 'code') || 'passcode';

function guessDeviceName(): string {
  const w = window as unknown as { learnDesktop?: { isDesktop?: boolean }; learnAndroid?: unknown };
  if (w.learnDesktop?.isDesktop) return 'Lib Desktop';
  const ua = navigator.userAgent || '';
  if (w.learnAndroid || /LearnAndroid/i.test(ua)) {
    const m = ua.match(/Android [^;]+;\s*([^)]+?)\s*(?:Build\/|\))/i)?.[1]?.trim();
    return m ? `Lib · ${m.slice(0, 48)}` : 'Lib Android';
  }
  const model = ua.match(/Android [^;]+;\s*([^)]+?)\s*(?:Build\/|\))/i)?.[1]?.trim();
  if (model) return model.slice(0, 60);
  if (/Android/i.test(ua)) return 'Android Browser';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Windows/i.test(ua)) return 'Windows Browser';
  if (/Mac/i.test(ua)) return 'Mac Browser';
  return 'Web Browser';
}

function setStatus(msg: string | null) {
  if (!statusEl) return;
  if (msg) {
    statusEl.textContent = msg;
    statusEl.hidden = false;
  } else {
    statusEl.textContent = '';
    statusEl.hidden = true;
  }
}

function syncSubmitLabel() {
  if (!submitBtn) return;
  const lang = getLang();
  submitBtn.textContent = mode === 'passcode' ? L(lang, 'Sign in', 'Đăng nhập') : L(lang, 'Pair', 'Ghép nối');
}

function syncPairI18n() {
  const lang = getLang();
  applyDomI18n();
  syncSubmitLabel();
  document.title = `${L(lang, 'Sign in', 'Đăng nhập')} · lib`;
  document.querySelectorAll<HTMLButtonElement>('[data-lang-toggle]').forEach((b) => {
    const label = L(lang, 'Language: English (switch to Vietnamese)', 'Ngôn ngữ: Tiếng Việt (chuyển sang Tiếng Anh)');
    b.setAttribute('aria-label', label);
    b.title = label;
    b.dataset.activeLang = lang;
  });
}

function setMode(next: 'passcode' | 'code') {
  mode = next;
  for (const b of modeBtns) b.setAttribute('aria-selected', String(b.dataset.pairMode === next));
  if (codeGroup) codeGroup.hidden = next !== 'code';
  if (passGroup) passGroup.hidden = next !== 'passcode';
  if (errorEl) errorEl.hidden = true;
  if (!urlToken) setStatus(null);
  syncSubmitLabel();
  requestAnimationFrame(() => (next === 'passcode' ? passInput?.focus() : codeInput?.focus()));
}

modeBtns.forEach((b) => b.addEventListener('click', () => setMode(b.dataset.pairMode as 'passcode' | 'code')));

document.addEventListener('click', (e) => {
  const tEl = e.target as HTMLElement;
  if (tEl.closest('[data-lang-toggle]')) {
    const next = getLang() === 'vi' ? 'en' : 'vi';
    setLang(next);
    syncPairI18n();
  }
});

window.addEventListener('learn:lang', syncPairI18n);
window.addEventListener('pageshow', syncPairI18n);
window.addEventListener('storage', (e) => {
  if (e.key === 'lang') syncPairI18n();
});

function localizeServerError(raw: string | undefined, status: number): string {
  const lang = getLang();
  if (lang !== 'vi') return raw || `Sign-in failed (HTTP ${status})`;
  const low = (raw || '').toLowerCase();
  if (low.includes('invalid passcode')) return 'Sai mật mã.';
  if (low.includes('already used')) return 'Mã ghép nối đã được sử dụng.';
  if (low.includes('expired') || low.includes('invalid')) return 'Mã ghép nối không đúng hoặc đã hết hạn.';
  if (status === 429) return 'Quá nhiều lần thử. Vui lòng đợi một lát.';
  return `Đăng nhập thất bại (HTTP ${status}).`;
}

function showError(msg: string) {
  setStatus(null);
  if (errorEl) {
    errorEl.textContent = msg;
    errorEl.hidden = false;
  }
  if (form) form.hidden = false;
}

async function claim(payload: { token?: string; code?: string; passcode?: string; deviceName?: string }) {
  const lang = getLang();
  if (errorEl) errorEl.hidden = true;
  if (submitBtn) submitBtn.disabled = true;
  setStatus(L(lang, 'Signing in…', 'Đang đăng nhập…'));
  try {
    const res = await fetch('/api/sync/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(payload),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok || !data.ok) {
      showError(localizeServerError(data.error, res.status));
      return;
    }
    setStatus(L(getLang(), 'Signed in.', 'Đã đăng nhập.'));
    navigator.serviceWorker?.controller?.postMessage({ type: 'CLEAR_PAGE_CACHE' });
    window.location.replace(nextUrl);
  } catch {
    showError(L(getLang(), 'Connection failed.', 'Không thể kết nối máy chủ.'));
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

syncPairI18n();

if (urlToken) {
  void claim({ token: urlToken, deviceName: guessDeviceName() });
} else {
  setMode(mode);
}

codeInput?.addEventListener('input', () => {
  codeInput.value = codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
});

form?.addEventListener('submit', (e) => {
  e.preventDefault();
  const lang = getLang();
  const deviceName = guessDeviceName();
  if (mode === 'passcode') {
    const passcode = (passInput?.value ?? '').trim();
    if (!passcode) {
      showError(L(lang, 'Enter your owner passcode.', 'Nhập mật mã chủ sở hữu.'));
      passInput?.focus();
      return;
    }
    void claim({ passcode, deviceName });
    return;
  }
  const code = (codeInput?.value ?? '').trim().toUpperCase();
  if (code.length < 6) {
    showError(L(lang, 'Enter all 6 characters of the pairing code.', 'Nhập đủ 6 ký tự mã ghép nối.'));
    codeInput?.focus();
    return;
  }
  void claim({ code, deviceName });
});

guestBtn?.addEventListener('click', async () => {
  const lang = getLang();
  if (errorEl) errorEl.hidden = true;
  if (guestBtn) guestBtn.disabled = true;
  if (submitBtn) submitBtn.disabled = true;
  setStatus(L(lang, 'Opening library…', 'Đang vào thư viện…'));
  try {
    const res = await fetch('/api/sync/guest', {
      method: 'POST',
      credentials: 'same-origin',
    });
    if (!res.ok) {
      showError(L(lang, `Could not enter guest mode (HTTP ${res.status})`, `Không thể vào chế độ khách (HTTP ${res.status})`));
      return;
    }
    navigator.serviceWorker?.controller?.postMessage({ type: 'CLEAR_PAGE_CACHE' });
    window.location.replace(nextUrl);
  } catch {
    showError(L(lang, 'Connection failed.', 'Không thể kết nối máy chủ.'));
  } finally {
    if (guestBtn) guestBtn.disabled = false;
    if (submitBtn) submitBtn.disabled = false;
  }
});
