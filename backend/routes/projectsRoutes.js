'use strict';

const express = require('express');
const { requireAuth } = require('../middleware/requireAuth');
const { permissionGate, gateUser } = require('../middleware/permissionGate');
const { moduleRegistryGuard } = require('../middleware/moduleRegistryGuard');
const { getHubCardsForPage } = require('../services/adminRegistryService');
const {
  ProjectError,
  listProjects,
  getProjectById,
  previewProjectCode,
  getSystemProjectPrefix,
  listResponsibleUserOptions,
  createProject,
  updateProject,
  changeProjectStatus,
  archiveProject,
  VALID_STATUSES
} = require('../services/projectService');
const { listContracts, createContract, updateContract } = require('../services/projectContractService');
const { listReceipts } = require('../services/projectReceiptService');
const receivables = require('../services/financeReceivablesService');
const { FinanceError } = require('../services/financeService');
const { projectOverview } = require('../services/projectOverviewService');
const { financeSummary } = require('../services/projectFinanceService');
const { financeSummaryPdf } = require('../services/projectFinancePdfService');
const { projectSupply } = require('../services/projectSupplyService');
const { projectLabor } = require('../services/projectLaborService');
const { projectExpenses } = require('../services/projectExpenseService');
const quotes = require('../services/projectQuoteService');
const { resolveMoneySettings, listCurrencies } = require('../services/moneyService');
const { resolveHrReportingRate } = require('../services/hrFxService');

const router = express.Router();

router.use(requireAuth);
router.use(moduleRegistryGuard('projects'));

function handleError(err, res) {
  if (err instanceof ProjectError) {
    return res.status(err.status).json({ error: err.code, message: err.message });
  }
  throw err;
}

function tabGate(permKey) {
  return permissionGate(['projects.view', permKey], 'all');
}

function tabGateAny(permKeys) {
  return async (req, res, next) => {
    if (!req.session?.userId) return res.status(401).json({ error: 'UNAUTHORIZED' });
    const base = await gateUser(req.session.userId, ['projects.view'], 'all');
    const tab = base && await gateUser(req.session.userId, permKeys, 'any');
    if (!tab) return res.status(403).json({ error: 'FORBIDDEN', required: ['projects.view', ...permKeys] });
    next();
  };
}

router.get('/hub', permissionGate(['module.projects', 'projects.hub.view'], 'all'), async (req, res) => {
  const cards = await getHubCardsForPage('projects.hub', req.session.userId, gateUser);
  res.json({ cards });
});

router.get(
  '/meta/responsible-users',
  permissionGate(['projects.create', 'projects.edit'], 'any'),
  async (_req, res) => {
    const users = await listResponsibleUserOptions();
    res.json({ users });
  }
);

router.get(
  '/meta/code-prefix',
  permissionGate(['projects.create', 'projects.view'], 'any'),
  async (_req, res) => {
    try {
      const projectPrefix = await getSystemProjectPrefix();
      res.json({ projectPrefix });
    } catch (err) {
      return handleError(err, res);
    }
  }
);

router.get('/preview-code', permissionGate('projects.create'), async (req, res) => {
  try {
    const preview = await previewProjectCode(req.query.projectShortCode);
    res.json(preview);
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/suggest-code', permissionGate('projects.create'), async (req, res) => {
  try {
    const preview = await previewProjectCode(req.query.projectShortCode || 'X');
    res.json({ projectCode: preview.preview, ...preview });
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/', permissionGate('projects.view'), async (req, res) => {
  const projects = await listProjects({
    status: req.query.status,
    search: req.query.search
  });
  res.json({ projects });
});

router.get('/finance/summary', permissionGate(['projects.view', 'projects.finance.view'], 'all'), async (req, res) => {
  try {
    res.json(await financeSummary({
      status: req.query.status,
      search: req.query.search,
      flags: await overviewFlags(req.session.userId)
    }));
  } catch (err) {
    return handleError(err, res);
  }
});

router.get(
  '/finance/pdf',
  permissionGate(['projects.view', 'projects.finance.view', 'projects.finance.print'], 'all'),
  async (req, res) => {
    try {
      const { buffer, filename } = await financeSummaryPdf({
        status: req.query.status,
        search: req.query.search,
        locale: req.query.lang,
        flags: await overviewFlags(req.session.userId)
      });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(buffer);
    } catch (err) {
      return handleError(err, res);
    }
  }
);

router.get('/statuses/list', permissionGate('projects.view'), (_req, res) => {
  res.json({ statuses: VALID_STATUSES.filter((s) => s !== 'archived') });
});

router.get('/quotes', tabGate('projects.quotes.view'), async (req, res) => {
  try {
    res.json({ quotes: await quotes.listQuotes({ status: req.query.status, search: req.query.search }) });
  } catch (err) {
    return handleError(err, res);
  }
});

router.post('/quotes', tabGate('projects.quotes.manage'), async (req, res) => {
  try {
    res.status(201).json(await quotes.createQuote(req.session.userId, req.body || {}));
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/quotes/:quoteId', tabGate('projects.quotes.view'), async (req, res) => {
  try {
    res.json(await quotes.getQuote(req.params.quoteId));
  } catch (err) {
    return handleError(err, res);
  }
});

router.post('/quotes/:quoteId/revisions', tabGate('projects.quotes.manage'), async (req, res) => {
  try {
    res.status(201).json(await quotes.addRevision(req.params.quoteId, req.session.userId, req.body || {}));
  } catch (err) {
    return handleError(err, res);
  }
});

router.patch('/quotes/:quoteId/status', tabGate('projects.quotes.manage'), async (req, res) => {
  try {
    res.json(await quotes.setStatus(req.params.quoteId, req.session.userId, req.body || {}));
  } catch (err) {
    return handleError(err, res);
  }
});

router.post('/quotes/:quoteId/convert', tabGate('projects.quotes.convert'), async (req, res) => {
  try {
    res.json(await quotes.convertQuote(req.params.quoteId, req.session.userId, req.body || {}));
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/meta/money', permissionGate('projects.view'), async (_req, res) => {
  const money = await resolveMoneySettings();
  const fx = await resolveHrReportingRate();
  const currencies = await listCurrencies({ activeOnly: true });
  res.json({
    localCurrency: money.localCurrencyCode,
    reportingCurrency: money.reportingCurrencyCode,
    todayRate: fx && !fx.error ? fx.rate : null,
    todayRateError: fx && fx.error ? fx.message : null,
    currencies: currencies.map((row) => row.code)
  });
});

async function costFlags(userId) {
  return {
    canViewPurchaseCost: await gateUser(userId, ['purchasing.cost.view']),
    canViewStockCost: await gateUser(userId, ['stock.cost.view'])
  };
}

async function overviewFlags(userId) {
  return {
    ...(await costFlags(userId)),
    canViewContracts: await gateUser(userId, ['projects.contracts.view']),
    canViewPayments: await gateUser(userId, ['projects.payments.view']),
    canViewSupply: await gateUser(userId, ['projects.supply.view']),
    canViewLabor: await gateUser(userId, ['projects.labor.view']),
    canViewExpenses: await gateUser(userId, ['projects.expenses.view'])
  };
}

router.get('/:id/overview', tabGate('projects.overview.view'), async (req, res) => {
  try {
    res.json(await projectOverview(req.params.id, await overviewFlags(req.session.userId)));
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/:id/contracts', tabGateAny(['projects.contracts.view', 'projects.payments.view']), async (req, res) => {
  try {
    res.json(await listContracts(req.params.id));
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/:id/expenses', tabGate('projects.expenses.view'), async (req, res) => {
  try {
    res.json(await projectExpenses(req.params.id));
  } catch (err) {
    return handleError(err, res);
  }
});

router.post('/:id/contracts', tabGate('projects.contracts.manage'), async (req, res) => {
  try {
    const contract = await createContract(req.params.id, req.body || {}, req.session.userId);
    res.status(201).json({ contract });
  } catch (err) {
    return handleError(err, res);
  }
});

router.patch('/:id/contracts/:contractId', tabGate('projects.contracts.manage'), async (req, res) => {
  try {
    const contract = await updateContract(req.params.id, req.params.contractId, req.body || {}, req.session.userId);
    res.json({ contract });
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/:id/customer-receivables', tabGate('projects.payments.view'), async (req, res) => {
  try {
    res.json(await receivables.projectSummary(req.params.id));
  } catch (err) {
    if (err instanceof FinanceError) {
      return res.status(err.status).json({ error: err.code, message: err.message });
    }
    handleError(err, res);
  }
});

router.get('/:id/receipts', tabGate('projects.payments.view'), async (req, res) => {
  try {
    res.json(await listReceipts(req.params.id));
  } catch (err) {
    return handleError(err, res);
  }
});

router.post('/:id/receipts', tabGate('projects.payments.manage'), async (_req, res) => {
  res.status(409).json({
    error: 'RECEIPT_ENTRY_MOVED',
    message: 'Tahsilat Ödeme İşlemleri para girişinden yazılır. Bu ekran geçmiş tahsilatları gösterir.'
  });
});

router.get('/:id/supply', tabGate('projects.supply.view'), async (req, res) => {
  try {
    res.json(await projectSupply(req.params.id, await costFlags(req.session.userId)));
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/:id/labor', tabGate('projects.labor.view'), async (req, res) => {
  try {
    res.json(await projectLabor(req.params.id));
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/:id', permissionGate('projects.view'), async (req, res) => {
  try {
    const project = await getProjectById(req.params.id);
    if (!project) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Proje bulunamadı' });
    }
    res.json({ project });
  } catch (err) {
    return handleError(err, res);
  }
});

router.post('/', permissionGate('projects.create'), async (req, res) => {
  try {
    const project = await createProject(
      req.session.userId,
      req.body || {},
      req.ip || req.socket?.remoteAddress || null
    );
    res.status(201).json({ project });
  } catch (err) {
    return handleError(err, res);
  }
});

router.patch('/:id', permissionGate('projects.edit'), async (req, res) => {
  try {
    const project = await updateProject(
      req.session.userId,
      req.params.id,
      req.body || {},
      req.ip || req.socket?.remoteAddress || null
    );
    res.json({ project });
  } catch (err) {
    return handleError(err, res);
  }
});

router.patch('/:id/status', permissionGate('projects.status.change'), async (req, res) => {
  try {
    const project = await changeProjectStatus(
      req.session.userId,
      req.params.id,
      req.body || {},
      req.ip || req.socket?.remoteAddress || null
    );
    res.json({ project });
  } catch (err) {
    return handleError(err, res);
  }
});

router.post('/:id/archive', permissionGate('projects.archive'), async (req, res) => {
  try {
    const project = await archiveProject(
      req.session.userId,
      req.params.id,
      req.body || {},
      req.ip || req.socket?.remoteAddress || null
    );
    res.json({ project });
  } catch (err) {
    return handleError(err, res);
  }
});

module.exports = router;
