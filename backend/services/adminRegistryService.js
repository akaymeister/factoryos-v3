'use strict';

const { query } = require('../config/db');

function parseJsonField(value, fallback = []) {
  if (value == null) return fallback;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

async function listModules() {
  return query(
    `SELECT * FROM erp_modules ORDER BY sort_order, module_key`
  );
}

async function listPages(filters = {}) {
  let sql = `SELECT * FROM erp_pages WHERE 1=1`;
  const params = {};
  if (filters.moduleKey) {
    sql += ' AND module_key = :moduleKey';
    params.moduleKey = filters.moduleKey;
  }
  sql += ' ORDER BY sort_order, page_key';
  return query(sql, params);
}

async function listPageCards(pageKey) {
  return query(
    `SELECT * FROM erp_page_cards WHERE page_key = :pageKey ORDER BY sort_order`,
    { pageKey }
  );
}

async function listPageActions(pageKey) {
  return query(
    `SELECT * FROM erp_page_actions WHERE page_key = :pageKey ORDER BY sort_order`,
    { pageKey }
  );
}

async function getModuleActive(moduleKey) {
  const rows = await query(
    `SELECT is_active, is_visible FROM erp_modules WHERE module_key = :moduleKey LIMIT 1`,
    { moduleKey }
  );
  return rows[0] || null;
}

async function buildNavForUser(userId, hasAnyFn) {
  const modules = await query(
    `SELECT * FROM erp_modules WHERE is_active = 1 AND is_visible = 1 ORDER BY sort_order`
  );

  const pages = await query(
    `SELECT * FROM erp_pages
     WHERE is_active = 1 AND is_visible = 1
     ORDER BY sort_order`
  );

  const activeModuleKeys = new Set(modules.map((m) => m.module_key));
  const items = [];
  const groups = [];

  for (const mod of modules) {
    const modPages = pages.filter((p) => p.module_key === mod.module_key);
    const children = [];

    for (const page of modPages) {
      if (!activeModuleKeys.has(page.module_key)) continue;
      const required = parseJsonField(page.required_permissions, []);
      const mode = page.permission_mode || 'any';
      const allowed = await hasAnyFn(userId, required, mode);
      if (!allowed) continue;

      const entry = {
        pageKey: page.page_key,
        moduleKey: page.module_key,
        path: page.path,
        nameI18nKey: page.name_i18n_key,
        icon: page.icon || mod.icon,
        isHub: String(page.page_key).endsWith('.hub'),
        showInNav: Boolean(page.show_in_nav),
        navSectionKey: page.nav_section_key || null,
        navSectionI18nKey: page.nav_section_i18n_key || null,
        navSectionPath: page.nav_section_path || null
      };

      children.push(entry);
      items.push(entry);
    }

    if (children.length === 0) continue;

    groups.push({
      moduleKey: mod.module_key,
      nameI18nKey: mod.name_i18n_key,
      icon: mod.icon,
      sortOrder: mod.sort_order,
      hubPath: children.find((c) => c.isHub)?.path || children[0].path,
      pages: children
    });
  }

  return { items, groups };
}

async function getAdminHubCards(userId, hasAnyFn) {
  const pages = await query(
    `SELECT page_key FROM erp_pages WHERE page_key = 'admin.hub' LIMIT 1`
  );
  const result = [];
  const seenKeys = new Set();

  if (pages.length) {
    const cards = await listPageCards('admin.hub');
    for (const card of cards) {
      if (!card.is_active || !card.is_visible) continue;
      const required = parseJsonField(card.required_permissions, []);
      const mode = card.permission_mode || 'any';
      const allowed = await hasAnyFn(userId, required, mode);
      if (!allowed) continue;
      seenKeys.add(card.card_key);
      result.push({
        cardKey: card.card_key,
        titleI18nKey: card.title_i18n_key,
        descriptionI18nKey: card.description_i18n_key,
        icon: card.icon,
        targetPath: card.target_path,
        nextPhase: false
      });
    }
  }

  const supplemental = [
    {
      cardKey: 'admin.card.roles',
      titleI18nKey: 'admin.card.roles.title',
      descriptionI18nKey: 'admin.card.roles.desc',
      icon: 'roles',
      targetPath: 'admin.html#roles',
      requiredPermissions: ['admin.permissions.view'],
      nextPhase: false
    },
    {
      cardKey: 'admin.card.logs',
      titleI18nKey: 'admin.card.logs.title',
      descriptionI18nKey: 'admin.card.logs.desc',
      icon: 'logs',
      targetPath: 'admin.html#logs',
      requiredPermissions: ['admin.logs.view'],
      nextPhase: false
    },
    {
      cardKey: 'admin.card.migrations',
      titleI18nKey: 'admin.card.migrations.title',
      descriptionI18nKey: 'admin.card.migrations.desc',
      icon: 'migrations',
      targetPath: 'admin.html#migrations',
      requiredPermissions: ['admin.migrations.view'],
      nextPhase: false
    },
    {
      cardKey: 'admin.card.backup',
      titleI18nKey: 'admin.card.backup.title',
      descriptionI18nKey: 'admin.card.backup.desc',
      icon: 'backup',
      targetPath: 'admin.html#backup',
      requiredPermissions: ['admin.backup.view'],
      nextPhase: true
    },
    {
      cardKey: 'admin.card.temp_access',
      titleI18nKey: 'admin.card.temp_access.title',
      descriptionI18nKey: 'admin.card.temp_access.desc',
      icon: 'temp_access',
      targetPath: 'admin.html#remote-access',
      requiredPermissions: ['admin.hub.view', 'module.admin'],
      nextPhase: false
    },
    {
      cardKey: 'admin.card.dashboard',
      titleI18nKey: 'admin.card.dashboard.title',
      descriptionI18nKey: 'admin.card.dashboard.desc',
      icon: 'dashboard',
      targetPath: 'admin.html#dashboard-mgmt',
      requiredPermissions: ['admin.hub.view', 'module.admin'],
      nextPhase: true
    }
  ];

  for (const card of supplemental) {
    if (seenKeys.has(card.cardKey)) continue;
    const allowed = await hasAnyFn(userId, card.requiredPermissions, 'any');
    if (!allowed) continue;
    result.push({
      cardKey: card.cardKey,
      titleI18nKey: card.titleI18nKey,
      descriptionI18nKey: card.descriptionI18nKey,
      icon: card.icon,
      targetPath: card.targetPath,
      nextPhase: card.nextPhase
    });
  }

  return result.sort((a, b) => {
    if (a.nextPhase !== b.nextPhase) return a.nextPhase ? 1 : -1;
    return String(a.titleI18nKey).localeCompare(String(b.titleI18nKey));
  });
}

async function getHubCardsForPage(pageKey, userId, hasAnyFn) {
  const cards = await listPageCards(pageKey);
  const result = [];
  for (const card of cards) {
    if (!card.is_active || !card.is_visible) continue;
    const required = parseJsonField(card.required_permissions, []);
    const mode = card.permission_mode || 'any';
    const allowed = await hasAnyFn(userId, required, mode);
    if (!allowed) continue;
    result.push({
      cardKey: card.card_key,
      titleI18nKey: card.title_i18n_key,
      descriptionI18nKey: card.description_i18n_key,
      icon: card.icon,
      targetPath: card.target_path,
      nextPhase: false
    });
  }
  return result;
}

module.exports = {
  listModules,
  listPages,
  listPageCards,
  listPageActions,
  getModuleActive,
  buildNavForUser,
  getAdminHubCards,
  getHubCardsForPage,
  parseJsonField
};
