'use strict';

const express = require('express');
const { requireAuth } = require('../middleware/requireAuth');
const { permissionGate, gateUser } = require('../middleware/permissionGate');
const { moduleRegistryGuard } = require('../middleware/moduleRegistryGuard');
const {
  listModules,
  listPages,
  getAdminHubCards
} = require('../services/adminRegistryService');
const {
  listPermissionsCatalog,
  getPermissionMatrix,
  listRoles,
  getRoleById,
  listPositions,
  getPositionById,
  listUsers,
  getUserById,
  listEmployeesBasic
} = require('../services/adminCatalogService');
const {
  createUser,
  updateUserStatus,
  resetUserPassword,
  updateUser,
  UserAdminError
} = require('../services/userAdminService');
const {
  dryRunRolePermissions,
  dryRunPositionPermissions,
  dryRunUserPermissions,
  PermissionDryRunError
} = require('../services/permissionDryRunService');
const {
  dryRunModuleToggle,
  dryRunPageToggle,
  RegistryDryRunError
} = require('../services/registryDryRunService');
const {
  commitModuleToggle,
  commitPageToggle,
  RegistryCommitError
} = require('../services/registryCommitService');
const {
  commitRolePermissions,
  commitPositionPermissions,
  commitUserPermissions,
  getUserPermissionKeys,
  PermissionCommitError
} = require('../services/permissionCommitService');
const {
  getCompanySettings,
  updateCompanySettings,
  CompanySettingsError
} = require('../services/companySettingsService');
const {
  getDocumentPrefixes,
  updateDocumentPrefixes,
  DocumentPrefixesError
} = require('../services/documentPrefixesService');
const {
  getRemoteAccessSettings,
  updateRemoteAccessSettings,
  RemoteAccessError
} = require('../services/remoteAccessService');
const {
  getRemoteAccessStatus,
  startRemoteAccess,
  stopRemoteAccess,
  testRemoteAccessHealth,
  RemoteAccessRuntimeError
} = require('../services/remoteAccessRuntimeService');
const { query } = require('../config/db');
const {
  createRole,
  updateRole,
  archiveRole,
  RoleAdminError
} = require('../services/roleAdminService');
const {
  createPosition,
  updatePosition,
  archivePosition,
  PositionAdminError
} = require('../services/positionAdminService');
const { getMigrationStatus } = require('../services/migrationRunner');
const { listFiltered } = require('../services/activityLogService');

const router = express.Router();

router.use(requireAuth);
router.use(moduleRegistryGuard('admin'));

router.get(
  '/hub',
  permissionGate(['admin.hub.view', 'module.admin']),
  async (req, res) => {
    const cards = await getAdminHubCards(req.session.userId, gateUser);
    res.json({ cards });
  }
);

const registryViewPerm = ['admin.registry.view', 'module.admin'];

router.get(
  '/registry/modules',
  permissionGate(registryViewPerm),
  async (_req, res) => {
    const modules = await listModules();
    res.json({ modules });
  }
);

router.get(
  '/registry/pages',
  permissionGate(registryViewPerm),
  async (req, res) => {
    const pages = await listPages({ moduleKey: req.query.moduleKey });
    res.json({ pages });
  }
);

router.post(
  '/registry/modules/:key/toggle/dry-run',
  permissionGate('admin.registry.view'),
  async (req, res) => {
    const moduleKey = String(req.params.key || '').trim();
    try {
      const result = await dryRunModuleToggle(req.session.userId, moduleKey, req.body || {});
      res.json(result);
    } catch (err) {
      if (err instanceof RegistryDryRunError) {
        const body = { error: err.code, message: err.message };
        if (err.details) body.details = err.details;
        return res.status(err.status).json(body);
      }
      throw err;
    }
  }
);

router.post(
  '/registry/pages/:key/toggle/dry-run',
  permissionGate('admin.registry.view'),
  async (req, res) => {
    const pageKey = String(req.params.key || '').trim();
    try {
      const result = await dryRunPageToggle(req.session.userId, pageKey, req.body || {});
      res.json(result);
    } catch (err) {
      if (err instanceof RegistryDryRunError) {
        const body = { error: err.code, message: err.message };
        if (err.details) body.details = err.details;
        return res.status(err.status).json(body);
      }
      throw err;
    }
  }
);

router.put(
  '/registry/modules/:key/toggle',
  permissionGate('admin.registry.manage'),
  async (req, res) => {
    const moduleKey = String(req.params.key || '').trim();
    try {
      const result = await commitModuleToggle(req.session.userId, moduleKey, req.body || {}, {
        ipAddress: req.ip
      });
      res.json(result);
    } catch (err) {
      if (err instanceof RegistryCommitError) {
        const body = { error: err.code, message: err.message };
        if (err.details) body.details = err.details;
        return res.status(err.status).json(body);
      }
      throw err;
    }
  }
);

router.put(
  '/registry/pages/:key/toggle',
  permissionGate('admin.registry.manage'),
  async (req, res) => {
    const pageKey = String(req.params.key || '').trim();
    try {
      const result = await commitPageToggle(req.session.userId, pageKey, req.body || {}, {
        ipAddress: req.ip
      });
      res.json(result);
    } catch (err) {
      if (err instanceof RegistryCommitError) {
        const body = { error: err.code, message: err.message };
        if (err.details) body.details = err.details;
        return res.status(err.status).json(body);
      }
      throw err;
    }
  }
);

/** @deprecated Gate 2A — /registry/modules kullanın */
router.get('/modules', permissionGate(registryViewPerm), async (_req, res) => {
  const modules = await listModules();
  res.json({ modules });
});

/** @deprecated Gate 2A — /registry/pages kullanın */
router.get('/pages', permissionGate(registryViewPerm), async (req, res) => {
  const pages = await listPages({ moduleKey: req.query.moduleKey });
  res.json({ pages });
});

router.get(
  '/migrations/status',
  permissionGate('admin.migrations.view'),
  async (_req, res) => {
    const items = await getMigrationStatus();
    res.json({ items });
  }
);

router.get(
  '/permissions/matrix',
  permissionGate('admin.permissions.view'),
  async (_req, res) => {
    const matrix = await getPermissionMatrix();
    res.json(matrix);
  }
);

router.get(
  '/permissions',
  permissionGate('admin.permissions.view'),
  async (_req, res) => {
    const catalog = await listPermissionsCatalog();
    res.json(catalog);
  }
);

router.get(
  '/roles',
  permissionGate('admin.permissions.view'),
  async (req, res) => {
    const roles = await listRoles({ includeTest: req.query.includeTest, status: req.query.status });
    res.json({ roles });
  }
);

router.get(
  '/roles/:id',
  permissionGate('admin.permissions.view'),
  async (req, res) => {
    const roleId = Number(req.params.id);
    if (!Number.isInteger(roleId) || roleId < 1) {
      return res.status(400).json({ error: 'VALIDATION', message: 'Geçersiz rol id' });
    }
    const role = await getRoleById(roleId);
    if (!role) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Rol bulunamadı' });
    }
    res.json({ role });
  }
);

router.post(
  '/roles/:id/permissions/dry-run',
  permissionGate('admin.permissions.view'),
  async (req, res) => {
    const roleId = Number(req.params.id);
    try {
      const result = await dryRunRolePermissions(req.session.userId, roleId, req.body || {});
      res.json(result);
    } catch (err) {
      if (err instanceof PermissionDryRunError) {
        const body = { error: err.code, message: err.message };
        if (err.details) body.details = err.details;
        return res.status(err.status).json(body);
      }
      throw err;
    }
  }
);

router.put(
  '/roles/:id/permissions',
  permissionGate('admin.permissions.manage'),
  async (req, res) => {
    const roleId = Number(req.params.id);
    try {
      const result = await commitRolePermissions(req.session.userId, roleId, req.body || {}, {
        ipAddress: req.ip
      });
      res.json(result);
    } catch (err) {
      if (err instanceof PermissionCommitError) {
        const body = { error: err.code, message: err.message };
        if (err.details) body.details = err.details;
        return res.status(err.status).json(body);
      }
      throw err;
    }
  }
);

router.get(
  '/positions',
  permissionGate('admin.permissions.view'),
  async (req, res) => {
    const positions = await listPositions({ includeTest: req.query.includeTest, status: req.query.status });
    res.json({ positions });
  }
);

router.get(
  '/positions/:id',
  permissionGate('admin.permissions.view'),
  async (req, res) => {
    const positionId = Number(req.params.id);
    if (!Number.isInteger(positionId) || positionId < 1) {
      return res.status(400).json({ error: 'VALIDATION', message: 'Geçersiz pozisyon id' });
    }
    const position = await getPositionById(positionId);
    if (!position) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Pozisyon bulunamadı' });
    }
    res.json({ position });
  }
);

router.post(
  '/positions/:id/permissions/dry-run',
  permissionGate('admin.permissions.view'),
  async (req, res) => {
    const positionId = Number(req.params.id);
    try {
      const result = await dryRunPositionPermissions(req.session.userId, positionId, req.body || {});
      res.json(result);
    } catch (err) {
      if (err instanceof PermissionDryRunError) {
        const body = { error: err.code, message: err.message };
        if (err.details) body.details = err.details;
        return res.status(err.status).json(body);
      }
      throw err;
    }
  }
);

router.put(
  '/positions/:id/permissions',
  permissionGate('admin.permissions.manage'),
  async (req, res) => {
    const positionId = Number(req.params.id);
    try {
      const result = await commitPositionPermissions(
        req.session.userId,
        positionId,
        req.body || {},
        { ipAddress: req.ip }
      );
      res.json(result);
    } catch (err) {
      if (err instanceof PermissionCommitError) {
        const body = { error: err.code, message: err.message };
        if (err.details) body.details = err.details;
        return res.status(err.status).json(body);
      }
      throw err;
    }
  }
);

router.get(
  '/users/:id/permissions',
  permissionGate('admin.permissions.view'),
  async (req, res) => {
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId) || userId < 1) {
      return res.status(400).json({ error: 'VALIDATION', message: 'Geçersiz kullanıcı id' });
    }
    const user = await getUserById(userId);
    if (!user) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Kullanıcı bulunamadı' });
    }
    const permissionKeys = await getUserPermissionKeys(userId);
    res.json({ userId, permissionKeys });
  }
);

router.post(
  '/users/:id/permissions/dry-run',
  permissionGate('admin.permissions.view'),
  async (req, res) => {
    const userId = Number(req.params.id);
    try {
      const result = await dryRunUserPermissions(req.session.userId, userId, req.body || {});
      res.json(result);
    } catch (err) {
      if (err instanceof PermissionDryRunError) {
        const body = { error: err.code, message: err.message };
        if (err.details) body.details = err.details;
        return res.status(err.status).json(body);
      }
      throw err;
    }
  }
);

router.put(
  '/users/:id/permissions',
  permissionGate('admin.permissions.manage'),
  async (req, res) => {
    const userId = Number(req.params.id);
    try {
      const result = await commitUserPermissions(req.session.userId, userId, req.body || {}, {
        ipAddress: req.ip
      });
      res.json(result);
    } catch (err) {
      if (err instanceof PermissionCommitError) {
        const body = { error: err.code, message: err.message };
        if (err.details) body.details = err.details;
        return res.status(err.status).json(body);
      }
      throw err;
    }
  }
);

router.get(
  '/settings/company',
  permissionGate(['admin.settings.view', 'admin.settings.manage']),
  async (_req, res) => {
    const settings = await getCompanySettings();
    res.json({ settings });
  }
);

router.patch(
  '/settings/company',
  permissionGate('admin.settings.manage'),
  async (req, res) => {
    try {
      const settings = await updateCompanySettings(req.session.userId, req.body || {}, req.ip);
      res.json({ settings });
    } catch (err) {
      if (err instanceof CompanySettingsError) {
        return res.status(err.status).json({ error: err.code, message: err.message });
      }
      throw err;
    }
  }
);

router.get(
  '/settings/prefixes',
  permissionGate(['admin.settings.view', 'admin.settings.manage']),
  async (_req, res) => {
    const prefixes = await getDocumentPrefixes();
    res.json({ prefixes });
  }
);

router.patch(
  '/settings/prefixes',
  permissionGate('admin.settings.manage'),
  async (req, res) => {
    try {
      const prefixes = await updateDocumentPrefixes(req.session.userId, req.body || {}, req.ip);
      res.json({ prefixes });
    } catch (err) {
      if (err instanceof DocumentPrefixesError) {
        return res.status(err.status).json({ error: err.code, message: err.message });
      }
      throw err;
    }
  }
);

router.get(
  '/settings/remote-access',
  permissionGate(['admin.settings.view', 'admin.settings.manage']),
  async (_req, res) => {
    const settings = await getRemoteAccessSettings();
    res.json({ settings });
  }
);

router.patch(
  '/settings/remote-access',
  permissionGate('admin.settings.manage'),
  async (req, res) => {
    try {
      const settings = await updateRemoteAccessSettings(req.session.userId, req.body || {}, req.ip);
      res.json({ settings });
    } catch (err) {
      if (err instanceof RemoteAccessError) {
        return res.status(err.status).json({ error: err.code, message: err.message });
      }
      throw err;
    }
  }
);

async function resolveRemoteAccessActor(req) {
  const rows = await query(
    `SELECT id, username, full_name FROM users WHERE id = :userId LIMIT 1`,
    { userId: req.session.userId }
  );
  const row = rows[0] || {};
  return {
    userId: req.session.userId,
    username: row.username || null,
    fullName: row.full_name || row.username || null
  };
}

router.get(
  '/remote-access/status',
  permissionGate(['admin.settings.view', 'admin.settings.manage']),
  async (_req, res) => {
    const status = getRemoteAccessStatus();
    res.json(status);
  }
);

router.post(
  '/remote-access/start',
  permissionGate('admin.settings.manage'),
  async (req, res) => {
    try {
      const actor = await resolveRemoteAccessActor(req);
      const result = await startRemoteAccess(actor, {
        reason: req.body?.reason,
        ipAddress: req.ip || req.socket?.remoteAddress || null
      });
      res.json(result);
    } catch (err) {
      if (err instanceof RemoteAccessRuntimeError) {
        return res.status(err.status).json({
          error: err.code,
          message: err.message,
          ...getRemoteAccessStatus()
        });
      }
      throw err;
    }
  }
);

router.post(
  '/remote-access/stop',
  permissionGate('admin.settings.manage'),
  async (req, res) => {
    try {
      const actor = await resolveRemoteAccessActor(req);
      const result = await stopRemoteAccess(actor, {
        reason: req.body?.reason,
        ipAddress: req.ip || req.socket?.remoteAddress || null
      });
      res.json(result);
    } catch (err) {
      if (err instanceof RemoteAccessRuntimeError) {
        return res.status(err.status).json({
          error: err.code,
          message: err.message,
          ...getRemoteAccessStatus()
        });
      }
      throw err;
    }
  }
);

router.post(
  '/remote-access/test',
  permissionGate(['admin.settings.view', 'admin.settings.manage']),
  async (_req, res) => {
    try {
      const result = await testRemoteAccessHealth();
      res.json(result);
    } catch (err) {
      if (err instanceof RemoteAccessRuntimeError) {
        return res.status(err.status).json({
          error: err.code,
          message: err.message,
          ...getRemoteAccessStatus()
        });
      }
      throw err;
    }
  }
);

router.post(
  '/roles',
  permissionGate('admin.permissions.manage'),
  async (req, res) => {
    try {
      const role = await createRole(req.session.userId, req.body || {}, req.ip);
      res.status(201).json({ role });
    } catch (err) {
      if (err instanceof RoleAdminError) {
        return res.status(err.status).json({ error: err.code, message: err.message });
      }
      throw err;
    }
  }
);

router.patch(
  '/roles/:id',
  permissionGate('admin.permissions.manage'),
  async (req, res) => {
    const roleId = Number(req.params.id);
    try {
      const role = await updateRole(req.session.userId, roleId, req.body || {}, req.ip);
      res.json({ role });
    } catch (err) {
      if (err instanceof RoleAdminError) {
        return res.status(err.status).json({ error: err.code, message: err.message });
      }
      throw err;
    }
  }
);

router.post(
  '/roles/:id/archive',
  permissionGate('admin.permissions.manage'),
  async (req, res) => {
    const roleId = Number(req.params.id);
    try {
      const role = await archiveRole(req.session.userId, roleId, req.body || {}, req.ip);
      res.json({ role });
    } catch (err) {
      if (err instanceof RoleAdminError) {
        return res.status(err.status).json({ error: err.code, message: err.message });
      }
      throw err;
    }
  }
);

router.post(
  '/positions',
  permissionGate('admin.permissions.manage'),
  async (req, res) => {
    try {
      const position = await createPosition(req.session.userId, req.body || {}, req.ip);
      res.status(201).json({ position });
    } catch (err) {
      if (err instanceof PositionAdminError) {
        return res.status(err.status).json({ error: err.code, message: err.message });
      }
      throw err;
    }
  }
);

router.patch(
  '/positions/:id',
  permissionGate('admin.permissions.manage'),
  async (req, res) => {
    const positionId = Number(req.params.id);
    try {
      const position = await updatePosition(req.session.userId, positionId, req.body || {}, req.ip);
      res.json({ position });
    } catch (err) {
      if (err instanceof PositionAdminError) {
        return res.status(err.status).json({ error: err.code, message: err.message });
      }
      throw err;
    }
  }
);

router.post(
  '/positions/:id/archive',
  permissionGate('admin.permissions.manage'),
  async (req, res) => {
    const positionId = Number(req.params.id);
    try {
      const position = await archivePosition(req.session.userId, positionId, req.body || {}, req.ip);
      res.json({ position });
    } catch (err) {
      if (err instanceof PositionAdminError) {
        return res.status(err.status).json({ error: err.code, message: err.message });
      }
      throw err;
    }
  }
);

router.get(
  '/users',
  permissionGate('admin.users.view'),
  async (req, res) => {
    const users = await listUsers({
      status: req.query.status,
      roleId: req.query.roleId,
      hasEmployee: req.query.hasEmployee,
      search: req.query.search,
      includeTest: req.query.includeTest
    });
    res.json({ users });
  }
);

router.get(
  '/employees/basic',
  permissionGate(['admin.users.view', 'admin.users.manage']),
  async (_req, res) => {
    const employees = await listEmployeesBasic();
    res.json({ employees });
  }
);

router.get(
  '/users/:id',
  permissionGate('admin.users.view'),
  async (req, res) => {
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId) || userId < 1) {
      return res.status(400).json({ error: 'VALIDATION', message: 'Geçersiz kullanıcı id' });
    }
    const user = await getUserById(userId);
    if (!user) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Kullanıcı bulunamadı' });
    }
    res.json({ user });
  }
);

router.post(
  '/users',
  permissionGate('admin.users.manage'),
  async (req, res) => {
    try {
      const user = await createUser(req.body || {}, req.session.userId, { ipAddress: req.ip });
      res.status(201).json({ user });
    } catch (err) {
      if (err instanceof UserAdminError) {
        return res.status(err.status).json({ error: err.code, message: err.message });
      }
      throw err;
    }
  }
);

router.patch(
  '/users/:id',
  permissionGate('admin.users.manage'),
  async (req, res) => {
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId) || userId < 1) {
      return res.status(400).json({ error: 'VALIDATION', message: 'Geçersiz kullanıcı id' });
    }
    try {
      const user = await updateUser(userId, req.body || {}, req.session.userId, { ipAddress: req.ip });
      res.json({ user });
    } catch (err) {
      if (err instanceof UserAdminError) {
        return res.status(err.status).json({ error: err.code, message: err.message });
      }
      throw err;
    }
  }
);

router.patch(
  '/users/:id/status',
  permissionGate('admin.users.manage'),
  async (req, res) => {
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId) || userId < 1) {
      return res.status(400).json({ error: 'VALIDATION', message: 'Geçersiz kullanıcı id' });
    }
    if (typeof req.body?.isActive !== 'boolean') {
      return res.status(400).json({ error: 'VALIDATION', message: 'isActive boolean gerekli' });
    }
    try {
      const user = await updateUserStatus(userId, req.body, req.session.userId, { ipAddress: req.ip });
      res.json({ user });
    } catch (err) {
      if (err instanceof UserAdminError) {
        return res.status(err.status).json({ error: err.code, message: err.message });
      }
      throw err;
    }
  }
);

router.patch(
  '/users/:id/password',
  permissionGate('admin.users.manage'),
  async (req, res) => {
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId) || userId < 1) {
      return res.status(400).json({ error: 'VALIDATION', message: 'Geçersiz kullanıcı id' });
    }
    if (!req.body?.newPassword) {
      return res.status(400).json({ error: 'VALIDATION', message: 'newPassword gerekli' });
    }
    try {
      const user = await resetUserPassword(userId, req.body, req.session.userId, { ipAddress: req.ip });
      res.json({ user });
    } catch (err) {
      if (err instanceof UserAdminError) {
        return res.status(err.status).json({ error: err.code, message: err.message });
      }
      throw err;
    }
  }
);

router.get(
  '/activity-logs',
  permissionGate('admin.logs.view'),
  async (req, res) => {
    const page = await listFiltered({
      limit: req.query.limit,
      offset: req.query.offset,
      userId: req.query.userId,
      action: req.query.action,
      moduleKey: req.query.module,
      entityType: req.query.entityType,
      dateFrom: req.query.dateFrom,
      dateTo: req.query.dateTo,
      search: req.query.search,
      result: req.query.result
    });

    res.json(page);
  }
);

module.exports = router;
