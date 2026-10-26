'use strict';

const express = require('express');
const { requireAuth } = require('../middleware/requireAuth');
const { permissionGate, gateUser } = require('../middleware/permissionGate');
const { moduleRegistryGuard } = require('../middleware/moduleRegistryGuard');
const { getHubCardsForPage } = require('../services/adminRegistryService');
const fin = require('../services/financeService');
const collections = require('../services/customerCollectionService');
const { ProjectError } = require('../services/projectService');
const payables = require('../services/financePayablesService');
const receivables = require('../services/financeReceivablesService');
const desk = require('../services/financeCashDeskService');
const { ApprovalError } = require('../services/approvalService');

const router = express.Router();
router.use(requireAuth);
router.use(moduleRegistryGuard('finance'));
router.use(permissionGate('module.finance'));
router.use(async (req, res, next) => {
  try {
    await fin.assertFinanceSchema();
    next();
  } catch (err) {
    const safe = fin.asSchemaError(err);
    if (safe) return res.status(safe.status).json({ error: safe.code, message: safe.message });
    next(err);
  }
});

function handle(fn) {
  return async (req, res, next) => {
    try {
      await fn(req, res);
    } catch (err) {
      const safe = fin.asSchemaError(err);
      if (safe) return res.status(safe.status).json({ error: safe.code, message: safe.message });
      if (err instanceof fin.FinanceError || err instanceof ApprovalError || err instanceof ProjectError) {
        return res.status(err.status).json({ error: err.code, message: err.message });
      }
      next(err);
    }
  };
}

function withKey(req) {
  return { ...req.body, idempotencyKey: req.get('Idempotency-Key') || req.body?.idempotencyKey || '' };
}

router.get('/hub', permissionGate('finance.hub.view'), handle(async (req, res) => {
  const cards = await getHubCardsForPage('finance.hub', req.session.userId, gateUser);
  res.json({ cards });
}));

router.get('/meta', permissionGate([
  'finance.hub.view',
  'finance.accounts.manage',
  'finance.balances.view',
  'finance.transactions.create',
  'finance.opening.create',
  'finance.refund.create',
  'finance.reversal.create',
  'finance.lock.manage'
], 'any'), handle(async (_req, res) => {
  res.json(await fin.getMeta());
}));

router.get('/summary', permissionGate('finance.balances.view'), handle(async (_req, res) => {
  res.json({ groups: await fin.getSummary() });
}));

router.get('/accounts', permissionGate(['finance.balances.view', 'finance.accounts.manage'], 'any'), handle(async (req, res) => {
  res.json({
    accounts: await fin.listAccounts({
      accountType: req.query.type || null,
      activeOnly: req.query.active === '1'
    })
  });
}));

router.post('/accounts', permissionGate('finance.accounts.manage'), handle(async (req, res) => {
  res.status(201).json({ account: await fin.createAccount(req.session.userId, req.body || {}) });
}));

router.patch('/accounts/:id', permissionGate('finance.accounts.manage'), handle(async (req, res) => {
  res.json({ account: await fin.updateAccount(req.session.userId, req.params.id, req.body || {}) });
}));

router.get('/movements', permissionGate('finance.balances.view'), handle(async (req, res) => {
  res.json(await fin.listMovementPage({ page: req.query.page }));
}));

router.get('/accounts/:id/movements', permissionGate('finance.balances.view'), handle(async (req, res) => {
  res.json(await fin.listMovementPage({ accountId: req.params.id, page: req.query.page }));
}));

router.get('/documents', permissionGate([
  'finance.balances.view',
  'finance.refund.create',
  'finance.reversal.create'
], 'any'), handle(async (req, res) => {
  res.json({
    documents: await fin.listDocuments({
      docType: req.query.type || null,
      accountId: req.query.accountId || null,
      onDate: req.query.date || null
    })
  });
}));

router.get('/documents/:id', permissionGate('finance.balances.view'), handle(async (req, res) => {
  const document = await fin.getDocument(req.params.id);
  if (!document) return res.status(404).json({ error: 'NOT_FOUND' });
  res.json({ document });
}));

router.post('/openings', permissionGate('finance.opening.create'), handle(async (req, res) => {
  res.status(201).json(await fin.postOpening(req.session.userId, withKey(req)));
}));

router.post('/cash-in', permissionGate('finance.transactions.create'), handle(async (req, res) => {
  res.status(201).json(await fin.postCashIn(req.session.userId, withKey(req)));
}));

const collectionGate = permissionGate(['finance.transactions.create', 'projects.payments.manage'], 'all');

router.get('/collection-sources', collectionGate, handle(async (req, res) => {
  res.json(await collections.listCollectionSources({
    customerId: req.query.customerId,
    projectId: req.query.projectId
  }));
}));

router.post('/customer-collections', collectionGate, handle(async (req, res) => {
  res.status(201).json(await fin.postCustomerCollection(req.session.userId, withKey(req)));
}));

router.post('/cash-out', permissionGate('finance.transactions.create'), handle(async (req, res) => {
  res.status(201).json(await fin.postCashOut(req.session.userId, withKey(req)));
}));

router.post('/transfers', permissionGate('finance.transactions.create'), handle(async (req, res) => {
  res.status(201).json(await fin.postTransfer(req.session.userId, withKey(req)));
}));

router.post('/fx-preview', permissionGate('finance.transactions.create'), handle(async (req, res) => {
  res.json({ quote: desk.quoteFxExchange(req.body || {}) });
}));

router.post('/fx-exchanges', permissionGate('finance.transactions.create'), handle(async (req, res) => {
  res.status(201).json(await desk.postFxExchange(req.session.userId, withKey(req)));
}));

router.get('/expense-projects', permissionGate('finance.transactions.create'), handle(async (_req, res) => {
  res.json({ projects: await desk.listExpenseProjects() });
}));

router.get('/expense-catalog', permissionGate('finance.transactions.create'), handle(async (_req, res) => {
  res.json(await desk.listExpenseCatalog());
}));

router.post('/expense-categories', permissionGate('finance.transactions.create'), handle(async (req, res) => {
  res.status(201).json({ category: await desk.createExpenseCategory(req.session.userId, req.body || {}) });
}));

router.post('/daily-expenses', permissionGate('finance.transactions.create'), handle(async (req, res) => {
  res.status(201).json(await desk.postDailyExpense(req.session.userId, withKey(req)));
}));

router.get('/employee-advances', permissionGate('finance.transactions.create'), handle(async (_req, res) => {
  res.json({ advances: await desk.listEmployeeAdvances() });
}));

router.post('/employee-advances', permissionGate('finance.transactions.create'), handle(async (req, res) => {
  res.status(201).json(await desk.postEmployeeAdvance(req.session.userId, withKey(req)));
}));

const dayReportGate = permissionGate([
  'finance.transactions.create',
  'finance.balances.view',
  'finance.day_report.view',
  'finance.day_close.manage'
], 'any');

router.get('/day-report', dayReportGate, handle(async (req, res) => {
  res.json({ report: await desk.getDayReport(req.query.date) });
}));

router.post('/day-close', permissionGate('finance.day_close.manage'), handle(async (req, res) => {
  res.status(201).json(await desk.closeDay(req.session.userId, req.body || {}));
}));

router.post('/card-loads', permissionGate('finance.transactions.create'), handle(async (req, res) => {
  res.status(201).json(await fin.postCardLoad(req.session.userId, withKey(req)));
}));

router.post('/card-spends', permissionGate('finance.transactions.create'), handle(async (req, res) => {
  res.status(201).json(await fin.postCardSpend(req.session.userId, withKey(req)));
}));

router.post('/card-refunds', permissionGate('finance.refund.create'), handle(async (req, res) => {
  res.status(201).json(await fin.postCardRefund(req.session.userId, withKey(req)));
}));

router.post('/reversals', permissionGate('finance.reversal.create'), handle(async (req, res) => {
  res.status(201).json(await fin.postReversal(req.session.userId, withKey(req)));
}));

router.get('/lock', permissionGate([
  'finance.lock.manage',
  'finance.balances.view',
  'finance.transactions.create',
  'finance.opening.create'
], 'any'), handle(async (_req, res) => {
  res.json(await fin.getLock());
}));

router.put('/lock', permissionGate('finance.lock.manage'), handle(async (req, res) => {
  res.json(await fin.setLock(req.session.userId, req.body || {}));
}));

const partyView = ['finance.parties.view', 'finance.parties.manage'];
const billView = ['finance.bills.view', 'finance.bills.manage', 'finance.payables.view'];

router.get('/payables/meta', permissionGate([
  ...partyView, ...billView, 'finance.payments.request', 'finance.payment.approve', 'finance.payments.record'
], 'any'), handle(async (_req, res) => {
  res.json(await payables.payablesMeta());
}));

router.get('/parties', permissionGate(partyView, 'any'), handle(async (req, res) => {
  res.json({
    parties: await payables.listParties({
      activeOnly: req.query.active === '1',
      supplierOnly: req.query.supplier === '1'
    })
  });
}));

router.post('/parties', permissionGate('finance.parties.manage'), handle(async (req, res) => {
  res.status(201).json({ party: await payables.createParty(req.session.userId, req.body || {}) });
}));

router.get('/parties/:id', permissionGate(partyView, 'any'), handle(async (req, res) => {
  const party = await payables.getParty(req.params.id);
  if (!party) return res.status(404).json({ error: 'NOT_FOUND' });
  res.json({ party });
}));

router.patch('/parties/:id', permissionGate('finance.parties.manage'), handle(async (req, res) => {
  res.json({ party: await payables.updateParty(req.session.userId, req.params.id, req.body || {}) });
}));

router.delete('/parties/:id', permissionGate('finance.parties.manage'), handle(async (req, res) => {
  res.json(await payables.deleteParty(req.session.userId, req.params.id));
}));

router.get('/suppliers/unlinked', permissionGate('finance.parties.manage'), handle(async (_req, res) => {
  const rows = await payables.listUnlinkedSuppliers();
  res.json({
    suppliers: rows.map((row) => ({
      id: Number(row.id),
      code: row.supplier_code,
      name: row.supplier_name
    }))
  });
}));

router.post('/party-supplier-links', permissionGate('finance.parties.manage'), handle(async (req, res) => {
  res.status(201).json({ link: await payables.linkSupplier(req.session.userId, req.body || {}) });
}));

router.get('/supplier-bills', permissionGate(billView, 'any'), handle(async (req, res) => {
  res.json({
    bills: await payables.listBills({
      partyId: req.query.partyId || null,
      status: req.query.status || null
    })
  });
}));

router.post('/supplier-bills', permissionGate('finance.bills.manage'), handle(async (req, res) => {
  res.status(201).json({ bill: await payables.createBill(req.session.userId, req.body || {}) });
}));

router.get('/supplier-bills/:id', permissionGate(billView, 'any'), handle(async (req, res) => {
  const bill = await payables.getBill(req.params.id);
  if (!bill) return res.status(404).json({ error: 'NOT_FOUND' });
  res.json({ bill });
}));

router.post('/supplier-bills/:id/post', permissionGate('finance.bills.manage'), handle(async (req, res) => {
  res.json({ bill: await payables.postBill(req.session.userId, req.params.id) });
}));

router.post('/supplier-bills/:id/reverse', permissionGate('finance.bills.manage'), handle(async (req, res) => {
  res.json({ bill: await payables.reverseBill(req.session.userId, req.params.id, req.body || {}) });
}));

router.post('/supplier-bills/matches', permissionGate('finance.bills.match'), handle(async (req, res) => {
  res.status(201).json({ bill: await payables.matchDeliveries(req.session.userId, req.body || {}) });
}));

router.post('/supplier-bills/matches/:id/release', permissionGate('finance.bills.match'), handle(async (req, res) => {
  res.json(await payables.releaseMatch(req.session.userId, req.params.id, req.body || {}));
}));

router.get('/payment-requests', permissionGate([
  'finance.payments.request', 'finance.payment.approve', 'finance.payments.record', 'finance.payables.view'
], 'any'), handle(async (req, res) => {
  res.json({
    requests: await payables.listPaymentRequests({ status: req.query.status || null }),
    queue: await payables.listIncomingPayments()
  });
}));

router.post('/payment-requests', permissionGate('finance.payments.request'), handle(async (req, res) => {
  res.status(201).json({ request: await payables.createPaymentRequest(req.session.userId, req.body || {}) });
}));

router.get('/payment-requests/:id', permissionGate([
  'finance.payments.request', 'finance.payment.approve', 'finance.payments.record', 'finance.payables.view'
], 'any'), handle(async (req, res) => {
  const request = await payables.getPaymentRequest(req.params.id);
  if (!request) return res.status(404).json({ error: 'NOT_FOUND' });
  res.json({ request });
}));

router.patch('/payment-requests/:id', permissionGate('finance.payments.request'), handle(async (req, res) => {
  res.json({ request: await payables.updatePaymentRequest(req.session.userId, req.params.id, req.body || {}) });
}));

router.post('/payment-requests/:id/submit', permissionGate('finance.payments.request'), handle(async (req, res) => {
  res.json({ request: await payables.submitPaymentRequest(req.session.userId, req.params.id) });
}));

router.post('/payment-requests/:id/approve', permissionGate('finance.payment.approve'), handle(async (req, res) => {
  res.json({ request: await payables.approvePaymentRequest(req.session.userId, req.params.id, req.body || {}) });
}));

router.post('/payment-requests/:id/reject', permissionGate('finance.payment.approve'), handle(async (req, res) => {
  res.json({ request: await payables.rejectPaymentRequest(req.session.userId, req.params.id, req.body || {}) });
}));

router.post('/payment-requests/:id/cancel', permissionGate('finance.payments.request'), handle(async (req, res) => {
  res.json({ request: await payables.cancelPaymentRequest(req.session.userId, req.params.id, req.body || {}) });
}));

router.post('/supplier-payments', permissionGate('finance.payments.record'), handle(async (req, res) => {
  res.status(201).json(await payables.recordPayment(req.session.userId, withKey(req)));
}));

router.post('/historical-payment-links', permissionGate('finance.payments.link'), handle(async (req, res) => {
  res.status(201).json(await payables.linkHistorical(req.session.userId, withKey(req)));
}));

router.post('/allocation-corrections', permissionGate('finance.payments.link'), handle(async (req, res) => {
  res.status(201).json(await payables.correctAllocation(req.session.userId, withKey(req)));
}));

router.get('/parties/:id/statement', permissionGate('finance.payables.view'), handle(async (req, res) => {
  res.json({ statement: await payables.statement(req.params.id, req.query.currency) });
}));

router.get('/open-items', permissionGate('finance.payables.view'), handle(async (req, res) => {
  res.json({ items: await payables.openItems(req.query.asOf) });
}));

const receivableView = ['finance.receivables.view', 'projects.payments.view'];

router.get('/customer-receivables/options', permissionGate([
  'finance.receivables.view',
  'finance.receivables.manage',
  'finance.collections.create',
  'finance.collections.link'
], 'any'), handle(async (_req, res) => {
  res.json(await receivables.formOptions());
}));

router.get('/customer-receivables', permissionGate(receivableView, 'any'), handle(async (req, res) => {
  res.json({ receivables: await receivables.listReceivables({ projectId: req.query.projectId, status: req.query.status }) });
}));

router.post('/customer-receivables', permissionGate('finance.receivables.manage'), handle(async (req, res) => {
  res.status(201).json({ receivable: await receivables.createReceivable(req.session.userId, req.body || {}) });
}));

router.post('/customer-receivables/:id/post', permissionGate('finance.receivables.manage'), handle(async (req, res) => {
  res.json({ receivable: await receivables.postReceivable(req.session.userId, req.params.id) });
}));

router.post('/customer-receivables/:id/void', permissionGate('finance.receivables.manage'), handle(async (req, res) => {
  res.json({ receivable: await receivables.voidReceivable(req.session.userId, req.params.id, req.body || {}) });
}));

router.post('/customer-receivables/:id/reverse', permissionGate('finance.receivables.manage'), handle(async (req, res) => {
  res.json({ receivable: await receivables.reverseReceivable(req.session.userId, req.params.id, req.body || {}) });
}));

router.get('/collections', permissionGate(['finance.receivables.view', 'finance.collections.create'], 'any'), handle(async (_req, res) => {
  res.json({ collections: await receivables.listCollections() });
}));

router.post('/collections', permissionGate('finance.collections.create'), handle(async (req, res) => {
  res.status(201).json(await receivables.collect(req.session.userId, withKey(req)));
}));

router.post('/collection-links', permissionGate('finance.collections.link'), handle(async (req, res) => {
  res.status(201).json(await receivables.linkHistorical(req.session.userId, withKey(req)));
}));

router.post('/collection-corrections', permissionGate('finance.collections.correct'), handle(async (req, res) => {
  res.status(201).json(await receivables.correctAllocation(req.session.userId, withKey(req)));
}));

module.exports = router;
