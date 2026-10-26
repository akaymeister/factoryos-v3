'use strict';

const { query } = require('../config/db');
const { isTestUsername, isTestRoleSlug, isTestPositionCode, shouldIncludeTest } = require('../utils/testEntityFilter');

const USER_LIST_SQL = `
  SELECT u.id, u.username, u.email, u.full_name, u.preferred_locale,
         u.is_active, u.must_change_password, u.last_login_at,
         u.created_at, u.updated_at,
         u.archived_at, u.archived_by, u.archive_reason,
         r.id AS role_id, r.slug AS role_slug, r.name AS role_name
  FROM users u
  INNER JOIN roles r ON r.id = u.role_id
`;

const USER_DETAIL_SQL = `
  SELECT u.id, u.username, u.email, u.full_name, u.preferred_locale,
         u.is_active, u.must_change_password, u.last_login_at,
         u.created_at, u.updated_at,
         u.archived_at, u.archived_by, u.archive_reason,
         r.id AS role_id, r.slug AS role_slug, r.name AS role_name,
         e.id AS employee_id, e.full_name AS employee_name,
         e.position_id, p.name AS position_name
  FROM users u
  INNER JOIN roles r ON r.id = u.role_id
  LEFT JOIN hr_employees e ON e.user_id = u.id
  LEFT JOIN hr_positions p ON p.id = e.position_id
  WHERE u.id = :userId
  LIMIT 1
`;

function mapUserListItem(row) {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    displayName: row.full_name,
    roleId: row.role_id,
    roleSlug: row.role_slug,
    roleName: row.role_name,
    isActive: Boolean(row.is_active),
    mustChangePassword: Boolean(row.must_change_password),
    lastLoginAt: row.last_login_at,
    createdAt: row.created_at,
    preferredLocale: row.preferred_locale,
    archivedAt: row.archived_at ?? null,
    archiveReason: row.archive_reason ?? null
  };
}

function mapUserDetail(row) {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    displayName: row.full_name,
    roleId: row.role_id,
    roleSlug: row.role_slug,
    roleName: row.role_name,
    linkedEmployeeId: row.employee_id ?? null,
    employeeName: row.employee_name ?? null,
    positionId: row.position_id ?? null,
    positionName: row.position_name ?? null,
    isActive: Boolean(row.is_active),
    mustChangePassword: Boolean(row.must_change_password),
    lastLoginAt: row.last_login_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    preferredLocale: row.preferred_locale,
    archivedAt: row.archived_at ?? null,
    archivedBy: row.archived_by ?? null,
    archiveReason: row.archive_reason ?? null
  };
}

function deriveCategory(permKey) {
  const parts = String(permKey || '').split('.');
  if (parts.length >= 2) return parts[parts.length - 2];
  return parts[0] || 'core';
}

function mapPermissionItem(row) {
  const moduleKey = row.module_key || null;
  const key = row.perm_key;
  return {
    id: row.id,
    key,
    description: row.description || row.name || null,
    moduleKey,
    category: deriveCategory(key)
  };
}

async function listPermissionsCatalog() {
  const rows = await query(
    `SELECT id, perm_key, name, description, module_key, created_at
     FROM permissions
     ORDER BY module_key, perm_key`
  );

  const permissions = rows.map((row) => ({
    ...mapPermissionItem(row),
    name: row.name,
    createdAt: row.created_at
  }));

  const groupsMap = new Map();
  for (const perm of permissions) {
    const moduleKey = perm.moduleKey || 'core';
    if (!groupsMap.has(moduleKey)) groupsMap.set(moduleKey, []);
    groupsMap.get(moduleKey).push(perm);
  }

  const groups = [...groupsMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([moduleKey, modulePermissions]) => ({
      moduleKey,
      permissions: modulePermissions
    }));

  return { permissions, groups };
}

async function listPermissions() {
  const { permissions } = await listPermissionsCatalog();
  return permissions;
}

function mapRoleSummary(row) {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description || null,
    isActive: row.is_active !== undefined ? Boolean(row.is_active) : true,
    isSystem: Boolean(row.is_system),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    permissionCount: Number(row.permission_count || 0),
    userCount: Number(row.user_count || 0)
  };
}

async function fetchRolePermissions(roleId) {
  const rows = await query(
    `SELECT p.id, p.perm_key, p.name, p.description, p.module_key
     FROM permissions p
     INNER JOIN role_permissions rp ON rp.permission_id = p.id
     WHERE rp.role_id = :roleId
     ORDER BY p.module_key, p.perm_key`,
    { roleId }
  );
  return rows.map(mapPermissionItem);
}

async function listRoles(options = {}) {
  const includeTest = shouldIncludeTest(options.includeTest);
  const rows = await query(
    `SELECT r.id, r.slug, r.name, r.description, r.is_system, r.is_active, r.company_id, r.created_at, r.updated_at,
            COUNT(DISTINCT rp.permission_id) AS permission_count,
            COUNT(DISTINCT u.id) AS user_count
     FROM roles r
     LEFT JOIN role_permissions rp ON rp.role_id = r.id
     LEFT JOIN users u ON u.role_id = r.id
     GROUP BY r.id, r.slug, r.name, r.description, r.is_system, r.is_active, r.company_id, r.created_at, r.updated_at
     ORDER BY r.name`
  );
  return rows
    .map(mapRoleSummary)
    .filter((r) => includeTest || !isTestRoleSlug(r.slug))
    .filter((r) => {
      const status = options.status || 'active';
      if (status === 'all') return true;
      if (status === 'archived') return r.isActive === false;
      return r.isActive !== false;
    });
}

async function getRoleById(roleId) {
  const rows = await query(
    `SELECT r.id, r.slug, r.name, r.description, r.is_system, r.is_active, r.company_id, r.created_at, r.updated_at,
            COUNT(DISTINCT rp.permission_id) AS permission_count,
            COUNT(DISTINCT u.id) AS user_count
     FROM roles r
     LEFT JOIN role_permissions rp ON rp.role_id = r.id
     LEFT JOIN users u ON u.role_id = r.id
     WHERE r.id = :roleId
     GROUP BY r.id, r.slug, r.name, r.description, r.is_system, r.is_active, r.company_id, r.created_at, r.updated_at
     LIMIT 1`,
    { roleId }
  );
  if (!rows.length) return null;
  const permissions = await fetchRolePermissions(roleId);
  return { ...mapRoleSummary(rows[0]), permissions };
}

function mapPositionSummary(row) {
  return {
    id: row.id,
    name: row.name,
    slug: row.code,
    code: row.code,
    description: row.description || null,
    isActive: Boolean(row.is_active),
    createdAt: row.created_at,
    updatedAt: row.updated_at || null,
    employeeCount: Number(row.employee_count || 0),
    permissionCount: Number(row.permission_count || 0)
  };
}

async function fetchPositionPermissions(positionId) {
  const rows = await query(
    `SELECT p.id, p.perm_key, p.name, p.description, p.module_key
     FROM permissions p
     INNER JOIN position_permissions pp ON pp.permission_id = p.id
     WHERE pp.position_id = :positionId
     ORDER BY p.module_key, p.perm_key`,
    { positionId }
  );
  return rows.map(mapPermissionItem);
}

async function listPositions(options = {}) {
  const includeTest = shouldIncludeTest(options.includeTest);
  const rows = await query(
    `SELECT p.id, p.code, p.name, p.description, p.is_active, p.created_at, p.updated_at,
            COUNT(DISTINCT pp.permission_id) AS permission_count,
            COUNT(DISTINCT e.id) AS employee_count
     FROM positions p
     LEFT JOIN position_permissions pp ON pp.position_id = p.id
     LEFT JOIN employees e ON e.position_id = p.id AND e.is_active = 1
     GROUP BY p.id, p.code, p.name, p.description, p.is_active, p.created_at, p.updated_at
     ORDER BY p.name`
  );
  return rows
    .map(mapPositionSummary)
    .filter((p) => includeTest || !isTestPositionCode(p.code))
    .filter((p) => {
      const status = options.status || 'active';
      if (status === 'all') return true;
      if (status === 'archived') return p.isActive === false;
      return p.isActive === true;
    });
}

async function getPositionById(positionId) {
  const rows = await query(
    `SELECT p.id, p.code, p.name, p.description, p.is_active, p.created_at, p.updated_at,
            COUNT(DISTINCT pp.permission_id) AS permission_count,
            COUNT(DISTINCT e.id) AS employee_count
     FROM positions p
     LEFT JOIN position_permissions pp ON pp.position_id = p.id
     LEFT JOIN employees e ON e.position_id = p.id AND e.is_active = 1
     WHERE p.id = :positionId
     GROUP BY p.id, p.code, p.name, p.description, p.is_active, p.created_at, p.updated_at
     LIMIT 1`,
    { positionId }
  );
  if (!rows.length) return null;
  const permissions = await fetchPositionPermissions(positionId);
  return { ...mapPositionSummary(rows[0]), permissions };
}

async function listUsers(filters = {}) {
  const includeTest = shouldIncludeTest(filters.includeTest);
  let sql = `${USER_LIST_SQL}
    LEFT JOIN hr_employees e ON e.user_id = u.id
    WHERE 1=1`;
  const params = {};

  if (!includeTest) {
    sql += ` AND u.username NOT IN ('permission_tester', 'viewer')`;
  }

  if (filters.status === 'active') {
    sql += ' AND u.is_active = 1 AND u.archived_at IS NULL';
  } else if (filters.status === 'inactive') {
    sql += ' AND u.is_active = 0 AND u.archived_at IS NULL';
  } else if (filters.status === 'archived') {
    sql += ' AND u.archived_at IS NOT NULL';
  } else if (filters.status === 'all') {
    /* no extra filter */
  } else if (filters.status === 'active_only') {
    sql += ' AND u.is_active = 1 AND u.archived_at IS NULL';
  } else {
    sql += ' AND u.archived_at IS NULL';
  }

  if (filters.roleId) {
    sql += ' AND u.role_id = :roleId';
    params.roleId = Number(filters.roleId);
  }

  if (filters.hasEmployee === 'yes') {
    sql += ' AND e.id IS NOT NULL';
  } else if (filters.hasEmployee === 'no') {
    sql += ' AND e.id IS NULL';
  }

  if (filters.search) {
    sql += ' AND (u.username LIKE :search OR u.full_name LIKE :search OR u.email LIKE :search)';
    params.search = `%${String(filters.search).trim()}%`;
  }

  sql += ' ORDER BY u.username';
  const rows = await query(sql, params);
  return rows.map(mapUserListItem);
}

async function getUserById(userId) {
  const rows = await query(USER_DETAIL_SQL, { userId });
  if (!rows.length) return null;
  return mapUserDetail(rows[0]);
}

async function listEmployeesBasic() {
  const rows = await query(
    `SELECT e.id, e.full_name, e.position_id, e.employment_status, e.user_id,
            p.name AS position_name, d.name AS department_name
     FROM hr_employees e
     LEFT JOIN hr_positions p ON p.id = e.position_id
     LEFT JOIN hr_departments d ON d.id = e.department_id
     WHERE e.employment_status = 'active'
     ORDER BY e.full_name`
  );
  return rows.map((row) => ({
    id: row.id,
    displayName: row.full_name,
    positionId: row.position_id ?? null,
    positionName: [row.department_name, row.position_name].filter(Boolean).join(' / ') || null,
    linkedUserId: row.user_id ?? null,
    isActive: true
  }));
}

async function getPermissionMatrix() {
  const { permissions, groups } = await listPermissionsCatalog();

  const roleRows = await query(
    `SELECT r.id, r.slug, r.name, p.perm_key
     FROM roles r
     LEFT JOIN role_permissions rp ON rp.role_id = r.id
     LEFT JOIN permissions p ON p.id = rp.permission_id
     ORDER BY r.slug, p.perm_key`
  );

  const rolesMap = new Map();
  for (const row of roleRows) {
    if (!rolesMap.has(row.id)) {
      rolesMap.set(row.id, {
        id: row.id,
        slug: row.slug,
        name: row.name,
        permissionKeys: []
      });
    }
    if (row.perm_key) {
      rolesMap.get(row.id).permissionKeys.push(row.perm_key);
    }
  }

  const positionRows = await query(
    `SELECT p.id, p.code, p.name, perm.perm_key
     FROM positions p
     LEFT JOIN position_permissions pp ON pp.position_id = p.id
     LEFT JOIN permissions perm ON perm.id = pp.permission_id
     ORDER BY p.name, perm.perm_key`
  );

  const positionsMap = new Map();
  for (const row of positionRows) {
    if (!positionsMap.has(row.id)) {
      positionsMap.set(row.id, {
        id: row.id,
        slug: row.code,
        name: row.name,
        permissionKeys: []
      });
    }
    if (row.perm_key) {
      positionsMap.get(row.id).permissionKeys.push(row.perm_key);
    }
  }

  const userRows = await query(
    `SELECT u.id, u.username, u.full_name, r.slug AS role_slug, p.perm_key
     FROM users u
     INNER JOIN roles r ON r.id = u.role_id
     LEFT JOIN user_permissions up ON up.user_id = u.id
     LEFT JOIN permissions p ON p.id = up.permission_id
     WHERE u.is_active = 1
     ORDER BY u.username, p.perm_key`
  );

  const usersMap = new Map();
  for (const row of userRows) {
    if (!usersMap.has(row.id)) {
      usersMap.set(row.id, {
        id: row.id,
        slug: row.username,
        name: row.full_name,
        roleSlug: row.role_slug,
        permissionKeys: []
      });
    }
    if (row.perm_key) {
      usersMap.get(row.id).permissionKeys.push(row.perm_key);
    }
  }

  return {
    permissions,
    roles: [...rolesMap.values()],
    positions: [...positionsMap.values()],
    users: [...usersMap.values()],
    groups
  };
}

module.exports = {
  listPermissions,
  listPermissionsCatalog,
  getPermissionMatrix,
  listRoles,
  getRoleById,
  listPositions,
  getPositionById,
  listUsers,
  getUserById,
  listEmployeesBasic,
  mapUserListItem,
  mapUserDetail,
  mapPermissionItem
};
