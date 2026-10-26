'use strict';

const {
  userHasAnyPermission,
  userHasAllPermissions
} = require('../services/permissionResolver');

function checkPermissions(userId, required, mode) {
  if (mode === 'all') return userHasAllPermissions(userId, required);
  return userHasAnyPermission(userId, required);
}

/**
 * PermissionGate middleware factory
 * @param {string|string[]} permKeys
 * @param {'any'|'all'} mode
 */
function permissionGate(permKeys, mode = 'any') {
  const required = Array.isArray(permKeys) ? permKeys : [permKeys];

  return async (req, res, next) => {
    if (!req.session?.userId) {
      return res.status(401).json({ error: 'UNAUTHORIZED' });
    }

    const allowed = await checkPermissions(req.session.userId, required, mode);
    if (!allowed) {
      return res.status(403).json({ error: 'FORBIDDEN', required });
    }
    next();
  };
}

/** Nav/registry için async helper */
async function gateUser(userId, required = [], mode = 'any') {
  if (!required.length) return true;
  return checkPermissions(userId, required, mode);
}

module.exports = { permissionGate, gateUser, checkPermissions };
