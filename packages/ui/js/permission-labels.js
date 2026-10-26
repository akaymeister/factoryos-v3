'use strict';

/**
 * Permission UI labels — teknik key yerine insan tarafından okunur başlıklar.
 * Gate 3A.1B — backend perm_key değişmez; yalnızca admin UI.
 */

/** @type {Record<string, string>} perm_key → i18n key */
export const PERMISSION_LABEL_KEYS = {
  'module.admin': 'admin.perm_label.module_admin',
  'admin.hub.view': 'admin.perm_label.admin_hub_view',
  'admin.users.view': 'admin.perm_label.admin_users_view',
  'admin.users.manage': 'admin.perm_label.admin_users_manage',
  'admin.permissions.view': 'admin.perm_label.admin_permissions_view',
  'admin.permissions.manage': 'admin.perm_label.admin_permissions_manage',
  'admin.registry.view': 'admin.perm_label.admin_registry_view',
  'admin.registry.manage': 'admin.perm_label.admin_registry_manage',
  'admin.settings.view': 'admin.perm_label.admin_settings_view',
  'admin.settings.manage': 'admin.perm_label.admin_settings_manage',
  'admin.migrations.view': 'admin.perm_label.admin_migrations_view',
  'admin.migrations.run': 'admin.perm_label.admin_migrations_run',
  'admin.backup.view': 'admin.perm_label.admin_backup_view',
  'admin.backup.manage': 'admin.perm_label.admin_backup_manage',
  'admin.logs.view': 'admin.perm_label.admin_logs_view',
  'admin.telegram.view': 'admin.perm_label.admin_telegram_view',
  'module.core': 'admin.perm_label.module_core',
  'core.home.view': 'admin.perm_label.core_home_view',
  'system.money.view': 'admin.perm_label.system_money_view',
  'system.money.manage': 'admin.perm_label.system_money_manage',
  'module.projects': 'admin.perm_label.module_projects',
  'projects.hub.view': 'admin.perm_label.projects_hub_view',
  'projects.view': 'admin.perm_label.projects_view',
  'projects.create': 'admin.perm_label.projects_create',
  'projects.edit': 'admin.perm_label.projects_edit',
  'projects.archive': 'admin.perm_label.projects_archive',
  'projects.status.change': 'admin.perm_label.projects_status_change'
};

/** @type {Set<string>} */
export const CRITICAL_PERMISSION_KEYS = new Set([
  'module.admin',
  'admin.users.manage',
  'admin.permissions.manage',
  'admin.registry.manage',
  'admin.settings.manage',
  'system.money.manage',
  'module.core'
]);

const UI_GROUP_ORDER = [
  'admin_panel',
  'user_management',
  'permission_management',
  'registry',
  'system_settings',
  'money',
  'backup',
  'migration',
  'core',
  'projects',
  'other'
];

const UI_GROUP_I18N = {
  admin_panel: 'admin.permissions.group_admin_panel',
  user_management: 'admin.permissions.group_user_management',
  permission_management: 'admin.permissions.group_permission_management',
  registry: 'admin.permissions.group_registry',
  system_settings: 'admin.permissions.group_system_settings',
  money: 'admin.permissions.group_money',
  backup: 'admin.permissions.group_backup',
  migration: 'admin.permissions.group_migration',
  core: 'admin.permissions.group_core',
  projects: 'admin.permissions.group_projects',
  other: 'admin.permissions.permission_groups'
};

const MODULE_GROUP_PREFIX = 'module:';

/**
 * Yeni izinler özel bir admin grubuna düşmezse modül kartına gider.
 * Kart başlığı `module.{moduleKey}.name` ile sistem dilinden okunur.
 * @param {string} permKey
 * @returns {string}
 */
export function permissionModuleKey(permKey) {
  const parts = String(permKey).split('.');
  if (parts[0] === 'module' && parts[1]) return parts[1];
  return parts[0] || 'other';
}

function moduleDisplayName(moduleKey, t) {
  const i18nKey = `module.${moduleKey}.name`;
  const label = t(i18nKey);
  if (label && label !== i18nKey) return label;
  return moduleKey;
}

function translatedToken(token, t, prefer) {
  const keys = prefer === 'action'
    ? [`admin.perm_action.${token}`, `admin.perm_resource.${token}`]
    : [`admin.perm_resource.${token}`, `admin.perm_action.${token}`];
  for (const i18nKey of keys) {
    const label = t(i18nKey);
    if (label && label !== i18nKey) return label;
  }
  return null;
}

/**
 * @param {string} permKey
 * @returns {string}
 */
export function resolvePermissionUIGroup(permKey) {
  const k = String(permKey);
  if (k === 'module.admin' || k === 'admin.hub.view' || k === 'admin.logs.view' || k === 'admin.telegram.view') return 'admin_panel';
  if (k.startsWith('admin.users.')) return 'user_management';
  if (k.startsWith('admin.permissions.')) return 'permission_management';
  if (k.startsWith('admin.registry.')) return 'registry';
  if (k.startsWith('admin.settings.')) return 'system_settings';
  if (k.startsWith('system.money.')) return 'money';
  if (k.startsWith('admin.backup.')) return 'backup';
  if (k.startsWith('admin.migrations.')) return 'migration';
  if (k === 'module.core' || k.startsWith('core.')) return 'core';
  if (k === 'module.projects' || k.startsWith('projects.')) return 'projects';
  return `${MODULE_GROUP_PREFIX}${permissionModuleKey(k)}`;
}

/**
 * @param {string} key
 * @param {(k: string) => string} t
 * @returns {string}
 */
export function inferPermissionLabel(key, t) {
  const parts = String(key).split('.');
  if (parts[0] === 'module' && parts[1]) {
    return `${moduleDisplayName(parts[1], t)} — ${t('admin.perm_action.module')}`;
  }
  const rest = parts.slice(1);
  if (!rest.length) return moduleDisplayName(parts[0], t);
  const labels = rest.map((token, index) => {
    const prefer = index === rest.length - 1 ? 'action' : 'resource';
    return translatedToken(token, t, prefer) || token.replace(/_/g, ' ');
  });
  return labels.join(' — ');
}

/**
 * @param {string} key
 * @param {(k: string) => string} t
 * @returns {string}
 */
export function getPermissionLabel(key, t) {
  const i18nKey = PERMISSION_LABEL_KEYS[key];
  if (i18nKey) {
    const label = t(i18nKey);
    if (label && label !== i18nKey) return label;
  }
  return inferPermissionLabel(key, t);
}

/**
 * @param {string} key
 * @returns {string}
 */
export function getPermissionTechnicalKey(key) {
  return String(key);
}

/**
 * @param {string} key
 * @returns {'admin_access'|'system_risk'|'critical'|null}
 */
export function getCriticalBadgeType(key) {
  if (key === 'module.admin' || key === 'module.core') return 'admin_access';
  if (
    key === 'admin.users.manage'
    || key === 'admin.permissions.manage'
    || key === 'admin.registry.manage'
    || key === 'admin.settings.manage'
    || key === 'system.money.manage'
  ) {
    return 'system_risk';
  }
  if (CRITICAL_PERMISSION_KEYS.has(key)) return 'critical';
  return null;
}

/**
 * @param {'admin_access'|'system_risk'|'critical'} type
 * @param {(k: string) => string} t
 * @returns {string}
 */
export function getCriticalBadgeLabel(type, t) {
  if (type === 'admin_access') return t('admin.permissions.admin_access');
  if (type === 'system_risk') return t('admin.permissions.system_risk');
  return t('admin.permissions.critical');
}

/**
 * @param {string} groupId
 * @param {(k: string) => string} t
 * @returns {string}
 */
export function getUIGroupLabel(groupId, t) {
  const id = String(groupId || '');
  if (id.startsWith(MODULE_GROUP_PREFIX)) {
    return moduleDisplayName(id.slice(MODULE_GROUP_PREFIX.length), t);
  }
  const i18nKey = UI_GROUP_I18N[id] || UI_GROUP_I18N.other;
  return t(i18nKey);
}

/**
 * @param {Array<{ moduleKey: string, permissions: Array<{ key: string }> }>} groups
 * @returns {Array<{ groupId: string, permissions: Array<{ key: string }> }>}
 */
export function buildChecklistGroups(groups) {
  const bucket = new Map();
  for (const g of groups || []) {
    for (const p of g.permissions || []) {
      const gid = resolvePermissionUIGroup(p.key);
      if (!bucket.has(gid)) bucket.set(gid, []);
      bucket.get(gid).push(p);
    }
  }
  const named = UI_GROUP_ORDER
    .filter((id) => id !== 'other' && bucket.has(id));
  const modules = [...bucket.keys()]
    .filter((id) => String(id).startsWith(MODULE_GROUP_PREFIX))
    .sort((a, b) => a.localeCompare(b));
  return [...named, ...modules].map((groupId) => ({
    groupId,
    permissions: bucket.get(groupId).sort((a, b) => a.key.localeCompare(b.key))
  }));
}
