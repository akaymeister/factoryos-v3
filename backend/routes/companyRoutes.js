'use strict';

/**
 * Ortak firma API'si finans modülünün açılmasına bağlı değildir.
 * Seçim yanıtı yalnız temel kimlik alanlarını döner.
 * Bakiye, ekstre ve ödeme geçmişi /api/finance altında kalır.
 *
 * İzin ilişkisi (rol tablosuna otomatik dağıtım yoktur):
 * - companies.view: finance.parties.view ve finance.parties.manage de karşılar.
 * - companies.create / update / roles.manage / match: finance.parties.manage de karşılar.
 * - Yalnız tedarikçi oluşturma: purchasing.orders.process veya module.purchasing de karşılar.
 * - Yalnız müşteri oluşturma: projects.create veya projects.edit de karşılar.
 * - İki rolü birden açmak companies.create, companies.roles.manage veya finance.parties.manage ister.
 */

const express = require('express');
const { requireAuth } = require('../middleware/requireAuth');
const { permissionGate, gateUser } = require('../middleware/permissionGate');
const companies = require('../services/companyService');
const position = require('../services/companyPositionService');
const fin = require('../services/financeService');

const router = express.Router();
router.use(requireAuth);

const VIEW_KEYS = [
  'companies.view',
  'finance.parties.view',
  'finance.parties.manage',
  'purchasing.orders.view',
  'purchasing.orders.process',
  'module.purchasing',
  'projects.view',
  'projects.create',
  'projects.edit'
];
const MATCH_KEYS = ['companies.match', 'finance.parties.manage'];
const UPDATE_KEYS = ['companies.update', 'finance.parties.manage'];
const ROLE_KEYS = ['companies.roles.manage', 'finance.parties.manage'];

function handle(fn) {
  return async (req, res, next) => {
    try {
      await fn(req, res);
    } catch (err) {
      const safe = fin.asSchemaError(err);
      if (safe) return res.status(safe.status).json({ error: safe.code, message: safe.message });
      if (err instanceof fin.FinanceError || err instanceof companies.FinanceError) {
        return res.status(err.status).json({ error: err.code, message: err.message });
      }
      next(err);
    }
  };
}

function createKeys(body) {
  const customer = Boolean(body.isCustomer);
  const supplier = Boolean(body.isSupplier);
  if (customer && supplier) return ['companies.create', 'companies.roles.manage', 'finance.parties.manage'];
  if (supplier) return ['companies.create', 'finance.parties.manage', 'purchasing.orders.process', 'module.purchasing'];
  if (customer) return ['companies.create', 'finance.parties.manage', 'projects.create', 'projects.edit'];
  return ['companies.create', 'finance.parties.manage'];
}

router.get('/', permissionGate(VIEW_KEYS, 'any'), handle(async (req, res) => {
  const list = await companies.listCompanies({
    role: req.query.role,
    active: req.query.active,
    q: req.query.q
  });
  res.json({ companies: list });
}));

router.get('/summaries', permissionGate(VIEW_KEYS, 'any'), handle(async (req, res) => {
  res.json(await position.listSummaries(req.session.userId, req.query.role));
}));

router.get('/countries', permissionGate(VIEW_KEYS, 'any'), handle(async (_req, res) => {
  res.json({ countries: await companies.listCompanyCountries() });
}));

const WORK_WRITE_KEYS = ['companies.create', 'finance.parties.manage', 'purchasing.orders.process', 'module.purchasing'];

router.get('/work-areas', permissionGate(VIEW_KEYS, 'any'), handle(async (_req, res) => {
  res.json({ workAreas: await companies.listWorkAreas() });
}));

router.post('/work-areas', permissionGate(WORK_WRITE_KEYS, 'any'), handle(async (req, res) => {
  res.status(201).json({ workArea: await companies.createWorkArea(req.session.userId, req.body || {}) });
}));

router.get('/match-preview', permissionGate(MATCH_KEYS, 'any'), handle(async (_req, res) => {
  res.json(await companies.previewMatches());
}));

router.get('/:id/position', permissionGate(VIEW_KEYS, 'any'), handle(async (req, res) => {
  const body = await position.companyPosition(req.session.userId, Number(req.params.id), req.query.side);
  if (!body) return res.status(404).json({ error: 'COMPANY_NOT_FOUND', message: 'Firma bulunamadı.' });
  res.json(body);
}));

router.get('/:id', permissionGate(VIEW_KEYS, 'any'), handle(async (req, res) => {
  const company = await companies.getCompany(Number(req.params.id));
  if (!company) return res.status(404).json({ error: 'COMPANY_NOT_FOUND', message: 'Firma bulunamadı.' });
  res.json({ company });
}));

router.post('/', handle(async (req, res) => {
  const body = req.body || {};
  const allowed = await gateUser(req.session.userId, createKeys(body), 'any');
  if (!allowed) {
    return res.status(403).json({
      error: 'COMPANY_FORBIDDEN',
      message: 'Firma oluşturma yetkisi yok. Finans bakiyesini görmek gerekmez. Müşteri, tedarikçi veya ortak firma oluşturma yetkisi gerekir.'
    });
  }
  const company = await companies.createCompany(req.session.userId, body);
  res.status(201).json({ company });
}));

router.patch('/:id', handle(async (req, res) => {
  const body = req.body || {};
  const current = await companies.getCompany(Number(req.params.id));
  if (!current) return res.status(404).json({ error: 'COMPANY_NOT_FOUND', message: 'Firma bulunamadı.' });
  const touchesRole = (body.isCustomer != null && Boolean(body.isCustomer) !== current.isCustomer)
    || (body.isSupplier != null && Boolean(body.isSupplier) !== current.isSupplier);
  const profileKeys = ['name', 'countryCode', 'taxId', 'taxIdType', 'contactName', 'phone', 'email', 'defaultTermDays', 'description', 'isActive', 'workAreaIds'];
  const touchesProfile = profileKeys.some((key) => body[key] != null);
  if (touchesRole) {
    const allowed = await gateUser(req.session.userId, ROLE_KEYS, 'any');
    if (!allowed) {
      return res.status(403).json({
        error: 'ROLE_FORBIDDEN',
        message: 'Firma rolünü değiştirmek için rol yetkisi gerekir. İkinci bir firma açılmadı.'
      });
    }
  }
  if (touchesProfile || !touchesRole) {
    const allowed = await gateUser(req.session.userId, UPDATE_KEYS, 'any');
    if (!allowed) {
      return res.status(403).json({
        error: 'COMPANY_FORBIDDEN',
        message: 'Firma bilgisini güncelleme yetkisi yok.'
      });
    }
  }
  const company = await companies.updateCompany(req.session.userId, Number(req.params.id), body);
  res.json({ company });
}));

router.post('/match/link-supplier', permissionGate(MATCH_KEYS, 'any'), handle(async (req, res) => {
  res.json(await companies.linkLegacySupplier(req.session.userId, req.body || {}));
}));

router.post('/match/create-supplier', permissionGate(MATCH_KEYS, 'any'), handle(async (req, res) => {
  const company = await companies.createFromLegacySupplier(req.session.userId, req.body || {});
  res.status(201).json({ company });
}));

router.post('/match/link-project', permissionGate(MATCH_KEYS, 'any'), handle(async (req, res) => {
  res.json(await companies.linkProjectCustomer(req.session.userId, req.body || {}));
}));

router.post('/match/create-project', permissionGate(MATCH_KEYS, 'any'), handle(async (req, res) => {
  const result = await companies.createFromProject(req.session.userId, req.body || {});
  res.status(201).json(result);
}));

router.post('/match/leave', permissionGate(MATCH_KEYS, 'any'), handle(async (req, res) => {
  res.json(await companies.leaveUnmatched(req.session.userId, req.body || {}));
}));

module.exports = router;
