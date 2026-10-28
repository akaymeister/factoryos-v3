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
const overhead = require('../services/factoryOverheadService');
const distribution = require('../services/factoryOverheadDistributionService');
const detail = require('../services/factoryDetailService');
const fiscal = require('../services/fiscalYearService');
const { overviewFlags } = require('../services/projectViewFlags');
const { FiscalError } = require('../services/fiscalPeriodGuard');

const router = express.Router();

router.use(requireAuth);
router.use(moduleRegistryGuard('factory'));

function handleError(err, res) {
  if (err instanceof FiscalError) return res.status(err.status).json(err.body());
  if (err instanceof FactoryError) {
    const body = { error: err.code, message: err.message };
    if (err.blockers) body.blockers = err.blockers;
    if (err.fingerprint) body.fingerprint = err.fingerprint;
    return res.status(err.status).json(body);
  }
  if (err && Number.isInteger(err.status) && err.status >= 400 && err.status < 500 && err.code) {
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

router.get('/overhead/:month', permissionGate(['module.factory', 'factory.overhead.view'], 'all'), async (req, res) => {
  try {
    res.json(await overhead.monthPool(req.query.factoryId, req.params.month));
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/overhead-classifications', permissionGate(['module.factory', 'factory.overhead.view'], 'all'), async (_req, res) => {
  try {
    res.json(await overhead.classificationSubjects());
  } catch (err) {
    return handleError(err, res);
  }
});

router.put('/overhead-classifications', permissionGate(['module.factory', 'factory.overhead.manage'], 'all'), async (req, res) => {
  try {
    res.json(await overhead.setClassification(
      req.session.userId,
      req.body || {},
      req.ip || req.socket?.remoteAddress || null
    ));
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/overhead/:month/distribution', permissionGate(['module.factory', 'factory.distributions.view'], 'all'), async (req, res) => {
  try {
    res.json(await distribution.buildPreview(req.query.factoryId, req.params.month));
  } catch (err) {
    return handleError(err, res);
  }
});

router.post('/overhead/:month/distribution', permissionGate(['module.factory', 'factory.overhead.distribute'], 'all'), async (req, res) => {
  try {
    res.status(201).json(await distribution.distribute(
      req.session.userId,
      req.body?.factoryId,
      req.params.month,
      req.body || {},
      req.ip || req.socket?.remoteAddress || null
    ));
  } catch (err) {
    return handleError(err, res);
  }
});

router.post('/overhead/:month/distribution/correction', permissionGate(['module.factory', 'factory.overhead.distribute'], 'all'), async (req, res) => {
  try {
    res.status(201).json(await distribution.correct(
      req.session.userId,
      req.body?.factoryId,
      req.params.month,
      req.body || {},
      req.ip || req.socket?.remoteAddress || null
    ));
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/overhead-distributions', permissionGate(['module.factory', 'factory.distributions.view'], 'all'), async (req, res) => {
  try {
    res.json({ distributions: await distribution.history(req.query.factoryId, req.query.month || null) });
  } catch (err) {
    return handleError(err, res);
  }
});

async function summaryFlags(userId) {
  const [canOverhead, canDistributions, canStock, canStockCost] = await Promise.all([
    gateUser(userId, ['factory.overhead.view']),
    gateUser(userId, ['factory.distributions.view']),
    gateUser(userId, ['factory.stock.view']),
    gateUser(userId, ['stock.cost.view'])
  ]);
  return { canOverhead, canDistributions, canStock, canStockCost };
}

router.get('/summary', permissionGate(['module.factory', 'factory.overview.view'], 'all'), async (req, res) => {
  try {
    res.json(await detail.yearSummary(req.query.year || new Date().getFullYear(), await summaryFlags(req.session.userId)));
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/reports', permissionGate(['module.factory', 'factory.reports.view'], 'all'), async (req, res) => {
  try {
    res.json(await detail.yearSummary(req.query.year || new Date().getFullYear(), await summaryFlags(req.session.userId)));
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/stock', permissionGate(['module.factory', 'factory.stock.view'], 'all'), async (req, res) => {
  try {
    res.json(await detail.stockSummary({ canViewCost: await gateUser(req.session.userId, ['stock.cost.view']) }));
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/personnel/:month', permissionGate(['module.factory', 'factory.personnel.view'], 'all'), async (req, res) => {
  try {
    res.json(await detail.personnel(req.params.month, { canViewPayroll: await gateUser(req.session.userId, ['hr.payroll.view']) }));
  } catch (err) {
    return handleError(err, res);
  }
});

const FISCAL_VIEW = permissionGate(['module.factory', 'factory.fiscal.view'], 'all');

router.get('/fiscal-years', FISCAL_VIEW, async (req, res) => {
  try {
    res.json(await fiscal.listYears());
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/fiscal-years/:year/report', FISCAL_VIEW, async (req, res) => {
  try {
    const userId = req.session.userId;
    const { canOverhead, canDistributions } = await summaryFlags(userId);
    res.json(await fiscal.report(req.params.year, {
      flags: await overviewFlags(userId),
      factoryFlags: { canOverhead, canDistributions },
      canCashFlow: await gateUser(userId, ['module.finance', 'finance.balances.view'], 'all')
    }));
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/fiscal-years/:year/closing-preview', FISCAL_VIEW, async (req, res) => {
  try {
    res.json(await fiscal.closingPreview(req.params.year, { flags: await overviewFlags(req.session.userId) }));
  } catch (err) {
    return handleError(err, res);
  }
});

router.post('/fiscal-years/:year/close', permissionGate(['module.factory', 'factory.fiscal.close'], 'all'), async (req, res) => {
  try {
    res.json(await fiscal.close(req.session.userId, req.params.year, req.body || {}, {
      ipAddress: req.ip || req.socket?.remoteAddress || null
    }));
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/fiscal-years/:year/corrections', FISCAL_VIEW, async (req, res) => {
  try {
    res.json(await fiscal.corrections(req.params.year));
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
