/**
 * Frontend PermissionGate — sunucudan gelen izin listesi ile UI görünürlüğü
 * Not: Gizleme yeterli değil; API tarafında da guard zorunlu.
 */
let permissionKeys = new Set();
let isSuperAdmin = false;

export function setPermissions(keys = [], superAdmin = false) {
  permissionKeys = new Set(keys);
  isSuperAdmin = Boolean(superAdmin);
  applyPermissionGate();
}

export function hasPermission(key) {
  if (isSuperAdmin) return true;
  return permissionKeys.has(key);
}

export function hasAnyPermission(keys = []) {
  if (isSuperAdmin) return true;
  return keys.some((k) => permissionKeys.has(k));
}

export function applyPermissionGate() {
  document.querySelectorAll('[data-perm]').forEach((el) => {
    const raw = el.getAttribute('data-perm');
    const keys = raw.split('|').map((s) => s.trim()).filter(Boolean);
    const mode = el.getAttribute('data-perm-mode') || 'any';
    const allowed = mode === 'all'
      ? keys.every((k) => hasPermission(k))
      : hasAnyPermission(keys);
    el.hidden = !allowed;
    if (!allowed) el.setAttribute('aria-hidden', 'true');
    else el.removeAttribute('aria-hidden');
  });
}

export async function loadSessionPermissions() {
  try {
    const res = await fetch('/api/auth/me', { credentials: 'include' });
    if (!res.ok) return null;
    const data = await res.json();
    setPermissions(data.permissions || [], data.user?.isSuperAdmin);
    return data;
  } catch {
    return null;
  }
}
