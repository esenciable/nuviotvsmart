// Portal host rotation. A retired host answers `portal200001` (版本已停止使用) to
// EVERY client while the cached config still points at it. The web app recovers
// by itself (the config and the session are re-read at runtime), but every
// failing call used to open its own attempt — on the device that produced three
// rounds in four seconds and dirtied the log. This module owns the two pieces
// that close that hole:
//
//   - the typed stale-config failure (`MagisStaleConfigError`) with the
//     user-facing copy, so the screens can say WHY the list is empty, and
//   - a WINDOW GUARD: the first `portal200001` opens a window (60 s by default)
//     for the whole app client; every call inside it fails immediately without
//     touching the portal. After the window, or when the config/hosts change, a
//     new attempt is allowed.
//
// Time is injected (`now`), never read from Date.now() in here: the guard is
// exercised by tests with a fake clock.

// The measured answer of a retired host.
export const MAGIS_STALE_CONFIG_CODE = "portal200001";
export const MAGIS_STALE_CONFIG_ERROR_TEXT = "版本已停止使用";
export const MAGIS_STALE_CONFIG_WINDOW_MS = 60000;

// User-facing copy. Readable on a TV: no portal code, no Chinese payload, and
// never a generic connection error — it names the outdated service and the
// automatic retry.
export const MAGIS_STALE_CONFIG_USER_TEXT =
  "El servicio de TV está desactualizado: el portal rechazó la conexión. Se reintentará automáticamente con la configuración nueva.";
export const MAGIS_STALE_CONFIG_GUARDED_USER_TEXT =
  "El servicio de TV está desactualizado. Se reintentará automáticamente en unos segundos.";

// The typed failure. It keeps `returnCode`/`errorMessage` so existing callers
// that read the portal code keep working, and adds the user copy plus whether
// the guard (not this caller) owns the current window.
export class MagisStaleConfigError extends Error {
  constructor({
    returnCode = MAGIS_STALE_CONFIG_CODE,
    errorMessage = "",
    guarded = false,
    retryAfterMs = 0
  } = {}) {
    super(
      guarded
        ? `Magis stale config ${returnCode}: guard active for ${Math.max(0, Math.round(retryAfterMs / 1000))}s`
        : `Magis portal error ${returnCode}: ${errorMessage || ""}`.trim()
    );
    this.name = "MagisStaleConfigError";
    this.returnCode = String(returnCode);
    this.errorMessage = String(errorMessage || "");
    this.guarded = Boolean(guarded);
    this.retryAfterMs = Math.max(0, Number(retryAfterMs) || 0);
    this.userMessage = this.guarded
      ? MAGIS_STALE_CONFIG_GUARDED_USER_TEXT
      : MAGIS_STALE_CONFIG_USER_TEXT;
  }
}

// Stable identity of the portal config the window was opened for: hosts plus the
// version headers. New hosts (or a new app version header) are a NEW attempt.
export function magisConfigFingerprint(config) {
  const hosts = Array.isArray(config?.hosts) ? config.hosts.map((host) => String(host)) : [];
  return [
    hosts.join(","),
    String(config?.appId ?? ""),
    String(config?.apkVerHeader ?? ""),
    String(config?.spkgVer ?? "")
  ].join("|");
}

// One guard per app client (the portal optionally shares it, so a client
// rebuilt by the recovery stays inside the same window).
export function createStaleConfigGuard({
  now = () => Date.now(),
  windowMs = MAGIS_STALE_CONFIG_WINDOW_MS
} = {}) {
  let mark = null; // { fingerprint, until }

  function remainingMs(config) {
    if (!mark) return 0;
    if (magisConfigFingerprint(config) !== mark.fingerprint) return 0; // config/hosts changed
    const left = mark.until - Number(now());
    return left > 0 ? left : 0;
  }

  return {
    windowMs,
    fingerprint: magisConfigFingerprint,
    remainingMs,
    isActive(config) {
      return remainingMs(config) > 0;
    },
    // Opens the window. Returns TRUE for the detection that opened it (the one
    // recovery allowed per window) and FALSE when the window was already open,
    // so a concurrent caller never runs a second recovery.
    markStale(config) {
      const fingerprint = magisConfigFingerprint(config);
      const alreadyOpen = remainingMs(config) > 0;
      if (!alreadyOpen) {
        mark = { fingerprint, until: Number(now()) + windowMs };
      }
      return !alreadyOpen;
    },
    clear() {
      mark = null;
    }
  };
}

// Reads the stale-config failure out of anything the data layer may hand over
// (Error, `{ returnCode, errorMessage }`, or a detail string). Returns null when
// the value is not a stale-config failure.
export function readStaleConfigFailure(value) {
  if (!value) return null;
  const code = String(value?.returnCode ?? "");
  const message = String(value?.message ?? value ?? "");
  const stale =
    code === MAGIS_STALE_CONFIG_CODE ||
    message.includes(MAGIS_STALE_CONFIG_CODE) ||
    message.includes(MAGIS_STALE_CONFIG_ERROR_TEXT);
  if (!stale) return null;
  const guarded = Boolean(value?.guarded);
  return {
    code: MAGIS_STALE_CONFIG_CODE,
    guarded,
    text: guarded ? MAGIS_STALE_CONFIG_GUARDED_USER_TEXT : MAGIS_STALE_CONFIG_USER_TEXT
  };
}

export function isStaleConfigFailure(value) {
  return Boolean(readStaleConfigFailure(value));
}

// The user-facing text of a data-layer failure: the stale-config copy when the
// failure IS a retired host, the original message otherwise (never re-worded).
export function describeMagisFailure(value, fallback = "unknown failure") {
  const stale = readStaleConfigFailure(value);
  if (stale) return stale.text;
  const text = value instanceof Error ? value.message : String(value ?? "");
  return text || String(fallback || "unknown failure");
}
