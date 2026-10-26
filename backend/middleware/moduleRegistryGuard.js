'use strict';

const { getModuleActive } = require('../services/adminRegistryService');

/**
 * Pasif modül → operasyonel API 403
 * moduleKey: route param, body veya sabit string
 */
function moduleRegistryGuard(moduleKeySource) {
  return async (req, res, next) => {
    const moduleKey =
      typeof moduleKeySource === 'function'
        ? moduleKeySource(req)
        : moduleKeySource || req.params.moduleKey || req.body?.moduleKey;

    if (!moduleKey) return next();

    const mod = await getModuleActive(moduleKey);
    if (!mod) {
      return res.status(404).json({ error: 'MODULE_NOT_FOUND', moduleKey });
    }
    if (!mod.is_active) {
      return res.status(403).json({
        error: 'MODULE_INACTIVE',
        message: 'Modül pasif durumda',
        moduleKey
      });
    }
    next();
  };
}

module.exports = { moduleRegistryGuard };
