'use strict';

const express = require('express');
const { requireAuth } = require('../middleware/requireAuth');
const { permissionGate, gateUser } = require('../middleware/permissionGate');
const { moduleRegistryGuard } = require('../middleware/moduleRegistryGuard');
const { getHubCardsForPage } = require('../services/adminRegistryService');
const {
  FactoryError,
  requireFactoryIdentity,
  updateFactoryName
} = require('../services/factoryService');
const { userCanViewPurchasingCost, getCurrencyCodes } = require('../services/purchasingCommon');
const { listFactoryPurchasing } = require('../services/purchasingTargetService');

const router = express.Router();

router.use(requireAuth);
router.use(moduleRegistryGuard('factory'));

function handleError(err, res) {
  if (err instanceof FactoryError) {
    return res.status(err.status).json({ error: err.code, message: err.message });
  }
  return res.status(500).json({ error: 'FACTORY_ERROR', message: err.message });
}

router.get('/hub', permissionGate(['module.factory', 'factory.hub.view'], 'all'), async (req, res) => {
  try {
    const cards = await getHubCardsForPage('factory.hub', req.session.userId, gateUser);
    res.json({ cards });
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/identity', permissionGate(['module.factory', 'factory.identity.view'], 'all'), async (_req, res) => {
  try {
    const factory = await requireFactoryIdentity();
    res.json({ factory });
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/purchasing', permissionGate(['module.factory', 'factory.purchasing.view'], 'all'), async (req, res) => {
  try {
    const factory = await requireFactoryIdentity();
    const canViewCost = await userCanViewPurchasingCost(req.session.userId);
    const data = await listFactoryPurchasing(factory.id, { canViewCost, limit: req.query.limit });
    const { localCurrencyCode } = await getCurrencyCodes();
    res.json({
      factory: { id: factory.id, code: factory.code, name: factory.name },
      canViewCost,
      localCurrencyCode: canViewCost ? localCurrencyCode : null,
      ...data
    });
  } catch (err) {
    return handleError(err, res);
  }
});

router.patch('/identity', permissionGate(['module.factory', 'factory.identity.manage'], 'all'), async (req, res) => {
  try {
    const factory = await updateFactoryName(
      req.session.userId,
      req.body || {},
      req.ip || req.socket?.remoteAddress || null
    );
    res.json({ factory });
  } catch (err) {
    return handleError(err, res);
  }
});

module.exports = router;
