// Standalone CSP-compliant client script for /pair (supports ?token=, 6-char pairing code, AND owner Passcode login).
const wrap = document.querySelector<HTMLElement>('.pair-wrap');
const form = document.getElementById('pairForm') as HTMLFormElement | null;
const codeGroup = document.getElementById('pairCodeGroup') as HTMLElement | null;
const passGroup = document.getElementById('pairPassGroup') as HTMLElement | null;
const codeInput = document.getElementById('pairCode') as HTMLInputElement | null;
const passInput = document.getElementById('pairPasscode') as HTMLInputElement | null;
const nameInput = document.getElementById('pairName') as HTMLInputElement | null;
const submitBtn = document.getElementById('pairSubmit') as HTMLButtonElement | null;
const statusEl = document.getElementById('pairStatus');
const errorEl = document.getElementById('pairError');
const modeBtns = [...document.querySelectorAll<HTMLButtonElement>('[data-pair-mode]')];

const nextUrl = wrap?.dataset.next || '/';
const urlToken = wrap?.dataset.token || '';
let mode: 'passcode' | 'code' = (wrap?.dataset.defaultMode as 'passcode' | 'code') || 'passcode';

function guessDeviceName(): string {
  const ua = navigator.userAgent || '';
  const model = ua.match(/Android [^;]+;\s*([^)]+?)\s*(?:Build\/|\))/i)?.[1]?.trim();
  if (model) return model.slice(0, 60);
  if (/Android/i.test(ua)) return 'Android Phone';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Windows/i.test(ua)) return 'Windows Browser';
  if (/Mac/i.test(ua)) return 'Mac Browser';
  return 'Web Browser';
}

if (nameInput && !nameInput.value) {
  nameInput.value = guessDeviceName();
}

function setMode(next: 'passcode' | 'code') {
  mode = next;
  for (const b of modeBtns) b.setAttribute('aria-selected', String(b.dataset.pairMode === next));
  if (codeGroup) codeGroup.hidden = next !== 'code';
  if (passGroup) passGroup.hidden = next !== 'passcode';
  if (errorEl) errorEl.hidden = true;
  if (statusEl && !urlToken) {
    statusEl.textContent =
      next === 'passcode'
        ? 'Enter your owner passcode to sign in on this device.'
        : 'Enter the 6-character pairing code generated under Sync → Pair phone.';
  }
  if (submitBtn) submitBtn.textContent = next === 'passcode' ? 'Sign in' : 'Pair device';
  requestAnimationFrame(() => (next === 'passcode' ? passInput?.focus() : codeInput?.focus()));
}

modeBtns.forEach((b) => b.addEventListener('click', () => setMode(b.dataset.pairMode as 'passcode' | 'code')));

function showError(msg: string) {
  if (errorEl) {
    errorEl.textContent = msg;
    errorEl.hidden = false;
  }
  if (form) form.hidden = false;
}

async function claim(payload: { token?: string; code?: string; passcode?: string; deviceName?: string }) {
  if (errorEl) errorEl.hidden = true;
  if (submitBtn) submitBtn.disabled = true;
  if (statusEl) statusEl.textContent = 'Signing in…';
  try {
    const res = await fetch('/api/sync/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(payload),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok || !data.ok) {
      showError(data.error || `Sign-in failed (HTTP ${res.status})`);
      if (statusEl) {
        statusEl.textContent =
          mode === 'passcode'
            ? 'Check your owner passcode and try again.'
            : 'Enter a fresh 6-character code from Sync on your PC.';
      }
      return;
    }
    if (statusEl) statusEl.textContent = 'Signed in. Opening learn…';
    window.location.replace(nextUrl);
  } catch {
    showError('Could not reach the learn cloud service. Check your connection and try again.');
    if (statusEl) statusEl.textContent = 'Connection error.';
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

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
  const deviceName = (nameInput?.value ?? '').trim() || guessDeviceName();
  if (mode === 'passcode') {
    const passcode = (passInput?.value ?? '').trim();
    if (!passcode) {
      showError('Enter your owner passcode.');
      passInput?.focus();
      return;
    }
    void claim({ passcode, deviceName });
    return;
  }
  const code = (codeInput?.value ?? '').trim().toUpperCase();
  if (code.length < 6) {
    showError('Enter all 6 characters of the pairing code.');
    codeInput?.focus();
    return;
  }
  void claim({ code, deviceName });
});
