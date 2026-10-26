'use strict';

process.env.DB_HOST = '127.0.0.1';
process.env.DB_PORT = '3307';
process.env.DB_USER = 'root';
process.env.DB_PASSWORD = '';
process.env.DB_NAME = 'factoryos_v3_test_20261020_smoke';
process.env.PORT = '3017';
process.env.REMOTE_ACCESS_ENABLED = 'false';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const mysql = require('../node_modules/mysql2/promise');

const DB_NAME = process.env.DB_NAME;
const PORT = 3017;
const BASE = `http://127.0.0.1:${PORT}`;
const DAY = '2026-10-20';
const ROOT = path.join(__dirname, '..');
const REPORT_DIR = path.join(ROOT, 'reports', 'smoke-test');
const USER_PASSWORD = 'SmokeOnly_2026!';
const results = [];
const ctx = {};

function record(entry) {
  results.push({ executed: true, priority: 'orta', suggestion: '', file: '', expected: '', actual: '', ...entry });
  console.log(`${entry.status} ${entry.id} ${entry.name}`);
}

function detail(res) {
  if (!res) return '';
  const data = res.data || {};
  return `${res.status} ${data.error || ''} ${data.message || ''}`.trim();
}

class Client {
  constructor() { this.cookie = ''; }
  async call(method, urlPath, body) {
    const res = await fetch(BASE + urlPath, {
      method,
      headers: {
        'content-type': 'application/json',
        cookie: this.cookie
      },
      body: body == null ? undefined : JSON.stringify(body)
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      const part = setCookie.split(';')[0];
      if (part) this.cookie = part;
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text.slice(0, 500) }; }
    return { status: res.status, ok: res.status >= 200 && res.status < 300, data };
  }
  get(urlPath) { return this.call('GET', urlPath); }
  post(urlPath, body) { return this.call('POST', urlPath, body); }
  put(urlPath, body) { return this.call('PUT', urlPath, body); }
  patch(urlPath, body) { return this.call('PATCH', urlPath, body); }
}

async function assertIsolation() {
  const conn = await mysql.createConnection({
    host: '127.0.0.1', port: 3307, user: 'root', password: '', database: DB_NAME
  });
  const [rows] = await conn.query('SELECT DATABASE() AS db, @@port AS port, @@datadir AS datadir');
  await conn.end();
  const row = rows[0];
  const datadir = String(row.datadir || '').replace(/\\/g, '/');
  if (row.db !== DB_NAME || Number(row.port) !== 3307 || !datadir.includes('/.smoke-test/mysql-data/')) {
    throw new Error('ISOLATION_GUARD_FAILED');
  }
  if (row.db === 'factoryos_v3' || Number(row.port) === 3306) throw new Error('LIVE_DATABASE_REFUSED');
  return { database: row.db, port: Number(row.port), datadir };
}

function runNode(script, args = []) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], {
      cwd: ROOT,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    child.stdout.on('data', (buf) => { out += buf.toString(); });
    child.stderr.on('data', (buf) => { out += buf.toString(); });
    child.on('exit', (code) => resolve({ code, out }));
  });
}

function waitForHealth() {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(async () => {
      try {
        const res = await fetch(`${BASE}/api/health`);
        if (res.status === 200) {
          clearInterval(timer);
          resolve(await res.json());
        }
      } catch { /* server still starting */ }
      if (Date.now() - started > 20000) {
        clearInterval(timer);
        reject(new Error('SMOKE_API_HEALTH_TIMEOUT'));
      }
    }, 300);
  });
}

async function login(username, password) {
  const client = new Client();
  const res = await client.post('/api/auth/login', { username, password });
  return { client, res };
}

function keysBy(catalog, predicate) {
  return catalog.filter(predicate);
}

async function grantRole(admin, roleId, permissionKeys) {
  const dry = await admin.post(`/api/admin/roles/${roleId}/permissions/dry-run`, {
    permissionKeys,
    reason: 'Smoke test rol yetkisi',
    confirmText: 'ONAYLIYORUM'
  });
  if (!dry.ok) return dry;
  return admin.put(`/api/admin/roles/${roleId}/permissions`, {
    permissionKeys,
    dryRunResultId: dry.data.dryRunResultId,
    reason: 'Smoke test rol yetkisi',
    confirmText: 'ONAYLIYORUM'
  });
}

function dates() {
  return { documentDate: DAY, occurredOn: DAY, postingDate: DAY };
}

async function purchaseFlow(actor, spec) {
  const created = await actor.post('/api/purchasing/requests', {
    projectId: spec.projectId,
    title: spec.title,
    lines: [{
      projectId: spec.projectId,
      warehouseId: ctx.warehouseId,
      subcategoryId: spec.product.subcategoryId,
      productId: spec.product.id,
      unitCode: spec.product.unitCode,
      requestedQty: spec.qty
    }]
  });
  if (!created.ok) return { step: 'talep', res: created };
  const requestId = created.data.request.id;
  const submitted = await actor.post(`/api/purchasing/requests/${requestId}/submit`, {});
  if (!submitted.ok) return { step: 'gönderim', res: submitted, requestId };
  const approved = await ctx.manager.post(`/api/purchasing/requests/${requestId}/approve`, {});
  if (!approved.ok) return { step: 'onay', res: approved, requestId };
  const order = approved.data.order;
  const line = order.lines[0];
  const priced = await ctx.buyer.patch(`/api/purchasing/orders/${order.id}`, {
    supplierId: spec.supplierId,
    transactionCurrency: 'UZS',
    fxRateToLocal: 12050,
    lines: [{
      id: line.id,
      quantity: spec.qty,
      supplierId: spec.supplierId,
      unitPriceTransaction: spec.unitPrice,
      transactionCurrency: 'UZS',
      fxRateToLocal: 12050
    }]
  });
  if (!priced.ok) return { step: 'fiyat', res: priced, requestId, orderId: order.id };
  const started = await ctx.buyer.post(`/api/purchasing/orders/${order.id}/start-processing`, {});
  if (!started.ok) return { step: 'işleme alma', res: started, requestId, orderId: order.id };
  if (spec.cancel) {
    const cancelled = await ctx.buyer.post(`/api/purchasing/orders/${order.id}/lines/${line.id}/cancel`, {
      reason: 'Smoke test satır iptali'
    });
    return { step: 'iptal', res: cancelled, requestId, orderId: order.id, lineId: line.id };
  }
  const completed = await ctx.buyer.post(`/api/purchasing/orders/${order.id}/complete`, {});
  if (!completed.ok) return { step: 'tamamlama', res: completed, requestId, orderId: order.id };
  const accepted = await ctx.warehouse.post(`/api/stock/receipts/${order.id}/accept`, {
    notes: spec.title,
    lines: [{ lineId: line.id, receivedQty: spec.acceptQty }]
  });
  return { step: 'mal kabul', res: accepted, requestId, orderId: order.id, lineId: line.id };
}

async function main() {
  const isolation = await assertIsolation();
  const registered = await runNode('scripts/modules-register.js');
  if (registered.code !== 0) {
    throw new Error(`MODULE_REGISTER_FAILED ${registered.out.slice(-500)}`);
  }

  const serverLog = fs.createWriteStream(path.join(__dirname, 'api-server.log'));
  const server = spawn(process.execPath, ['backend/server.js'], {
    cwd: ROOT,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  server.stdout.pipe(serverLog);
  server.stderr.pipe(serverLog);
  ctx.server = server;

  const health = await waitForHealth();
  record({
    id: 'ENV-01',
    name: 'İzole API sağlık kontrolü',
    status: 'PASS',
    expected: '3017 üzerinde health ve 3307 smoke veritabanı',
    actual: `health ${JSON.stringify(health)}; db ${isolation.database}; port ${isolation.port}`,
    file: 'backend/server.js'
  });

  const adminLogin = await login('admin', '1234');
  ctx.admin = adminLogin.client;
  record({
    id: 'ENV-02',
    name: 'İzole seed yöneticisi oturumu',
    status: adminLogin.res.ok ? 'PASS' : 'FAIL',
    expected: '200 oturum',
    actual: detail(adminLogin.res),
    file: 'backend/routes/authRoutes.js',
    priority: 'yüksek'
  });
  if (!adminLogin.res.ok) throw new Error('ADMIN_LOGIN_FAILED');

  const fx = await ctx.admin.post('/api/system/fx-topbar', { rate: 12050 });
  record({
    id: 'FIN-FX',
    name: 'Üst bar kuru 1 USD = 12050 UZS',
    status: fx.ok ? 'PASS' : 'FAIL',
    expected: 'Kur kaydı',
    actual: detail(fx) || JSON.stringify(fx.data && fx.data.rate),
    file: 'backend/routes/systemRoutes.js',
    priority: 'yüksek'
  });

  const catalogRes = await ctx.admin.get('/api/admin/permissions');
  const catalogRaw = catalogRes.data?.permissions || catalogRes.data?.items || catalogRes.data || [];
  const catalog = (Array.isArray(catalogRaw) ? catalogRaw : []).map((item) => item.permKey || item.perm_key).filter(Boolean);
  record({
    id: 'ENV-03',
    name: 'Yetki kataloğu',
    status: catalog.length ? 'PASS' : 'FAIL',
    expected: 'Kayıtlı yetki anahtarları',
    actual: `${catalog.length} anahtar`,
    file: 'backend/routes/adminRoutes.js'
  });

  const roleSpecs = [
    ['Yönetici', 'smoke-yonetici', catalog],
    ['Proje müdürü', 'smoke-proje-muduru', keysBy(catalog, (key) => key.startsWith('projects.') || key.startsWith('module.projects') || key.startsWith('purchasing.requests') || key.startsWith('hr.attendance') || key === 'module.hr' || key === 'module.purchasing')],
    ['Satın almacı', 'smoke-satin-almaci', keysBy(catalog, (key) => key.startsWith('purchasing.') || key === 'module.purchasing' || key.startsWith('companies.'))],
    ['Depocu', 'smoke-depocu', keysBy(catalog, (key) => key.startsWith('stock.') || key === 'module.stock')],
    ['Muhasebeci', 'smoke-muhasebeci', keysBy(catalog, (key) => key.startsWith('finance.') || key.startsWith('companies.') || key.startsWith('projects.finance') || key.startsWith('projects.payments') || key.startsWith('projects.contracts') || key.startsWith('projects.expenses') || key === 'system.money.manage' || key === 'module.finance' || key === 'module.projects')],
    ['Üretim', 'smoke-uretim', keysBy(catalog, (key) => key === 'module.hr' || key.startsWith('hr.attendance.view'))],
    ['Güvenlik', 'smoke-guvenlik', keysBy(catalog, (key) => key === 'module.hr' || key.startsWith('hr.attendance.view'))]
  ];
  ctx.roles = {};
  for (const [name, slug, permissionKeys] of roleSpecs) {
    const created = await ctx.admin.post('/api/admin/roles', {
      name, slug, reason: 'Smoke test personel rolu', description: 'İzole smoke test'
    });
    if (!created.ok) {
      record({ id: `ROL-${slug}`, name: `${name} rolü`, status: 'FAIL', expected: '201', actual: detail(created), file: 'backend/routes/adminRoutes.js', priority: 'yüksek' });
      continue;
    }
    const granted = permissionKeys.length
      ? await grantRole(ctx.admin, created.data.role.id, permissionKeys)
      : { ok: true, status: 200, data: {} };
    ctx.roles[slug] = created.data.role.id;
    record({
      id: `ROL-${slug}`,
      name: `${name} rolü ve yetkisi`,
      status: granted.ok ? 'PASS' : 'FAIL',
      expected: `${permissionKeys.length} yetki`,
      actual: granted.ok ? 'yetki yazıldı' : detail(granted),
      file: 'backend/services/permissionCommitService.js',
      priority: 'yüksek'
    });
  }

  const people = [
    ['smoke.yonetici', 'Smoke Yönetici', 'smoke-yonetici'],
    ['smoke.mudur', 'Smoke Proje Müdürü', 'smoke-proje-muduru'],
    ['smoke.satin', 'Smoke Satın Almacı', 'smoke-satin-almaci'],
    ['smoke.depo', 'Smoke Depocu', 'smoke-depocu'],
    ['smoke.muhasebe', 'Smoke Muhasebeci', 'smoke-muhasebeci'],
    ['smoke.uretim1', 'Smoke Üretim Bir', 'smoke-uretim'],
    ['smoke.uretim2', 'Smoke Üretim İki', 'smoke-uretim'],
    ['smoke.guvenlik', 'Smoke Güvenlik', 'smoke-guvenlik']
  ];
  for (const [username, displayName, slug] of people) {
    const roleId = ctx.roles[slug];
    if (!roleId) {
      record({ id: `USR-${username}`, name: displayName, status: 'BLOCKED', expected: 'Kullanıcı', actual: 'Rol oluşmadı', file: 'backend/routes/adminRoutes.js' });
      continue;
    }
    const created = await ctx.admin.post('/api/admin/users', {
      username, displayName, roleId, password: USER_PASSWORD, email: `${username}@smoke.local`
    });
    record({
      id: `USR-${username}`,
      name: `${displayName} kullanıcısı`,
      status: created.ok ? 'PASS' : 'FAIL',
      expected: '201',
      actual: created.ok ? created.data.user.username : detail(created),
      file: 'backend/routes/adminRoutes.js'
    });
  }

  ctx.manager = (await login('smoke.mudur', USER_PASSWORD)).client;
  ctx.buyer = (await login('smoke.satin', USER_PASSWORD)).client;
  ctx.warehouse = (await login('smoke.depo', USER_PASSWORD)).client;
  ctx.accountant = (await login('smoke.muhasebe', USER_PASSWORD)).client;
  const managerMe = await ctx.manager.get('/api/auth/me');
  record({
    id: 'USR-LOGIN',
    name: 'Rol kullanıcı oturumları',
    status: managerMe.ok ? 'PASS' : 'FAIL',
    expected: 'Proje müdürü oturumu',
    actual: detail(managerMe),
    file: 'backend/routes/authRoutes.js'
  });

  const dept = await ctx.admin.post('/api/hr/departments', { name: 'Smoke Üretim' });
  const posProd = dept.ok ? await ctx.admin.post('/api/hr/positions', { departmentId: dept.data.id, name: 'Üretim personeli' }) : null;
  const posGuard = dept.ok ? await ctx.admin.post('/api/hr/positions', { departmentId: dept.data.id, name: 'Güvenlik görevlisi' }) : null;
  record({
    id: 'HR-ORG',
    name: 'Departman ve pozisyon',
    status: dept.ok && posProd?.ok && posGuard?.ok ? 'PASS' : 'FAIL',
    expected: 'Üretim ve güvenlik pozisyonu',
    actual: detail(dept),
    file: 'backend/routes/hrRoutes.js'
  });

  const employees = [
    ['Smoke Üretim Bir', posProd],
    ['Smoke Üretim İki', posProd],
    ['Smoke Güvenlik', posGuard]
  ];
  ctx.employees = {};
  for (const [fullName, pos] of employees) {
    if (!pos?.ok) {
      record({ id: `HR-${fullName}`, name: fullName, status: 'BLOCKED', expected: 'Personel', actual: 'Pozisyon yok', file: 'backend/routes/hrRoutes.js' });
      continue;
    }
    const created = await ctx.admin.post('/api/hr/employees', {
      fullName,
      departmentId: dept.data.id,
      positionId: pos.data.id,
      hireDate: '2026-10-01',
      nationality: 'UZ',
      telegramOn: false,
      wagePlan: 'official-local',
      officialLocal: 5000000
    });
    if (created.ok) ctx.employees[fullName] = created.data.id;
    record({
      id: `HR-${fullName}`,
      name: `${fullName} personel kaydı`,
      status: created.ok ? 'PASS' : 'FAIL',
      expected: 'Aktif personel ve aylık ücret',
      actual: created.ok ? `${created.data.employeeNo || created.data.id}` : detail(created),
      file: 'backend/services/hrEmployeeService.js',
      priority: 'yüksek'
    });
  }

  const customer = await ctx.admin.post('/api/companies', {
    name: 'Smoke Müşteri A.Ş.', isCustomer: true, countryCode: 'UZ'
  });
  ctx.customerId = customer.data?.company?.id;
  record({
    id: 'PRJ-CUS',
    name: 'Müşteri kaydı',
    status: customer.ok ? 'PASS' : 'FAIL',
    expected: 'Müşteri firması',
    actual: customer.ok ? customer.data.company.name : detail(customer),
    file: 'backend/routes/companyRoutes.js',
    priority: 'yüksek'
  });

  ctx.projects = {};
  for (const [shortCode, projectName] of [['TSTA', 'TEST PROJE A'], ['TSTB', 'TEST PROJE B'], ['TSTC', 'TEST PROJE C']]) {
    const created = await ctx.manager.post('/api/projects', {
      projectShortCode: shortCode,
      projectName,
      customerPartyId: ctx.customerId,
      status: 'active'
    });
    if (created.ok) ctx.projects[shortCode] = created.data.project;
    record({
      id: `PRJ-${shortCode}`,
      name: projectName,
      status: created.ok ? 'PASS' : 'BLOCKED',
      expected: 'Aktif proje',
      actual: created.ok ? created.data.project.projectCode : detail(created),
      file: 'backend/routes/projectsRoutes.js',
      priority: 'yüksek',
      suggestion: created.ok ? '' : 'Proje müdürü yetkisi projects.create içermiyorsa yönetici oturumuyla tekrar denenmeli'
    });
  }
  if (!ctx.projects.TSTA) {
    for (const [shortCode, projectName] of [['TSTA', 'TEST PROJE A'], ['TSTB', 'TEST PROJE B'], ['TSTC', 'TEST PROJE C']]) {
      if (ctx.projects[shortCode]) continue;
      const created = await ctx.admin.post('/api/projects', {
        projectShortCode: shortCode, projectName, customerPartyId: ctx.customerId, status: 'active'
      });
      if (created.ok) ctx.projects[shortCode] = created.data.project;
      record({
        id: `PRJ-${shortCode}-ADMIN`,
        name: `${projectName} yönetici yedeği`,
        status: created.ok ? 'PASS' : 'FAIL',
        expected: 'Aktif proje',
        actual: created.ok ? created.data.project.projectCode : detail(created),
        file: 'backend/services/projectService.js'
      });
    }
  }

  ctx.contracts = {};
  for (const shortCode of ['TSTA', 'TSTB', 'TSTC']) {
    const project = ctx.projects[shortCode];
    if (!project) {
      record({ id: `SOZ-${shortCode}`, name: `${shortCode} sözleşme`, status: 'BLOCKED', expected: 'Sözleşme', actual: 'Proje yok', file: 'backend/services/projectContractService.js' });
      continue;
    }
    const created = await ctx.admin.post(`/api/projects/${project.id}/contracts`, {
      contractNo: `SMK-${shortCode}`,
      signedOn: DAY,
      description: 'Smoke test sözleşmesi',
      lines: [{
        name: 'Ana bedel',
        amount: '100000000',
        currency: 'UZS',
        documentationStatus: 'undocumented',
        fxLocalPerReporting: 12050
      }]
    });
    if (created.ok) ctx.contracts[shortCode] = created.data.contract;
    record({
      id: `SOZ-${shortCode}`,
      name: `${project.projectName} sözleşmesi`,
      status: created.ok ? 'PASS' : 'FAIL',
      expected: '100000000 UZS sözleşme',
      actual: created.ok ? created.data.contract.contractNo : detail(created),
      file: 'backend/services/projectContractService.js',
      priority: 'yüksek'
    });
  }

  const unitPlk = await ctx.admin.post('/api/stock/units', { unitCode: 'PLK', unitName: 'Plaka' });
  const unitAdet = await ctx.admin.post('/api/stock/units', { unitCode: 'ADET', unitName: 'Adet' });
  const warehouse = await ctx.admin.post('/api/stock/warehouses', { name: 'Smoke Ana Depo', location: 'Test' });
  ctx.warehouseId = warehouse.data?.warehouse?.id;
  const subBoard = ctx.warehouseId ? await ctx.admin.post(`/api/stock/warehouses/${ctx.warehouseId}/subcategories`, { categoryName: 'Levha' }) : null;
  const subHw = ctx.warehouseId ? await ctx.admin.post(`/api/stock/warehouses/${ctx.warehouseId}/subcategories`, { categoryName: 'Hırdavat' }) : null;
  record({
    id: 'STK-WH',
    name: 'Depo, birim ve alt kategori',
    status: unitPlk.ok && unitAdet.ok && warehouse.ok && subBoard?.ok && subHw?.ok ? 'PASS' : 'FAIL',
    expected: 'PLK, ADET, depo ve iki alt kategori',
    actual: warehouse.ok ? warehouse.data.warehouse.warehouseCode : detail(warehouse),
    file: 'backend/routes/stockRoutes.js',
    priority: 'yüksek'
  });

  const productSpecs = [
    ['18 mm MDF', 'PLK', 18, subBoard],
    ['8 mm MDF', 'PLK', 8, subBoard],
    ['Kaplama', 'PLK', 1, subBoard],
    ['Kereste', 'ADET', null, subHw],
    ['Menteşe', 'ADET', null, subHw],
    ['Tutkal', 'ADET', null, subHw]
  ];
  ctx.products = {};
  for (const [materialName, unitCode, thicknessMm, sub] of productSpecs) {
    if (!sub?.ok) {
      record({ id: `URN-${materialName}`, name: materialName, status: 'BLOCKED', expected: 'Ürün', actual: 'Alt kategori yok', file: 'backend/services/stockProductService.js' });
      continue;
    }
    const body = {
      warehouseId: ctx.warehouseId,
      subcategoryId: sub.data.subcategory.id,
      materialName,
      unitCode
    };
    if (thicknessMm) body.thicknessMm = thicknessMm;
    const created = await ctx.admin.post('/api/stock/products', body);
    if (created.ok) {
      ctx.products[materialName] = {
        ...created.data.product,
        subcategoryId: sub.data.subcategory.id,
        unitCode
      };
    }
    record({
      id: `URN-${materialName}`,
      name: materialName,
      status: created.ok ? 'PASS' : 'FAIL',
      expected: 'Ürün kartı',
      actual: created.ok ? created.data.product.productCode : detail(created),
      file: 'backend/services/stockProductService.js'
    });
  }

  const supplierA = await ctx.buyer.post('/api/purchasing/suppliers', { supplierName: 'Smoke Tedarikçi Bir', countryCode: 'UZ' });
  const supplierB = await ctx.buyer.post('/api/purchasing/suppliers', { supplierName: 'Smoke Tedarikçi İki', countryCode: 'UZ' });
  ctx.supplierA = supplierA.data?.supplier;
  ctx.supplierB = supplierB.data?.supplier;
  record({
    id: 'TED-01',
    name: 'İki test tedarikçisi',
    status: supplierA.ok && supplierB.ok ? 'PASS' : 'FAIL',
    expected: 'İki satın alma tedarikçisi',
    actual: `${detail(supplierA)} | ${detail(supplierB)}`,
    file: 'backend/services/purchasingSupplierService.js',
    priority: 'yüksek'
  });

  const factoryTry = await ctx.buyer.post('/api/purchasing/requests', {
    title: 'Fabrika stok denemesi',
    lines: [{
      warehouseId: ctx.warehouseId,
      subcategoryId: ctx.products['18 mm MDF']?.subcategoryId,
      productId: ctx.products['18 mm MDF']?.id,
      unitCode: 'PLK',
      requestedQty: 30
    }]
  });
  const factoryMissing = factoryTry.status === 400 && /proje/i.test(String(factoryTry.data?.message || ''));
  record({
    id: 'SAT-FAB',
    name: 'Fabrika stok hedefi',
    status: factoryMissing ? 'NOT IMPLEMENTED' : (factoryTry.ok ? 'FAIL' : 'FAIL'),
    expected: 'Talebin proje olmadan fabrika stokuna bağlanması',
    actual: factoryMissing ? 'Proje zorunlu. Fabrika hedefi yok.' : detail(factoryTry),
    file: 'backend/services/purchasingRequestService.js',
    priority: 'yüksek',
    suggestion: 'Ayrı uygulama onayındaki fabrika hedefi paketi. Bu testte kod yazılmadı.'
  });

  const flows = [
    { id: 'SAT-TAM', title: 'Menteşe tam teslim', product: 'Menteşe', qty: 10, acceptQty: 10, supplier: 'A', project: 'TSTC', unitPrice: 12050 },
    { id: 'SAT-KISMI', title: 'Tutkal kısmi teslim', product: 'Tutkal', qty: 10, acceptQty: 4, supplier: 'A', project: 'TSTC', unitPrice: 12050 },
    { id: 'SAT-IPTAL', title: 'Kereste iptal', product: 'Kereste', qty: 5, supplier: 'B', project: 'TSTC', cancel: true, unitPrice: 120500 },
    { id: 'SAT-MDF-B', title: 'MDF proje B', product: '18 mm MDF', qty: 30, acceptQty: 30, supplier: 'A', project: 'TSTB', unitPrice: 120500 },
    { id: 'SAT-MDF-A', title: 'MDF proje A', product: '18 mm MDF', qty: 30, acceptQty: 30, supplier: 'A', project: 'TSTA', unitPrice: 120500 }
  ];
  for (const flow of flows) {
    const product = ctx.products[flow.product];
    const project = ctx.projects[flow.project];
    const supplier = flow.supplier === 'A' ? ctx.supplierA : ctx.supplierB;
    if (!product || !project || !supplier) {
      record({ id: flow.id, name: flow.title, status: 'BLOCKED', expected: 'Satın alma döngüsü', actual: 'Ürün, proje veya tedarikçi yok', file: 'backend/routes/purchasingRoutes.js', priority: 'yüksek' });
      continue;
    }
    const outcome = await purchaseFlow(ctx.buyer, {
      ...flow,
      projectId: project.id,
      product,
      supplierId: supplier.id
    });
    const ok = outcome.res?.ok;
    if (flow.id === 'SAT-MDF-A') ctx.orderA = outcome.orderId;
    if (flow.id === 'SAT-MDF-B') ctx.orderB = outcome.orderId;
    record({
      id: flow.id,
      name: flow.title,
      status: ok ? 'PASS' : 'FAIL',
      expected: flow.cancel ? 'Satır iptal' : `${flow.acceptQty} kabul`,
      actual: ok ? `${outcome.step} tamam` : `${outcome.step}: ${detail(outcome.res)}`,
      file: flow.cancel ? 'backend/services/purchasingOrderService.js' : 'backend/services/stockReceiptAcceptService.js',
      priority: 'yüksek'
    });
  }

  const mdf = ctx.products['18 mm MDF'];
  const projectA = ctx.projects.TSTA;
  const projectB = ctx.projects.TSTB;
  if (!mdf || !projectA || !projectB) {
    record({ id: 'STK-CIKIS', name: '50 plaka çıkış', status: 'BLOCKED', expected: 'Çok kaynaklı çıkış', actual: 'MDF veya proje yok', file: 'backend/services/stockOutService.js', priority: 'yüksek' });
  } else {
    const issued = await ctx.warehouse.post('/api/stock/out', {
      productId: mdf.id,
      warehouseId: ctx.warehouseId,
      projectId: projectA.id,
      quantity: 50,
      notes: 'Smoke 50 plaka',
      allocations: [{ projectId: projectB.id, quantity: 20 }]
    });
    ctx.issue = issued;
    record({
      id: 'STK-CIKIS',
      name: 'Proje A için 50 plaka, 20 plaka Proje B kaynağından',
      status: issued.ok ? 'PASS' : 'FAIL',
      expected: 'Kendi 30 ve B kaynağından 20 çıkış',
      actual: issued.ok ? 'çıkış kaydı oluştu' : detail(issued),
      file: 'backend/services/stockOutService.js',
      priority: 'yüksek'
    });

    const negative = await ctx.warehouse.post('/api/stock/out', {
      productId: mdf.id, warehouseId: ctx.warehouseId, projectId: projectA.id, quantity: 99999, allocations: []
    });
    record({
      id: 'STK-NEG',
      name: 'Negatif stok engeli',
      status: negative.status === 409 || negative.status === 400 ? 'PASS' : 'FAIL',
      expected: 'Yetersiz stok reddi',
      actual: detail(negative),
      file: 'backend/services/stockOutService.js',
      priority: 'yüksek'
    });

    const dupA = ctx.warehouse.post('/api/stock/out', {
      productId: mdf.id, warehouseId: ctx.warehouseId, projectId: projectA.id, quantity: 1,
      allocations: [{ projectId: projectB.id, quantity: 1 }]
    });
    const dupB = ctx.warehouse.post('/api/stock/out', {
      productId: mdf.id, warehouseId: ctx.warehouseId, projectId: projectA.id, quantity: 1,
      allocations: [{ projectId: projectB.id, quantity: 1 }]
    });
    const [firstDup, secondDup] = await Promise.all([dupA, dupB]);
    const dupStatuses = [firstDup.status, secondDup.status].sort((a, b) => a - b);
    record({
      id: 'STK-MUKERRER',
      name: 'Aynı çıkışın eşzamanlı iki isteği',
      status: dupStatuses[0] === 201 && dupStatuses[1] === 201 ? 'FAIL' : 'PASS',
      expected: 'İkinci aynı istek yeni çıkış yaratmamalı veya kilit ikinciyi reddetmeli',
      actual: `${firstDup.status} ve ${secondDup.status}`,
      file: 'backend/routes/stockRoutes.js',
      priority: 'yüksek',
      suggestion: 'Çıkışta idempotency anahtarı yok. Minimum ek, aynı işlemde tek kullanımlık istek anahtarıdır. Bu testte kod değiştirilmedi.'
    });

    const conn = await mysql.createConnection({
      host: '127.0.0.1', port: 3307, user: 'root', password: '', database: DB_NAME
    });
    const [left] = await conn.query(
      'SELECT quantity FROM product_stock_balances WHERE product_id = ? AND warehouse_id = ?',
      [mdf.id, ctx.warehouseId]
    );
    await conn.end();
    const remaining = Number(left[0]?.quantity || 0);
    const concA = ctx.warehouse.post('/api/stock/out', {
      productId: mdf.id, warehouseId: ctx.warehouseId, projectId: projectA.id, quantity: remaining,
      allocations: remaining ? [{ projectId: projectB.id, quantity: remaining }] : []
    });
    const concB = ctx.warehouse.post('/api/stock/out', {
      productId: mdf.id, warehouseId: ctx.warehouseId, projectId: projectA.id, quantity: remaining,
      allocations: remaining ? [{ projectId: projectB.id, quantity: remaining }] : []
    });
    const [c1, c2] = await Promise.all([concA, concB]);
    const successCount = [c1.status, c2.status].filter((status) => status === 201).length;
    record({
      id: 'STK-ESZAMANLI',
      name: 'Kalan stoğu aşan iki eşzamanlı çıkış',
      status: remaining <= 0 ? 'BLOCKED' : (successCount === 1 ? 'PASS' : 'FAIL'),
      expected: 'Tam olarak bir istek başarılsın',
      actual: `kalan ${remaining}; ${c1.status} ${c1.data?.error || ''} / ${c2.status} ${c2.data?.error || ''}`,
      file: 'backend/services/stockBalanceService.js',
      priority: 'yüksek'
    });
  }

  const rules = await ctx.admin.post('/api/hr/rules/periods', {
    name: 'Smoke mesai',
    standardStart: '08:00',
    standardEnd: '17:00',
    timeDeductionMinutes: 60,
    workingDays: ['mon', 'tue', 'wed', 'thu', 'fri'],
    monthlyWorkDays: 26,
    dayCompletionDiff: 0,
    breaks: [{ name: 'Öğle', start: '12:00', end: '13:00', kind: 'unpaid' }]
  });
  record({
    id: 'HR-KURAL',
    name: 'Çalışma kuralı',
    status: rules.ok ? 'PASS' : 'FAIL',
    expected: 'Hafta içi 08:00-17:00',
    actual: rules.ok ? 'dönem oluştu' : detail(rules),
    file: 'backend/services/hrRuleService.js'
  });

  if (ctx.employees['Smoke Üretim Bir'] && projectA) {
    const punch = await ctx.admin.post('/api/hr/attendance', {
      employeeId: ctx.employees['Smoke Üretim Bir'],
      workDate: DAY,
      projectId: projectA.id,
      workStatus: 'worked',
      checkIn: '08:00',
      checkOut: '17:00'
    });
    record({
      id: 'HR-PUAN-A',
      name: 'Üretim personeli Proje A puantajı',
      status: punch.ok ? 'PASS' : 'FAIL',
      expected: 'Çalışıldı kaydı',
      actual: punch.ok ? 'kaydedildi' : detail(punch),
      file: 'backend/services/hrAttendanceService.js',
      priority: 'yüksek'
    });
  }
  if (ctx.employees['Smoke Üretim İki'] && projectB) {
    const punch = await ctx.admin.post('/api/hr/attendance', {
      employeeId: ctx.employees['Smoke Üretim İki'],
      workDate: DAY,
      projectId: projectB.id,
      workStatus: 'worked',
      checkIn: '08:00',
      checkOut: '17:00'
    });
    record({
      id: 'HR-PUAN-B',
      name: 'Üretim personeli Proje B puantajı',
      status: punch.ok ? 'PASS' : 'FAIL',
      expected: 'Çalışıldı kaydı',
      actual: punch.ok ? 'kaydedildi' : detail(punch),
      file: 'backend/services/hrAttendanceService.js'
    });
  }
  if (ctx.employees['Smoke Güvenlik']) {
    const guard = await ctx.admin.post('/api/hr/attendance', {
      employeeId: ctx.employees['Smoke Güvenlik'],
      workDate: DAY,
      workStatus: 'worked',
      checkIn: '08:00',
      checkOut: '17:00'
    });
    const blocked = guard.status === 400;
    record({
      id: 'HR-GUVENLIK',
      name: 'Güvenlik puantajının fabrika genel giderine bağlanması',
      status: blocked ? 'NOT IMPLEMENTED' : (guard.ok ? 'FAIL' : 'FAIL'),
      expected: 'Projesiz puantaj fabrika genel gideri olarak bağlansın',
      actual: blocked ? 'Proje zorunlu. Fabrika işçilik sınıfı yok.' : detail(guard),
      file: 'backend/services/hrAttendanceService.js',
      priority: 'orta',
      suggestion: 'Ayrı işçilik fazı. Bu testte kod yazılmadı.'
    });
  }

  const payroll = await ctx.admin.get('/api/hr/payroll/2026-10');
  record({
    id: 'HR-BORDRO',
    name: 'Ekim 2026 bordro hesabı',
    status: payroll.ok ? 'PASS' : 'FAIL',
    expected: 'Puantajlı personelin bordrosu',
    actual: payroll.ok ? 'bordro döndü' : detail(payroll),
    file: 'backend/services/hrPayrollService.js',
    priority: 'yüksek'
  });
  const confirmPaid = await ctx.admin.post('/api/hr/payroll/2026-10/confirm-paid', {});
  record({
    id: 'HR-ODEME',
    name: 'Bordro ödeme onayı',
    status: confirmPaid.status === 409 && confirmPaid.data?.error === 'FINANCE_MODULE_MISSING' ? 'NOT IMPLEMENTED' : (confirmPaid.ok ? 'FAIL' : 'FAIL'),
    expected: 'Bordro onayının kasa hareketine bağlanması',
    actual: detail(confirmPaid),
    file: 'backend/services/hrPayrollService.js',
    priority: 'yüksek',
    suggestion: 'Finans modülü duruyor. Ödeme onayı bilinçli olarak kasa hareketi yazmıyor.'
  });
  const advance = await ctx.admin.post('/api/hr/payroll/advances/apply', {});
  record({
    id: 'HR-AVANS-MAHSUP',
    name: 'Bordro avans mahsubu',
    status: advance.status === 409 && advance.data?.error === 'FINANCE_ADVANCE_SOURCE_MISSING' ? 'NOT IMPLEMENTED' : (advance.ok ? 'FAIL' : 'FAIL'),
    expected: 'Avansın bordroya mahsubu',
    actual: detail(advance),
    file: 'backend/services/hrPayrollService.js',
    priority: 'yüksek',
    suggestion: 'Mahsup finans kaynağına bağlanmadan yazılmıyor.'
  });

  const cash = await ctx.accountant.post('/api/finance/accounts', { name: 'Smoke Kasa', accountType: 'cash', currencyCode: 'UZS' });
  const bank = await ctx.accountant.post('/api/finance/accounts', { name: 'Smoke Banka', accountType: 'bank', currencyCode: 'UZS' });
  ctx.cashId = cash.data?.account?.id;
  ctx.bankId = bank.data?.account?.id;
  const card = ctx.bankId ? await ctx.accountant.post('/api/finance/accounts', {
    name: 'Smoke Kart', accountType: 'prepaid_card', currencyCode: 'UZS', cardLastFour: '4242', fundingBankAccountId: ctx.bankId
  }) : null;
  ctx.cardId = card?.data?.account?.id;
  record({
    id: 'FIN-HESAP',
    name: 'Kasa, banka ve kart hesabı',
    status: cash.ok && bank.ok && card?.ok ? 'PASS' : 'FAIL',
    expected: 'Üç hesap',
    actual: `${detail(cash)} | ${detail(bank)} | ${detail(card)}`,
    file: 'backend/services/financeService.js',
    priority: 'yüksek'
  });

  if (ctx.cashId) {
    const opening = await ctx.accountant.post('/api/finance/openings', {
      accountId: ctx.cashId,
      amount: '50000000',
      reconciliationNote: 'Smoke kasa açılış mutabakatı',
      idempotencyKey: crypto.randomUUID(),
      ...dates()
    });
    record({
      id: 'FIN-ACILIS',
      name: 'Kasa açılışı',
      status: opening.ok ? 'PASS' : 'FAIL',
      expected: '50000000 UZS açılış',
      actual: opening.ok ? 'açılış yazıldı' : detail(opening),
      file: 'backend/services/financeService.js',
      priority: 'yüksek'
    });
  }
  if (ctx.bankId) {
    const bankOpen = await ctx.accountant.post('/api/finance/openings', {
      accountId: ctx.bankId,
      amount: '20000000',
      reconciliationNote: 'Smoke banka açılış mutabakatı',
      idempotencyKey: crypto.randomUUID(),
      ...dates()
    });
    record({
      id: 'FIN-BANKA-ACILIS',
      name: 'Banka açılışı',
      status: bankOpen.ok ? 'PASS' : 'FAIL',
      expected: '20000000 UZS',
      actual: bankOpen.ok ? 'açılış yazıldı' : detail(bankOpen),
      file: 'backend/services/financeService.js'
    });
  }
  if (ctx.cashId && ctx.bankId) {
    const transfer = await ctx.accountant.post('/api/finance/transfers', {
      fromAccountId: ctx.cashId,
      toAccountId: ctx.bankId,
      amount: '1000000',
      reason: 'Smoke kasadan bankaya',
      idempotencyKey: crypto.randomUUID(),
      ...dates()
    });
    record({
      id: 'FIN-TRANSFER',
      name: 'Kasadan bankaya transfer',
      status: transfer.ok ? 'PASS' : 'FAIL',
      expected: '1000000 UZS transfer',
      actual: transfer.ok ? 'transfer yazıldı' : detail(transfer),
      file: 'backend/services/financeService.js'
    });
  }
  if (ctx.bankId && ctx.cardId) {
    const load = await ctx.accountant.post('/api/finance/card-loads', {
      bankAccountId: ctx.bankId,
      cardAccountId: ctx.cardId,
      amount: '500000',
      reason: 'Smoke kart yükleme',
      idempotencyKey: crypto.randomUUID(),
      ...dates()
    });
    const spend = load.ok ? await ctx.accountant.post('/api/finance/card-spends', {
      cardAccountId: ctx.cardId,
      amount: '125000',
      reason: 'Smoke kart harcama',
      idempotencyKey: crypto.randomUUID(),
      ...dates()
    }) : null;
    record({
      id: 'FIN-KART',
      name: 'Kart yükleme ve harcama',
      status: load.ok && spend?.ok ? 'PASS' : 'FAIL',
      expected: 'Yükleme 500000, harcama 125000',
      actual: `${detail(load)} | ${detail(spend)}`,
      file: 'backend/services/financeService.js'
    });
  }

  if (ctx.cashId && ctx.employees['Smoke Güvenlik']) {
    const factoryExpense = await ctx.accountant.post('/api/finance/daily-expenses', {
      idempotencyKey: crypto.randomUUID(),
      ...dates(),
      lines: [{
        accountId: ctx.cashId,
        amount: '241000',
        categoryName: 'Güvenlik',
        expenseName: 'Güvenlik hizmeti',
        payeeName: 'Smoke Güvenlik',
        employeeId: ctx.employees['Smoke Güvenlik']
      }]
    });
    record({
      id: 'FIN-FABRIKA-GIDER',
      name: 'Projesiz güvenlik harcaması',
      status: factoryExpense.ok ? 'PASS' : 'FAIL',
      expected: 'Fabrika kapsamlı günlük harcama',
      actual: factoryExpense.ok ? 'harcama yazıldı' : detail(factoryExpense),
      file: 'backend/services/financeCashDeskService.js',
      priority: 'yüksek'
    });
  }

  const contractA = ctx.contracts.TSTA;
  if (ctx.cashId && ctx.customerId && projectA && contractA?.lines?.[0]) {
    const collection = await ctx.accountant.post('/api/finance/customer-collections', {
      accountId: ctx.cashId,
      customerId: ctx.customerId,
      projectId: projectA.id,
      contractId: contractA.id,
      lineId: contractA.lines[0].id,
      amount: '1205000',
      reason: 'Smoke kısmi tahsilat',
      idempotencyKey: crypto.randomUUID(),
      fxLocalPerReporting: 12050,
      ...dates()
    });
    record({
      id: 'FIN-TAHSILAT',
      name: 'Sözleşme tahsilatı',
      status: collection.ok ? 'PASS' : 'FAIL',
      expected: '1205000 UZS tahsilat',
      actual: collection.ok ? 'tahsilat yazıldı' : detail(collection),
      file: 'backend/services/financeService.js',
      priority: 'yüksek'
    });
  } else {
    record({ id: 'FIN-TAHSILAT', name: 'Sözleşme tahsilatı', status: 'BLOCKED', expected: 'Tahsilat', actual: 'Kasa, müşteri veya sözleşme yok', file: 'backend/services/financeService.js' });
  }

  if (ctx.supplierA?.companyId && ctx.bankId) {
    const bill = await ctx.accountant.post('/api/finance/supplier-bills', {
      partyId: ctx.supplierA.companyId,
      currencyCode: 'UZS',
      externalDocType: 'invoice',
      externalDocNo: 'SMK-FAT-1',
      documentDate: DAY,
      postingDate: DAY,
      dueDate: '2026-11-20',
      lines: [{ description: 'Smoke MDF', amount: '3615000', quantity: '30' }]
    });
    const billId = bill.data?.bill?.id;
    const posted = bill.ok ? await ctx.accountant.post(`/api/finance/supplier-bills/${billId}/post`, {}) : null;
    record({
      id: 'FIN-BORC',
      name: 'Tedarikçi faturası ve borç',
      status: posted?.ok ? 'PASS' : 'FAIL',
      expected: '3615000 UZS borç',
      actual: posted?.ok ? 'borç işlendi' : `${detail(bill)} | ${detail(posted)}`,
      file: 'backend/routes/financeRoutes.js',
      priority: 'yüksek',
      suggestion: 'Mal kabul otomatik borç açmıyorsa fatura elle bağlanır. Mutabakat bölümünde sipariş-borç farkı yazılır.'
    });
    if (posted?.ok) {
      const request = await ctx.accountant.post('/api/finance/payment-requests', {
        partyId: ctx.supplierA.companyId,
        currencyCode: 'UZS',
        plannedDate: DAY,
        reason: 'Smoke kısmi ödeme talebi',
        lines: [{ billId, amount: '1205000' }]
      });
      const requestId = request.data?.request?.id;
      const submitted = request.ok ? await ctx.accountant.post(`/api/finance/payment-requests/${requestId}/submit`, {}) : null;
      const pending = submitted?.data?.request;
      const approved = pending ? await ctx.admin.post(`/api/finance/payment-requests/${requestId}/approve`, {
        approvalRequestId: pending.approvalRequestId,
        step: pending.approvalStep,
        contentHash: pending.contentHash
      }) : null;
      const paid = approved?.ok ? await ctx.accountant.post('/api/finance/supplier-payments', {
        requestId,
        accountId: ctx.bankId,
        amount: '1205000',
        allocations: [{ billId, amount: '1205000' }],
        reason: 'Smoke kısmi tedarikçi ödemesi',
        idempotencyKey: crypto.randomUUID(),
        ...dates()
      }) : null;
      record({
        id: 'FIN-ODEME',
        name: 'Ödeme talebi, onay ve kısmi ödeme',
        status: paid?.ok ? 'PASS' : 'FAIL',
        expected: '1205000 UZS kısmi ödeme',
        actual: paid?.ok ? 'ödendi' : `${detail(request)} | ${detail(submitted)} | ${detail(approved)} | ${detail(paid)}`,
        file: 'backend/routes/financeRoutes.js',
        priority: 'yüksek'
      });
    }
  }

  const employeeAdvance = ctx.cashId && ctx.employees['Smoke Üretim Bir']
    ? await ctx.accountant.post('/api/finance/employee-advances', {
      accountId: ctx.cashId,
      employeeId: ctx.employees['Smoke Üretim Bir'],
      amount: '500000',
      reason: 'Smoke personel avansı',
      idempotencyKey: crypto.randomUUID(),
      ...dates()
    })
    : null;
  record({
    id: 'FIN-AVANS',
    name: 'Personel avans çıkışı',
    status: employeeAdvance?.ok ? 'PASS' : (employeeAdvance ? 'FAIL' : 'BLOCKED'),
    expected: 'Kasadan avans',
    actual: employeeAdvance ? (employeeAdvance.ok ? 'avans yazıldı' : detail(employeeAdvance)) : 'Ön koşul yok',
    file: 'backend/services/financeCashDeskService.js'
  });

  const summary = await ctx.admin.get('/api/projects/finance/summary?status=active');
  const itemA = (summary.data?.projects || summary.data?.items || []).find((item) => item.projectName === 'TEST PROJE A' || item.id === projectA?.id);
  record({
    id: 'FIN-KAR',
    name: 'Proje kârlılık özeti',
    status: summary.ok && itemA ? 'PASS' : (summary.ok ? 'FAIL' : 'FAIL'),
    expected: 'TEST PROJE A özeti',
    actual: itemA
      ? `sözleşme ${itemA.contractReporting} tüketim ${itemA.consumptionReporting ?? itemA.consumption} kâr ${itemA.profit}`
      : detail(summary),
    file: 'backend/services/projectFinanceService.js',
    priority: 'yüksek'
  });
  ctx.profitA = itemA || null;

  if (projectA) {
    const expenses = await ctx.admin.get(`/api/projects/${projectA.id}/expenses`);
    record({
      id: 'FIN-DAGITIM',
      name: 'Proje A genel gider dağıtımı',
      status: expenses.ok ? 'PASS' : 'FAIL',
      expected: 'Dağıtım okuması',
      actual: expenses.ok ? 'gider görünümü döndü' : detail(expenses),
      file: 'backend/services/projectExpenseService.js'
    });
    ctx.expensesA = expenses.data;
  }

  await reconcile();
  await writeReport(isolation);
}

async function reconcile() {
  const conn = await mysql.createConnection({
    host: '127.0.0.1', port: 3307, user: 'root', password: '', database: DB_NAME
  });
  const [guard] = await conn.query('SELECT DATABASE() AS db, @@port AS port, @@datadir AS datadir');
  const datadir = String(guard[0].datadir || '').replace(/\\/g, '/');
  if (guard[0].db !== DB_NAME || Number(guard[0].port) !== 3307 || !datadir.includes('/.smoke-test/mysql-data/')) {
    throw new Error('RECONCILE_ISOLATION_FAILED');
  }
  const mdfId = ctx.products['18 mm MDF']?.id || 0;
  const [balances] = await conn.query(
    `SELECT b.quantity AS on_hand, COALESCE(SUM(l.quantity_remaining),0) AS layer_qty
     FROM product_stock_balances b
     LEFT JOIN stock_cost_layers l ON l.product_id = b.product_id AND l.warehouse_id = b.warehouse_id AND l.unit_code = b.unit_code
     WHERE b.product_id = ? GROUP BY b.quantity`,
    [mdfId]
  );
  const [owners] = await conn.query(
    `SELECT src.project_id AS owner_project_id, SUM(l.quantity_remaining) AS layer_qty
     FROM stock_cost_layers l
     INNER JOIN stock_movements src ON src.id = l.source_movement_id
     WHERE l.product_id = ?
     GROUP BY src.project_id`,
    [mdfId]
  );
  const [consumed] = await conn.query(
    `SELECT outm.project_id AS issue_source, src.project_id AS layer_owner, SUM(c.quantity) AS qty
     FROM stock_cost_consumptions c
     INNER JOIN stock_movements outm ON outm.id = c.movement_id
     INNER JOIN stock_cost_layers l ON l.id = c.layer_id
     INNER JOIN stock_movements src ON src.id = l.source_movement_id
     WHERE outm.product_id = ? AND outm.movement_type = 'PROJECT_ISSUE_OUT'
     GROUP BY outm.project_id, src.project_id`,
    [mdfId]
  );
  const [issues] = await conn.query(
    `SELECT project_id, consumer_project_id, SUM(quantity) AS qty, SUM(COALESCE(cost_local,0)) AS cost_local
     FROM stock_movements
     WHERE product_id = ? AND movement_type = 'PROJECT_ISSUE_OUT'
     GROUP BY project_id, consumer_project_id`,
    [mdfId]
  );
  const [received] = await conn.query(
    `SELECT prl.project_id, SUM(pol.received_qty) AS received_qty
     FROM purchase_order_lines pol
     INNER JOIN purchase_request_lines prl ON prl.id = pol.request_line_id
     WHERE pol.product_id = ?
     GROUP BY prl.project_id`,
    [mdfId]
  );
  const [bills] = await conn.query(
    `SELECT COUNT(*) AS bill_count, COALESCE(SUM(total_amount),0) AS bill_total
     FROM finance_supplier_bills`
  );
  const [orders] = await conn.query(
    `SELECT COALESCE(SUM(pol.quantity * pol.unit_price_local),0) AS order_local
     FROM purchase_order_lines pol
     WHERE pol.line_status = 'active'`
  );
  ctx.reconcile = {
    balances, owners, consumed, issues, received,
    billCount: Number(bills[0].bill_count),
    billTotal: String(bills[0].bill_total),
    orderLocal: String(orders[0].order_local)
  };
  const onHand = Number(balances[0]?.on_hand || 0);
  const layer = Number(balances[0]?.layer_qty || 0);
  const qtyMatch = Math.abs(onHand - layer) < 0.000001;
  record({
    id: 'MUT-DEPO',
    name: 'MDF depo bakiyesi ve FIFO katman toplamı',
    status: qtyMatch ? 'PASS' : 'FAIL',
    expected: 'Bakiye katman toplamına eşit',
    actual: `bakiye ${onHand} katman ${layer}`,
    file: 'stock_cost_layers',
    priority: 'yüksek'
  });
  const crossed = consumed.some((row) => Number(row.issue_source) !== Number(row.layer_owner));
  record({
    id: 'MUT-FIFO',
    name: 'Çıkışın kendi kaynağının katmanını tüketmesi',
    status: consumed.length === 0 ? 'BLOCKED' : (crossed ? 'FAIL' : 'PASS'),
    expected: 'Kaynak proje ile tüketilen katmanın sahibi aynı',
    actual: consumed.length ? JSON.stringify(consumed) : 'tüketim satırı yok',
    file: 'backend/services/stockCostEngine.js',
    priority: 'yüksek',
    suggestion: crossed ? 'Filtre ayrı onaylanan minimum plandadır. Bu testte kod değiştirilmedi.' : ''
  });
  const consumerA = issues.filter((row) => Number(row.consumer_project_id) === Number(ctx.projects.TSTA?.id));
  const costWritten = consumerA.some((row) => Number(row.cost_local) > 0);
  record({
    id: 'MUT-MALIYET',
    name: 'Çıkış maliyetinin tüketici projeye yazılması',
    status: consumerA.length === 0 ? 'BLOCKED' : (costWritten ? 'PASS' : 'FAIL'),
    expected: 'PROJECT_ISSUE_OUT maliyet tutarı dolu',
    actual: JSON.stringify(issues),
    file: 'backend/services/stockBalanceService.js',
    priority: 'yüksek'
  });
  await conn.end();
}

function classifyCounts() {
  const counts = { PASS: 0, FAIL: 0, BLOCKED: 0, 'NOT IMPLEMENTED': 0 };
  for (const row of results) counts[row.status] = (counts[row.status] || 0) + 1;
  return counts;
}

async function writeReport(isolation) {
  fs.mkdirSync(REPORT_DIR, { recursive: true });
  const counts = classifyCounts();
  const lines = [];
  lines.push('# FactoryOS V3 uçtan uca smoke test');
  lines.push('');
  lines.push(`Tarih: 2026-10-20`);
  lines.push(`Veritabanı: ${isolation.database}`);
  lines.push(`MySQL: 127.0.0.1:${isolation.port}`);
  lines.push(`Veri klasörü: ${isolation.datadir}`);
  lines.push(`API: http://127.0.0.1:${PORT}`);
  lines.push('Canlı `factoryos_v3` ve 3306 bağlantısı açılmadı. Uygulama kodu değiştirilmedi. Test veritabanı silinmedi.');
  lines.push('');
  lines.push('## 1. Toplam test sayısı');
  lines.push('');
  lines.push(String(results.length));
  lines.push('');
  lines.push('## 2. Başarılı testler');
  lines.push('');
  lines.push(String(counts.PASS));
  lines.push('');
  lines.push('## 3. Hatalı işlemler');
  lines.push('');
  lines.push(String(counts.FAIL));
  lines.push('');
  lines.push('## 4. Eksik geliştirmeler');
  lines.push('');
  lines.push(String(counts['NOT IMPLEMENTED']));
  lines.push('');
  lines.push('## 5. Modüller arası kopuk bağlantılar');
  lines.push('');
  const gaps = results.filter((row) => row.status === 'NOT IMPLEMENTED' || /otomatik|bağlan/i.test(row.suggestion || ''));
  if (!gaps.length) lines.push('Ayrı kopukluk kaydı yok.');
  for (const row of gaps) lines.push(`- ${row.id} ${row.name}: ${row.actual}`);
  lines.push('');
  lines.push('## 6. Stok ve finans mutabakatı');
  lines.push('');
  lines.push('```json');
  lines.push(JSON.stringify(ctx.reconcile || {}, null, 2));
  lines.push('```');
  lines.push('');
  if (ctx.profitA) {
    lines.push(`Proje A kâr özeti: sözleşme ${ctx.profitA.contractReporting}, tüketim ${ctx.profitA.consumptionReporting ?? ctx.profitA.consumption}, kâr ${ctx.profitA.profit}.`);
    lines.push('');
  }
  lines.push('## 7. Güvenlik ve veri bütünlüğü sorunları');
  lines.push('');
  const integrity = results.filter((row) => ['STK-MUKERRER', 'STK-ESZAMANLI', 'STK-NEG', 'MUT-FIFO', 'MUT-DEPO'].includes(row.id));
  for (const row of integrity) lines.push(`- ${row.status} ${row.id}: ${row.actual}`);
  lines.push('');
  lines.push('## 8. Öncelikli düzeltme listesi');
  lines.push('');
  const fixes = results.filter((row) => row.status === 'FAIL' || row.status === 'NOT IMPLEMENTED');
  if (!fixes.length) lines.push('Öncelikli düzeltme yok.');
  for (const row of fixes) {
    lines.push(`- [${row.priority}] ${row.id} ${row.name}`);
    lines.push(`  - Dosya: ${row.file}`);
    lines.push(`  - Beklenen: ${row.expected}`);
    lines.push(`  - Gerçekleşen: ${row.actual}`);
    if (row.suggestion) lines.push(`  - Öneri: ${row.suggestion}`);
  }
  lines.push('');
  lines.push('## 9. Tekrar çalıştırılması gereken testler');
  lines.push('');
  const rerun = results.filter((row) => row.status !== 'PASS');
  for (const row of rerun) lines.push(`- ${row.id} ${row.name} (${row.status})`);
  if (!rerun.length) lines.push('Tekrar gerektiren test yok.');
  lines.push('');
  lines.push('## 10. Manuel teste hazır olma');
  lines.push('');
  const ready = counts.FAIL === 0 && counts.BLOCKED === 0;
  lines.push(ready
    ? 'Otomatik API senaryosu bitti. İzole API süreç sonunda kapatıldı. Test veritabanı duruyor. Canlı 3001 uygulamasına dokunulmadı.'
    : 'Manuel geziden önce hatalı ve bloklanan maddeler okunmalı. İzole API süreç sonunda kapatıldı. Test veritabanı duruyor. Canlı 3001 uygulamasına dokunulmadı.');
  lines.push('');
  lines.push('## Çalıştırılan testler');
  lines.push('');
  lines.push('| Sonuç | Kod | Test | Beklenen | Gerçekleşen |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (const row of results) {
    const clean = (value) => String(value || '').replace(/\|/g, '/').replace(/\n/g, ' ');
    lines.push(`| ${row.status} | ${row.id} | ${clean(row.name)} | ${clean(row.expected)} | ${clean(row.actual)} |`);
  }
  lines.push('');
  lines.push('Çalıştırılmayan test PASS gösterilmedi. Her satırın `executed` değeri JSON çıktısında durur.');
  const stamp = '2026-10-20-e2e';
  fs.writeFileSync(path.join(REPORT_DIR, `${stamp}.md`), lines.join('\n'), 'utf8');
  fs.writeFileSync(path.join(REPORT_DIR, `${stamp}.json`), JSON.stringify({ isolation, counts, results, reconcile: ctx.reconcile, profitA: ctx.profitA }, null, 2), 'utf8');
  console.log(`REPORT ${path.join(REPORT_DIR, `${stamp}.md`)}`);
  console.log(JSON.stringify(counts));
}

main().catch(async (err) => {
  console.error(err.message);
  record({
    id: 'ENV-ABORT',
    name: 'Smoke çalışması durdu',
    status: 'BLOCKED',
    expected: 'Senaryoların tamamı',
    actual: err.message,
    file: '.smoke-test/run-e2e.js',
    priority: 'yüksek'
  });
  try {
    fs.mkdirSync(REPORT_DIR, { recursive: true });
    fs.writeFileSync(path.join(REPORT_DIR, '2026-10-20-e2e-abort.json'), JSON.stringify({ error: err.message, results }, null, 2));
  } catch { /* report directory may be unavailable */ }
  process.exitCode = 1;
}).finally(() => {
  if (ctx.server && !ctx.server.killed) ctx.server.kill();
});
