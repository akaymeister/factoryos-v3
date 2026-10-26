'use strict';

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { getPool } = require('../backend/config/db');
const { logActivity } = require('../backend/services/activityLogService');

const MODULES_ROOT = path.join(__dirname, '../modules');

function loadManifests(filterModule) {
  const manifests = [];
  for (const entry of fs.readdirSync(MODULES_ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (filterModule && entry.name !== filterModule) continue;
    const manifestPath = path.join(MODULES_ROOT, entry.name, 'module.manifest.json');
    if (!fs.existsSync(manifestPath)) continue;
    manifests.push(JSON.parse(fs.readFileSync(manifestPath, 'utf8')));
  }
  return manifests;
}

async function upsertPermission(conn, perm) {
  await conn.query(
    `INSERT INTO permissions (perm_key, name, description, module_key)
     VALUES (:permKey, :name, :description, :moduleKey)
     ON DUPLICATE KEY UPDATE name = VALUES(name), module_key = VALUES(module_key)`,
    {
      permKey: perm.permKey,
      name: perm.name,
      description: perm.description || null,
      moduleKey: perm.moduleKey || null
    }
  );
}

async function registerManifest(conn, manifest, dryRun) {
  const moduleKey = manifest.moduleKey;

  if (dryRun) {
    console.log('[dry-run]', moduleKey, manifest.manifestVersion);
    return;
  }

  await conn.query(
    `INSERT INTO erp_modules
      (module_key, name_i18n_key, icon, sort_order, is_active, is_visible, manifest_version, depends_on)
     VALUES
      (:moduleKey, :nameI18nKey, :icon, :sortOrder, :defaultActive, :defaultVisible, :manifestVersion, :dependsOn)
     ON DUPLICATE KEY UPDATE
       name_i18n_key = VALUES(name_i18n_key),
       icon = VALUES(icon),
       sort_order = VALUES(sort_order),
       is_active = VALUES(is_active),
       is_visible = VALUES(is_visible),
       manifest_version = VALUES(manifest_version),
       depends_on = VALUES(depends_on)`,
    {
      moduleKey,
      nameI18nKey: manifest.nameI18nKey,
      icon: manifest.icon || null,
      sortOrder: manifest.sortOrder || 0,
      defaultActive: manifest.defaultActive !== false ? 1 : 0,
      defaultVisible: manifest.defaultVisible !== false ? 1 : 0,
      manifestVersion: manifest.manifestVersion,
      dependsOn: manifest.dependencies?.length
        ? JSON.stringify(manifest.dependencies)
        : null
    }
  );

  for (const perm of manifest.permissions || []) {
    await upsertPermission(conn, perm);
  }

  for (const page of manifest.pages || []) {
    await conn.query(
      `INSERT INTO erp_pages
        (page_key, module_key, path, name_i18n_key, icon, required_permissions,
         permission_mode, is_active, is_visible, show_in_nav, sort_order,
         nav_section_key, nav_section_i18n_key, nav_section_path)
       VALUES
        (:pageKey, :moduleKey, :path, :nameI18nKey, :icon, :requiredPermissions,
         :permissionMode, :isActive, :isVisible, :showInNav, :sortOrder,
         :navSectionKey, :navSectionI18nKey, :navSectionPath)
       ON DUPLICATE KEY UPDATE
         path = VALUES(path),
         name_i18n_key = VALUES(name_i18n_key),
         required_permissions = VALUES(required_permissions),
         permission_mode = VALUES(permission_mode),
         is_active = VALUES(is_active),
         is_visible = VALUES(is_visible),
         show_in_nav = VALUES(show_in_nav),
         sort_order = VALUES(sort_order),
         nav_section_key = VALUES(nav_section_key),
         nav_section_i18n_key = VALUES(nav_section_i18n_key),
         nav_section_path = VALUES(nav_section_path)`,
      {
        pageKey: page.pageKey,
        moduleKey,
        path: page.path,
        nameI18nKey: page.nameI18nKey,
        icon: page.icon || null,
        requiredPermissions: JSON.stringify(page.requiredPermissions || []),
        permissionMode: page.permissionMode || 'any',
        isActive: page.isActive !== false ? 1 : 0,
        isVisible: page.isVisible !== false ? 1 : 0,
        showInNav: page.showInNav !== false ? 1 : 0,
        sortOrder: page.sortOrder || 0,
        navSectionKey: page.navSectionKey || null,
        navSectionI18nKey: page.navSectionI18nKey || null,
        navSectionPath: page.navSectionPath || null
      }
    );

    for (const card of page.cards || []) {
      await conn.query(
        `INSERT INTO erp_page_cards
          (card_key, page_key, module_key, title_i18n_key, description_i18n_key,
           icon, target_path, required_permissions, sort_order, is_active, is_visible)
         VALUES
          (:cardKey, :pageKey, :moduleKey, :titleI18nKey, :descriptionI18nKey,
           :icon, :targetPath, :requiredPermissions, :sortOrder, :isActive, :isVisible)
         ON DUPLICATE KEY UPDATE
           title_i18n_key = VALUES(title_i18n_key),
           description_i18n_key = VALUES(description_i18n_key),
           target_path = VALUES(target_path),
           required_permissions = VALUES(required_permissions),
           sort_order = VALUES(sort_order),
           is_active = VALUES(is_active),
           is_visible = VALUES(is_visible)`,
        {
          cardKey: card.cardKey,
          pageKey: page.pageKey,
          moduleKey,
          titleI18nKey: card.titleI18nKey,
          descriptionI18nKey: card.descriptionI18nKey || null,
          icon: card.icon || null,
          targetPath: card.targetPath || null,
          requiredPermissions: JSON.stringify(card.requiredPermissions || []),
          sortOrder: card.sortOrder || 0,
          isActive: card.isActive !== false ? 1 : 0,
          isVisible: card.isVisible !== false ? 1 : 0
        }
      );
    }

    for (const action of page.actions || []) {
      await conn.query(
        `INSERT INTO erp_page_actions
          (action_key, page_key, module_key, label_i18n_key, action_type,
           api_method, api_path, required_permissions, sort_order, is_active)
         VALUES
          (:actionKey, :pageKey, :moduleKey, :labelI18nKey, :actionType,
           :apiMethod, :apiPath, :requiredPermissions, :sortOrder, 1)
         ON DUPLICATE KEY UPDATE
           label_i18n_key = VALUES(label_i18n_key),
           required_permissions = VALUES(required_permissions),
           sort_order = VALUES(sort_order)`,
        {
          actionKey: action.actionKey,
          pageKey: page.pageKey,
          moduleKey,
          labelI18nKey: action.labelI18nKey,
          actionType: action.actionType || 'button',
          apiMethod: action.apiMethod || null,
          apiPath: action.apiPath || null,
          requiredPermissions: JSON.stringify(action.requiredPermissions || []),
          sortOrder: action.sortOrder || 0
        }
      );
    }
  }

  console.log('Registered:', moduleKey, manifest.manifestVersion);
}

(async () => {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const moduleArg = args.find((a) => a.startsWith('--module='));
  const filterModule = moduleArg ? moduleArg.split('=')[1] : null;

  const pool = getPool();
  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();
    const manifests = loadManifests(filterModule);
    for (const manifest of manifests) {
      await registerManifest(conn, manifest, dryRun);
    }
    if (!dryRun) {
      await logActivity({
        action: 'MODULE_REGISTER',
        moduleKey: 'core',
        summary: `Manifest register: ${manifests.map((m) => m.moduleKey).join(', ')}`
      });
    }
    await conn.commit();
    console.log('modules:register tamamlandı.');
    process.exit(0);
  } catch (err) {
    await conn.rollback();
    console.error('Register hatası:', err.message);
    process.exit(1);
  } finally {
    conn.release();
    await pool.end();
  }
})();
