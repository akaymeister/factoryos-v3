'use strict';

const { query } = require('../config/db');
const { listUserPermissionKeys } = require('./permissionResolver');
const { parseJsonField } = require('./adminRegistryService');

const PROTECTED_MODULES = Object.freeze(['core', 'admin']);
const PROTECTED_PAGES = Object.freeze(['core.home', 'admin.hub']);
const CORE_HOME_PAGE_ALIASES = Object.freeze(['core.home', 'home.hub']);

/** Registry toggle sonrası actor admin erişimi için izlenen izinler. */
const ADMIN_ACCESS_PERMISSION_KEYS = Object.freeze([
  'module.admin',
  'admin.hub.view',
  'admin.registry.manage'
]);

const CONFIRMATION_TEXT = 'ONAYLIYORUM';
const MIN_REASON_LENGTH = 10;

const SENSITIVE_AUDIT_KEYS = /password|password_hash|passwordHash/i;

function getProtectedRegistryKeys() {
  return {
    protectedModules: [...PROTECTED_MODULES],
    protectedPages: [...PROTECTED_PAGES],
    protectedCards: ['admin.card.registry'],
    protectedActions: ['admin.action.refresh']
  };
}

function normalizeBool(value, defaultValue = true) {
  if (value === undefined || value === null) return defaultValue;
  if (typeof value === 'boolean') return value;
  return Boolean(Number(value));
}

function resolvePageKey(pageKey) {
  const key = String(pageKey || '').trim();
  if (key === 'core.home') return 'home.hub';
  return key;
}

function isProtectedPage(pageKey) {
  const key = String(pageKey || '').trim();
  return PROTECTED_PAGES.includes(key) || CORE_HOME_PAGE_ALIASES.includes(key);
}

function isProtectedModule(moduleKey) {
  return PROTECTED_MODULES.includes(String(moduleKey || '').trim());
}

function hasAdminAccess(keys, isSuperAdmin = false) {
  if (isSuperAdmin) return true;
  const set = new Set(keys || []);
  return ADMIN_ACCESS_PERMISSION_KEYS.some((k) => set.has(k));
}

function buildEvaluationResult(parts = {}) {
  const blocks = parts.blocks || [];
  const risks = parts.risks || [];
  const warnings = parts.warnings || [];
  const allowed = blocks.length === 0 && !parts.notFound;
  const requiresConfirmation =
    parts.requiresConfirmation != null
      ? Boolean(parts.requiresConfirmation)
      : risks.length > 0 || warnings.length > 0 || !allowed;

  return {
    allowed,
    risks,
    blocks,
    warnings,
    requiresConfirmation,
    affectedPagesCount: parts.affectedPagesCount ?? 0,
    affectedCardsCount: parts.affectedCardsCount ?? 0,
    affectedActionsCount: parts.affectedActionsCount ?? 0,
    navImpact: parts.navImpact ?? null,
    apiImpact: parts.apiImpact ?? null,
    notFound: Boolean(parts.notFound),
    targetMissing: Boolean(parts.notFound),
    dryRun: Boolean(parts.dryRun)
  };
}

async function getModuleRow(moduleKey) {
  const rows = await query(
    `SELECT module_key, name_i18n_key, is_active, is_visible, sort_order
     FROM erp_modules WHERE module_key = :moduleKey LIMIT 1`,
    { moduleKey }
  );
  return rows[0] || null;
}

async function getPageRow(pageKey) {
  const resolved = resolvePageKey(pageKey);
  const rows = await query(
    `SELECT page_key, module_key, path, is_active, is_visible, show_in_nav, required_permissions, permission_mode
     FROM erp_pages WHERE page_key = :pageKey LIMIT 1`,
    { pageKey: resolved }
  );
  return rows[0] || null;
}

async function listAllModules() {
  return query(
    `SELECT module_key, is_active, is_visible FROM erp_modules ORDER BY sort_order, module_key`
  );
}

async function listAllPages() {
  return query(
    `SELECT page_key, module_key, is_active, is_visible, show_in_nav, required_permissions, permission_mode
     FROM erp_pages ORDER BY sort_order, page_key`
  );
}

async function countModuleChildren(moduleKey) {
  const pages = await query(
    `SELECT COUNT(*) AS cnt FROM erp_pages WHERE module_key = :moduleKey`,
    { moduleKey }
  );
  const cards = await query(
    `SELECT COUNT(*) AS cnt FROM erp_page_cards WHERE module_key = :moduleKey`,
    { moduleKey }
  );
  const actions = await query(
    `SELECT COUNT(*) AS cnt FROM erp_page_actions WHERE module_key = :moduleKey`,
    { moduleKey }
  );
  return {
    pages: Number(pages[0]?.cnt || 0),
    cards: Number(cards[0]?.cnt || 0),
    actions: Number(actions[0]?.cnt || 0)
  };
}

async function countPageChildren(pageKey) {
  const resolved = resolvePageKey(pageKey);
  const cards = await query(
    `SELECT COUNT(*) AS cnt FROM erp_page_cards WHERE page_key = :pageKey`,
    { pageKey: resolved }
  );
  const actions = await query(
    `SELECT COUNT(*) AS cnt FROM erp_page_actions WHERE page_key = :pageKey`,
    { pageKey: resolved }
  );
  return {
    cards: Number(cards[0]?.cnt || 0),
    actions: Number(actions[0]?.cnt || 0)
  };
}

async function evaluateNavForUser(userId, moduleStateMap, pageStateMap) {
  const { keys, isSuperAdmin } = await listUserPermissionKeys(userId);
  const items = [];

  for (const page of Object.values(pageStateMap)) {
    const mod = moduleStateMap[page.module_key];
    if (!mod?.is_active || !mod?.is_visible) continue;
    if (!page.is_active || !page.is_visible || !page.show_in_nav) continue;

    const required = parseJsonField(page.required_permissions, []);
    if (!required.length) {
      items.push(page.page_key);
      continue;
    }

    if (isSuperAdmin) {
      items.push(page.page_key);
      continue;
    }

    const mode = page.permission_mode || 'any';
    const keySet = new Set(keys);
    const allowed =
      mode === 'all'
        ? required.every((k) => keySet.has(k))
        : required.some((k) => keySet.has(k));
    if (allowed) items.push(page.page_key);
  }

  return items;
}

function buildRegistryStateMaps(modules, pages, moduleOverride = null, pageOverride = null) {
  const moduleStateMap = {};
  for (const mod of modules) {
    moduleStateMap[mod.module_key] = {
      module_key: mod.module_key,
      is_active: normalizeBool(mod.is_active),
      is_visible: normalizeBool(mod.is_visible)
    };
  }

  if (moduleOverride) {
    const current = moduleStateMap[moduleOverride.moduleKey] || {
      module_key: moduleOverride.moduleKey,
      is_active: true,
      is_visible: true
    };
    moduleStateMap[moduleOverride.moduleKey] = {
      ...current,
      is_active: normalizeBool(moduleOverride.nextIsActive, current.is_active),
      is_visible: normalizeBool(moduleOverride.nextIsVisible, current.is_visible)
    };
  }

  const pageStateMap = {};
  for (const page of pages) {
    pageStateMap[page.page_key] = {
      page_key: page.page_key,
      module_key: page.module_key,
      is_active: normalizeBool(page.is_active),
      is_visible: normalizeBool(page.is_visible),
      show_in_nav: normalizeBool(page.show_in_nav),
      required_permissions: page.required_permissions,
      permission_mode: page.permission_mode
    };
  }

  if (pageOverride) {
    const resolved = resolvePageKey(pageOverride.pageKey);
    const current = pageStateMap[resolved] || {
      page_key: resolved,
      module_key: pageOverride.moduleKey || null,
      is_active: true,
      is_visible: true,
      show_in_nav: true,
      required_permissions: '[]',
      permission_mode: 'any'
    };
    pageStateMap[resolved] = {
      ...current,
      is_active: normalizeBool(pageOverride.nextIsActive, current.is_active),
      is_visible: normalizeBool(pageOverride.nextIsVisible, current.is_visible)
    };
  }

  return { moduleStateMap, pageStateMap };
}

async function assessActorAdminAccess(actorUserId, moduleStateMap, pageStateMap) {
  const { keys, isSuperAdmin } = await listUserPermissionKeys(actorUserId);

  const adminModule = moduleStateMap.admin;
  const adminHub = pageStateMap['admin.hub'];

  const adminModuleActive = adminModule?.is_active && adminModule?.is_visible;
  const adminHubAccessible =
    adminModuleActive && adminHub?.is_active && adminHub?.is_visible;

  const permissionAccess = hasAdminAccess(keys, isSuperAdmin);
  const registryManage = isSuperAdmin || keys.includes('admin.registry.manage');

  const retainsAdminShell = adminModuleActive && adminHubAccessible && permissionAccess;
  const retainsRegistryManage = registryManage && adminModuleActive;

  return {
    keys,
    isSuperAdmin,
    retainsAdminShell,
    retainsRegistryManage,
    adminModuleActive,
    adminHubAccessible,
    permissionAccess
  };
}

async function evaluateModuleToggle(input = {}) {
  const moduleKey = String(input.moduleKey || '').trim();
  const actorUserId = input.actorUserId;
  const dryRun = Boolean(input.dryRun);
  const nextIsActive = normalizeBool(input.nextIsActive, true);
  const nextIsVisible = normalizeBool(input.nextIsVisible, true);

  const blocks = [];
  const risks = [];
  const warnings = [];

  const moduleRow = await getModuleRow(moduleKey);
  if (!moduleRow) {
    return buildEvaluationResult({
      blocks: [{ code: 'MODULE_NOT_FOUND', message: `Modül bulunamadı: ${moduleKey}` }],
      notFound: true,
      dryRun
    });
  }

  const currentIsActive = normalizeBool(moduleRow.is_active);
  const currentIsVisible = normalizeBool(moduleRow.is_visible);

  if (isProtectedModule(moduleKey) && !nextIsActive) {
    blocks.push({
      code: 'REGISTRY_PROTECTED_MODULE_DISABLE',
      message: `${moduleKey} modülü devre dışı bırakılamaz`,
      moduleKey
    });
  }

  if (isProtectedModule(moduleKey) && !nextIsVisible) {
    blocks.push({
      code: 'REGISTRY_PROTECTED_MODULE_HIDDEN',
      message: `${moduleKey} modülü gizlenemez`,
      moduleKey
    });
  }

  if (!nextIsActive && currentIsActive) {
    risks.push({
      code: 'MODULE_INACTIVE_API_IMPACT',
      message: 'Pasif modül API istekleri MODULE_INACTIVE (403) döner',
      moduleKey
    });
  }

  const children = await countModuleChildren(moduleKey);
  const modules = await listAllModules();
  const pages = await listAllPages();

  const { moduleStateMap, pageStateMap } = buildRegistryStateMaps(modules, pages, {
    moduleKey,
    nextIsActive,
    nextIsVisible
  });

  const beforeMaps = buildRegistryStateMaps(modules, pages);
  const navBefore = actorUserId
    ? await evaluateNavForUser(actorUserId, beforeMaps.moduleStateMap, beforeMaps.pageStateMap)
    : [];
  const navAfter = actorUserId
    ? await evaluateNavForUser(actorUserId, moduleStateMap, pageStateMap)
    : [];

  if (actorUserId && navAfter.length === 0) {
    blocks.push({
      code: 'NAV_EMPTY_AFTER_TOGGLE',
      message: 'Registry değişikliği sonrası navigasyon tamamen boşalır'
    });
  } else if (actorUserId && navAfter.length < navBefore.length) {
    warnings.push({
      code: 'NAV_REDUCED',
      message: `Nav öğe sayısı ${navBefore.length} → ${navAfter.length}`
    });
  }

  if (actorUserId) {
    const access = await assessActorAdminAccess(actorUserId, moduleStateMap, pageStateMap);
    if (access.retainsAdminShell === false || access.retainsRegistryManage === false) {
      blocks.push({
        code: 'ACTOR_SELF_LOCKOUT',
        message: 'İşlemi yapan kullanıcı admin/registry erişimini kaybeder',
        actorUserId
      });
    }
  }

  if (moduleKey === 'admin' && !nextIsActive) {
    risks.push({
      code: 'ADMIN_PANEL_LOCKOUT_RISK',
      message: 'Admin modülü pasif → tüm /api/admin/* MODULE_INACTIVE'
    });
  }

  const affectedPagesCount =
    !nextIsActive || !nextIsVisible ? children.pages : 0;
  const apiImpact = {
    moduleKey,
    moduleInactive: !nextIsActive,
    moduleHidden: !nextIsVisible,
    affectedModuleRoutes: !nextIsActive ? [`/api/admin/* (module=${moduleKey})`] : []
  };

  return buildEvaluationResult({
    blocks,
    risks,
    warnings,
    affectedPagesCount,
    affectedCardsCount: !nextIsActive || !nextIsVisible ? children.cards : 0,
    affectedActionsCount: !nextIsActive || !nextIsVisible ? children.actions : 0,
    navImpact: {
      beforeCount: navBefore.length,
      afterCount: navAfter.length,
      emptyAfter: navAfter.length === 0
    },
    apiImpact,
    dryRun,
    requiresConfirmation:
      blocks.length === 0 && (risks.length > 0 || warnings.length > 0 || !nextIsVisible)
  });
}

async function evaluatePageToggle(input = {}) {
  const pageKeyInput = String(input.pageKey || '').trim();
  const resolvedPageKey = resolvePageKey(pageKeyInput);
  const actorUserId = input.actorUserId;
  const dryRun = Boolean(input.dryRun);
  const nextIsActive = normalizeBool(input.nextIsActive, true);
  const nextIsVisible = normalizeBool(input.nextIsVisible, true);

  const blocks = [];
  const risks = [];
  const warnings = [];

  const pageRow = await getPageRow(pageKeyInput);
  if (!pageRow) {
    return buildEvaluationResult({
      blocks: [{ code: 'PAGE_NOT_FOUND', message: `Sayfa bulunamadı: ${pageKeyInput}` }],
      notFound: true,
      dryRun
    });
  }

  if (isProtectedPage(pageKeyInput) || isProtectedPage(resolvedPageKey)) {
    if (!nextIsActive) {
      blocks.push({
        code: 'REGISTRY_PROTECTED_PAGE_DISABLE',
        message: `${pageKeyInput} sayfası devre dışı bırakılamaz`,
        pageKey: resolvedPageKey
      });
    }
    if (!nextIsVisible) {
      blocks.push({
        code: 'REGISTRY_PROTECTED_PAGE_HIDDEN',
        message: `${pageKeyInput} sayfası gizlenemez`,
        pageKey: resolvedPageKey
      });
    }
  }

  const parentModule = await getModuleRow(pageRow.module_key);
  if (parentModule && !normalizeBool(parentModule.is_active)) {
    warnings.push({
      code: 'PARENT_MODULE_INACTIVE',
      message: `Sayfa bağlı olduğu modül (${pageRow.module_key}) zaten pasif`,
      moduleKey: pageRow.module_key
    });
  }

  const children = await countPageChildren(resolvedPageKey);
  const modules = await listAllModules();
  const pages = await listAllPages();

  const beforeMaps = buildRegistryStateMaps(modules, pages);
  const afterMaps = buildRegistryStateMaps(modules, pages, null, {
    pageKey: resolvedPageKey,
    moduleKey: pageRow.module_key,
    nextIsActive,
    nextIsVisible
  });

  const navBefore = actorUserId
    ? await evaluateNavForUser(actorUserId, beforeMaps.moduleStateMap, beforeMaps.pageStateMap)
    : [];
  const navAfter = actorUserId
    ? await evaluateNavForUser(actorUserId, afterMaps.moduleStateMap, afterMaps.pageStateMap)
    : [];

  if (actorUserId && navAfter.length === 0) {
    blocks.push({
      code: 'NAV_EMPTY_AFTER_TOGGLE',
      message: 'Registry değişikliği sonrası navigasyon tamamen boşalır'
    });
  } else if (actorUserId && navAfter.length < navBefore.length) {
    warnings.push({
      code: 'NAV_REDUCED',
      message: `Nav öğe sayısı ${navBefore.length} → ${navAfter.length}`
    });
  }

  if (actorUserId) {
    const access = await assessActorAdminAccess(
      actorUserId,
      afterMaps.moduleStateMap,
      afterMaps.pageStateMap
    );
    if (access.retainsAdminShell === false || access.retainsRegistryManage === false) {
      blocks.push({
        code: 'ACTOR_SELF_LOCKOUT',
        message: 'İşlemi yapan kullanıcı admin/registry erişimini kaybeder',
        actorUserId
      });
    }
  }

  if (!nextIsActive || !nextIsVisible) {
    risks.push({
      code: 'PAGE_VISIBILITY_IMPACT',
      message: 'Sayfa görünürlüğü /api/nav ve shell erişimini etkiler',
      pageKey: resolvedPageKey
    });
  }

  return buildEvaluationResult({
    blocks,
    risks,
    warnings,
    affectedPagesCount: !nextIsActive || !nextIsVisible ? 1 : 0,
    affectedCardsCount: !nextIsActive || !nextIsVisible ? children.cards : 0,
    affectedActionsCount: !nextIsActive || !nextIsVisible ? children.actions : 0,
    navImpact: {
      beforeCount: navBefore.length,
      afterCount: navAfter.length,
      emptyAfter: navAfter.length === 0
    },
    apiImpact: {
      pageKey: resolvedPageKey,
      moduleKey: pageRow.module_key,
      pageInactive: !nextIsActive,
      pageHidden: !nextIsVisible
    },
    dryRun,
    requiresConfirmation:
      blocks.length === 0 && (risks.length > 0 || warnings.length > 0 || !nextIsVisible)
  });
}

function validateRegistryConfirmation(input = {}) {
  const errors = [];
  const requiresConfirmation = Boolean(input.requiresConfirmation);

  if (!requiresConfirmation) {
    return { valid: true, errors: [] };
  }

  const confirmText = String(input.confirmText || '').trim();
  const reason = String(input.reason || '').trim();

  if (confirmText !== CONFIRMATION_TEXT) {
    errors.push({ code: 'CONFIRMATION_REQUIRED', message: `confirmText "${CONFIRMATION_TEXT}" olmalı` });
  }

  if (!reason || reason.length < MIN_REASON_LENGTH) {
    errors.push({ code: 'REASON_REQUIRED', message: `reason en az ${MIN_REASON_LENGTH} karakter olmalı` });
  }

  if (input.dryRunResultId != null && input.expectedDryRunResultId != null) {
    if (String(input.dryRunResultId) !== String(input.expectedDryRunResultId)) {
      errors.push({ code: 'DRY_RUN_MISMATCH', message: 'dryRunResultId eşleşmiyor' });
    }
  }

  return { valid: errors.length === 0, errors };
}

function stripSensitiveFields(value) {
  if (value == null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(stripSensitiveFields);

  const out = {};
  for (const [key, val] of Object.entries(value)) {
    if (SENSITIVE_AUDIT_KEYS.test(key)) continue;
    out[key] = stripSensitiveFields(val);
  }
  return out;
}

function buildRegistryAuditPayload(input = {}) {
  return stripSensitiveFields({
    actorUserId: input.actorUserId ?? null,
    targetType: input.targetType ?? null,
    targetKey: input.targetKey ?? null,
    changedFields: input.changedFields ?? [],
    before: input.before ?? null,
    after: input.after ?? null,
    reason: input.reason ?? null,
    risks: input.risks ?? [],
    blocks: input.blocks ?? [],
    dryRunResultId: input.dryRunResultId ?? null,
    navImpact: input.navImpact ?? null,
    apiImpact: input.apiImpact ?? null
  });
}

module.exports = {
  PROTECTED_MODULES,
  PROTECTED_PAGES,
  ADMIN_ACCESS_PERMISSION_KEYS,
  CONFIRMATION_TEXT,
  MIN_REASON_LENGTH,
  getProtectedRegistryKeys,
  evaluateModuleToggle,
  evaluatePageToggle,
  validateRegistryConfirmation,
  buildRegistryAuditPayload,
  resolvePageKey,
  isProtectedModule,
  isProtectedPage
};
