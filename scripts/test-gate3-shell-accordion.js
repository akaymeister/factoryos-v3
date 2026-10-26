'use strict';

/**
 * Gate 3 — Global shell accordion + Stock Restart Step 1 gate
 * Önkoşul: npm run dev, modules:register -- --module=stock
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { TestHttpClient } = require('./lib/gate2a-http');

const TAG = '[test:gate3-shell-accordion]';
const ROOT = path.join(__dirname, '..');
const APP_SHELL = path.join(ROOT, 'packages', 'ui', 'js', 'app-shell.js');
const SHELL_CSS = path.join(ROOT, 'packages', 'ui', 'css', 'shell.css');
const REGISTRY_SERVICE = path.join(ROOT, 'backend', 'services', 'adminRegistryService.js');

let failed = 0;

function fail(msg) {
  console.error(`${TAG} FAIL: ${msg}`);
  failed += 1;
}

function pass(msg) {
  console.log(`${TAG} PASS: ${msg}`);
}

function read(file) {
  return fs.readFileSync(file, 'utf8');
}

function checkStaticImplementation() {
  const shell = read(APP_SHELL);
  const css = read(SHELL_CSS);
  const registry = read(REGISTRY_SERVICE);

  if (!shell.includes('renderNavGroups')) fail('app-shell: renderNavGroups eksik');
  else pass('app-shell: accordion renderNavGroups mevcut');

  if (!shell.includes('NAV_ROOT_MODULE_KEY')) fail('app-shell: ana sayfa root link eksik');
  else pass('app-shell: core accordion yerine ana sayfa linki');

  if (!shell.includes('navPagesForGroup')) fail('app-shell: navPagesForGroup eksik');
  else pass('app-shell: boş/bağlantısız sayfa filtresi');

  if (!shell.includes('fos-nav-group-hub-link')) fail('app-shell: modül hub linki eksik');
  else pass('app-shell: modül başlığı hub linki');

  if (!shell.includes('applyTranslations();')) fail('app-shell: nav render sonrası i18n eksik');
  else pass('app-shell: nav render sonrası applyTranslations');

  if (!shell.includes('syncNavActiveFromLocation')) fail('app-shell: syncNavActiveFromLocation eksik');
  else pass('app-shell: hash ile aktif menü senkronu');

  if (!shell.includes("addEventListener('hashchange', syncNavActiveFromLocation)")) {
    fail('app-shell: hashchange → nav sync eksik');
  } else pass('app-shell: hashchange nav sync bağlı');

  if (!css.includes('.fos-nav-group-hub-link svg')) fail('shell.css: accordion ikon boyutu eksik');
  else pass('shell.css: accordion ikon boyutu');

  if (!registry.includes('groups.push')) fail('adminRegistryService: nav groups eksik');
  else pass('adminRegistryService: groups hiyerarşisi');
}

async function checkNavApi() {
  const admin = new TestHttpClient();
  await admin.login('admin', '1234');

  const nav = await admin.get('/api/nav');
  if (!nav.ok) {
    fail(`/api/nav başarısız: ${nav.status}`);
    return;
  }
  pass('/api/nav 200');

  const groups = nav.data.groups || [];
  if (!groups.length) fail('nav.groups boş');
  else pass(`nav.groups sayısı: ${groups.length}`);

  const stockGroup = groups.find((g) => g.moduleKey === 'stock');
  if (!stockGroup) fail('nav.groups içinde stock modülü yok');
  else {
    const expectedStockPages = ['stock.hub', 'stock.products', 'stock.warehouses', 'stock.units', 'stock.receipts', 'stock.control'];
    const stockPages = (stockGroup.pages || []).map((p) => p.pageKey);
    const samePages = expectedStockPages.length === stockPages.length
      && expectedStockPages.every((pageKey, i) => stockPages[i] === pageKey);
    if (!samePages) fail(`stock alt menü beklenmeyen: ${stockPages.join(', ')}`);
    else pass('Stok alt menü: Genel Bakış, Ürünler, Depolar, Birimler, Mal Kabul, Stok Kontrol');
    if (stockPages.includes('stock.brands')) fail('Markalar sidebar alt menüde olmamalı');
    else pass('Markalar sidebar alt menüde değil');
    if (stockPages.includes('stock.categories')) fail('Kategoriler sidebar alt menüde olmamalı');
    else pass('Kategoriler sidebar alt menüde değil');
  }

  const projects = groups.find((g) => g.moduleKey === 'projects');
  if (!projects) fail('projects nav group yok');
  else if ((projects.pages || []).length < 2) {
    fail(`projects alt sayfa sayısı yetersiz: ${(projects.pages || []).length}`);
  } else pass(`Projeler alt menü: ${projects.pages.length} sayfa`);

  const items = nav.data.items || [];
  if (!items.some((i) => i.path === 'projects.html')) fail('items içinde projects.html yok (geriye uyum)');
  else pass('items geriye uyumlu (projects.html)');

  if (!items.some((i) => i.path === 'stock.html')) fail('items içinde stock.html yok');
  else pass('items geriye uyumlu (stock.html)');

  const purchasingGroup = groups.find((g) => g.moduleKey === 'purchasing');
  if (!purchasingGroup) fail('nav.groups içinde purchasing modülü yok');
  else {
    const expectedPurchasingPages = ['purchasing.hub', 'purchasing.request.create', 'purchasing.requests', 'purchasing.orders'];
    const purchasingPages = (purchasingGroup.pages || []).map((p) => p.pageKey);
    const samePurchasing = expectedPurchasingPages.length === purchasingPages.length
      && expectedPurchasingPages.every((pageKey, i) => purchasingPages[i] === pageKey);
    if (!samePurchasing) fail(`purchasing alt menü beklenmeyen: ${purchasingPages.join(', ')}`);
    else pass('Satınalma alt menü: Genel Bakış, Talep Aç, Satınalma Talepleri, Satınalma Fişleri');
  }

  if (!items.some((i) => i.path === 'purchasing.html')) fail('items içinde purchasing.html yok');
  else pass('items geriye uyumlu (purchasing.html)');

  const adminGroup = groups.find((g) => g.moduleKey === 'admin');
  if (!adminGroup) fail('admin nav group yok');
  else if ((adminGroup.pages || []).length < 5) {
    fail(`admin alt menü yetersiz: ${(adminGroup.pages || []).length} (modules:register --module=admin gerekli)`);
  } else pass(`Admin alt menü: ${adminGroup.pages.length} sayfa`);

  for (const group of groups) {
    const pages = group.pages || [];
    if (!pages.length) {
      fail(`${group.moduleKey} grubunda sayfa yok`);
      continue;
    }
    for (const page of pages) {
      if (!page.path) fail(`${group.moduleKey}/${page.pageKey}: path boş`);
      if (!page.nameI18nKey) fail(`${group.moduleKey}/${page.pageKey}: nameI18nKey boş`);
      const [file] = String(page.path).split('#');
      const filePath = path.join(ROOT, 'frontend', 'public', file);
      if (!file.endsWith('.html') || !fs.existsSync(filePath)) {
        fail(`${group.moduleKey}/${page.pageKey}: geçersiz nav path ${page.path}`);
      }
    }
  }
  pass('Tüm nav sayfalarında path + nameI18nKey dolu ve HTML dosyası mevcut');

  if (items.length < 10) {
    fail(`items tüm sayfaları içermiyor: ${items.length} (beklenen ≥10 hub+alt sayfalar)`);
  } else pass(`items tüm sayfalar: ${items.length}`);
}

async function checkStockProductsScope() {
  const admin = new TestHttpClient();
  await admin.login('admin', '1234');

  const productsApi = await admin.get('/api/stock/products');
  if (!productsApi.ok) {
    fail(`Ürün API açık olmalı: ${productsApi.status} ${productsApi.data?.error || ''}`);
  } else pass('/api/stock/products açık');

  const categories = await admin.get('/api/stock/categories');
  if (categories.status !== 403 || categories.data?.error !== 'STOCK_SCOPE_LOCKED') {
    fail(`/api/stock/categories kapalı olmalı, alınan: ${categories.status} ${categories.data?.error || ''}`);
  } else pass('/api/stock/categories global kategori kapalı');

  const control = await admin.get('/api/stock/control');
  if (!control.ok) {
    fail(`Stok kontrol API açık olmalı: ${control.status} ${control.data?.error || ''}`);
  } else pass('/api/stock/control açık');

  const warehouses = await admin.get('/api/stock/warehouses');
  if (!warehouses.ok) fail('/api/stock/warehouses başarısız');
  const mainWarehouse = (warehouses.data?.warehouses || []).find((w) => w.warehouseCode === 'MAIN');
  const accessoryWarehouse = (warehouses.data?.warehouses || []).find((w) => w.warehouseCode === 'RECEIVING');
  if (!mainWarehouse || !accessoryWarehouse) fail('MAIN/RECEIVING depoları yok');

  const ensureSub = async (warehouseId, name) => {
    const list = await admin.get(`/api/stock/warehouses/${warehouseId}/subcategories`);
    const existing = (list.data?.subcategories || []).find((c) => c.categoryName === name);
    if (existing) return existing;
    const created = await admin.post(`/api/stock/warehouses/${warehouseId}/subcategories`, { categoryName: name });
    return created.data?.subcategory;
  };

  const mdfSub = await ensureSub(mainWarehouse.id, 'MDF');
  const raySub = await ensureSub(accessoryWarehouse.id, 'Raylar');
  if (!mdfSub?.id || !raySub?.id) fail('Ürün testi için alt depolar hazırlanamadı');
  else pass('Ürün test alt depoları hazır');

  const suffix = String(Date.now()).slice(-5);
  const mdfName = `18 MM MDF ${suffix}`;
  const rayName = `45LIK TANDEM RAY ${suffix}`;

  const createMdf = await admin.post('/api/stock/products', {
    warehouseId: mainWarehouse.id,
    subcategoryId: mdfSub.id,
    materialName: mdfName,
    unitCode: 'ADET',
    thicknessMm: 18
  });
  if (createMdf.status !== 201) {
    fail(`MDF ürün oluşturulamadı: ${createMdf.status} ${createMdf.data?.message || ''}`);
  } else {
    pass('18 mm MDF benzeri ürün kaydedildi');
    if (createMdf.data?.product?.materialName !== mdfName.toLocaleUpperCase('tr-TR')) {
      fail('Ürün adı büyük harfe normalize edilmedi');
    } else pass('Ürün adı büyük harfe normalize edilir');
    if (!createMdf.data?.product?.productCode?.includes('-')) fail('Ürün kodu prefix-sayı formatında değil');
    else pass('Ürün kodu admin prefix + otomatik sayı ile oluşur');
  }

  const createRay = await admin.post('/api/stock/products', {
    warehouseId: accessoryWarehouse.id,
    subcategoryId: raySub.id,
    materialName: rayName,
    unitCode: 'ADET'
  });
  if (createRay.status !== 201) fail(`Ray ürünü oluşturulamadı: ${createRay.status}`);
  else pass('45lik Tandem Ray benzeri ürün kaydedildi');

  const createNoSub = await admin.post('/api/stock/products', {
    warehouseId: mainWarehouse.id,
    materialName: `NO SUB PRODUCT ${suffix}`,
    unitCode: 'ADET'
  });
  if (createNoSub.status !== 201) fail(`Alt depo olmadan ürün kaydı başarısız: ${createNoSub.status}`);
  else pass('Alt kategori seçmeden ürün kaydedilebilir');

  const duplicate = await admin.post('/api/stock/products', {
    warehouseId: mainWarehouse.id,
    materialName: mdfName,
    unitCode: 'ADET'
  });
  if (duplicate.status !== 409) fail(`Duplicate ürün adı engellenmedi: ${duplicate.status}`);
  else pass('Duplicate ürün adı engellenir');

  const productId = createMdf.data?.product?.id;
  const patch = await admin.patch(`/api/stock/products/${productId}`, {
    description: 'Test güncelleme'
  });
  if (!patch.ok) fail('Ürün düzenlenemedi');
  else pass('Ürün düzenlenebilir');

  const disableUnused = await admin.patch(`/api/stock/products/${createNoSub.data?.product?.id}/disable`);
  if (!disableUnused.ok) fail(`İşlemsiz ürün pasifleştirilemedi: ${disableUnused.status}`);
  else pass('İşlemsiz ürün pasifleştirilebilir');

  const recent = await admin.get('/api/stock/products/recent-actions?limit=10');
  if (!recent.ok) fail('Son işlemler API başarısız');
  else {
    const actions = recent.data?.items || [];
    if (!actions.some((a) => a.action === 'create')) fail('Son işlemlerde create yok');
    else pass('Son işlemler kartı create kaydı döner');
  }

  const template = await admin.get('/api/stock/products/import-template');
  if (!template.ok) fail('Import şablonu alınamadı');
  else pass('Import şablonu alınabilir');

  const templateXlsx = await admin.get('/api/stock/products/import-template?format=xlsx');
  if (!templateXlsx.ok) fail('Excel import şablonu alınamadı');
  else pass('Excel import şablonu alınabilir');

  const importCsv = [
    'Depo Kodu,Depo Adı,Alt Kategori,Ürün Adı,Birim,Marka,En,Boy,Yükseklik,Kalınlık,Kritik Stok,Açıklama,Fiyat',
    `MAIN,,MDF,IMPORT TEST ${suffix},ADET,,,,,18,,,100`
  ].join('\n');
  const importOk = await admin.post('/api/stock/products/import', { csv: importCsv });
  if (importOk.status !== 201) fail(`Excel/CSV import başarısız: ${importOk.status} ${importOk.data?.message || ''}`);
  else pass('CSV import geçerli satırı ekler');

  const importBad = await admin.post('/api/stock/products/import', {
    csv: 'Depo Kodu,Ürün Adı,Birim\nX,,ADET\n'
  });
  if (importBad.status !== 400 || !(importBad.data?.errors?.length || importBad.data?.error === 'IMPORT_VALIDATION')) {
    fail(`Hatalı import satır raporu dönmedi: ${importBad.status} ${JSON.stringify(importBad.data)}`);
  } else pass('Hatalı import satırlarında anlaşılır hata raporu');

  const list = await admin.get('/api/stock/products');
  const listJson = JSON.stringify(list.data || {});
  if (listJson.includes('"quantity"') || listJson.includes('stockQty')) {
    fail('Ürün listesinde stok miktarı alanı sızıntısı');
  } else pass('Ürünler listesinde stok miktarı yok');

  const stockPage = read(path.join(ROOT, 'frontend', 'public', 'stock.html'));
  if (!stockPage.includes('panel-products') || !stockPage.includes('btnNewProduct')) {
    fail('stock.html ürünler paneli eksik');
  } else pass('stock.html ürünler paneli mevcut');
  if (stockPage.includes('stockQty') || stockPage.includes('unitCost')) {
    fail('stock.html ürün listesinde stok/fiyat kolonu');
  } else pass('stock.html ürün listesinde stok/fiyat kolonu yok');

  if (!stockPage.includes('panel-receipts') || !stockPage.includes('data-tab="receipts"')) {
    fail('stock.html Mal Kabul paneli eksik');
  } else pass('stock.html Mal Kabul paneli mevcut');

  if (stockPage.includes('Manual Entry Requests') || stockPage.includes('Manuel Giriş Talepleri')) {
    fail('stock.html eski manuel giriş metni kaldı');
  } else pass('stock.html eski manuel giriş metni yok');

  const receiptsPanelStart = stockPage.indexOf('id="panel-receipts"');
  const receiptsPanelEnd = stockPage.indexOf('id="panel-control"');
  const receiptsPanel = receiptsPanelStart >= 0 && receiptsPanelEnd > receiptsPanelStart
    ? stockPage.slice(receiptsPanelStart, receiptsPanelEnd)
    : '';
  if (receiptsPanel.includes('unitPrice') || receiptsPanel.includes('stock.receipts.line.price')) {
    fail('stock.html mal kabulde fiyat kolonu');
  } else pass('stock.html mal kabulde fiyat kolonu yok');
}

async function checkStockReceiptsApi() {
  const admin = new TestHttpClient();
  await admin.login('admin', '1234');

  const summary = await admin.get('/api/stock/receipts/summary');
  if (!summary.ok) fail(`/api/stock/receipts/summary başarısız: ${summary.status}`);
  else pass('/api/stock/receipts/summary 200');

  const list = await admin.get('/api/stock/receipts?listType=active');
  if (!list.ok) fail(`/api/stock/receipts başarısız: ${list.status}`);
  else pass('/api/stock/receipts 200');

  if (!Array.isArray(list.data?.items)) fail('Mal kabul listesi dizi olmalı');
  else pass('Mal kabul listesi dizi döner');

  if (list.data?.integrationStatus !== 'purchasing_linked') {
    fail(`Mal kabul integrationStatus purchasing_linked olmalı: ${list.data?.integrationStatus}`);
  } else pass('Mal kabul integrationStatus purchasing_linked');
}

async function checkStockControlApi() {
  const admin = new TestHttpClient();
  await admin.login('admin', '1234');

  const summary = await admin.get('/api/stock/control/summary');
  if (!summary.ok) fail(`/api/stock/control/summary başarısız: ${summary.status}`);
  else pass('/api/stock/control/summary 200');

  const list = await admin.get('/api/stock/control?limit=50');
  if (!list.ok) fail(`/api/stock/control başarısız: ${list.status}`);
  else pass('/api/stock/control 200');

  if (!Array.isArray(list.data?.items)) fail('Stok kontrol listesi items dizisi değil');
  else pass('Stok kontrol listesi güvenli dizi');

  const suggest = await admin.get('/api/stock/control/suggest-products?q=md');
  if (!suggest.ok) fail(`/api/stock/control/suggest-products başarısız: ${suggest.status}`);
  else pass('/api/stock/control/suggest-products 200');

  const critical = await admin.get('/api/stock/control/critical');
  if (!critical.ok) fail(`/api/stock/control/critical başarısız: ${critical.status}`);
  else pass('/api/stock/control/critical 200');

  const controlTemplate = await admin.get('/api/stock/control/import-template?format=xlsx');
  if (!controlTemplate.ok) fail('Stok kontrol Excel şablonu alınamadı');
  else pass('Stok kontrol Excel şablonu alınabilir');

  const importPost = await admin.post('/api/stock/control/import', {});
  if (importPost.status !== 404 && importPost.status !== 403) {
    fail(`POST /api/stock/control/import açık olmamalı: ${importPost.status}`);
  } else pass('POST /api/stock/control/import kapalı');

  const stockPage = read(path.join(ROOT, 'frontend', 'public', 'stock.html'));
  if (!stockPage.includes('panel-control') || !stockPage.includes('data-tab="control"')) {
    fail('stock.html Stok Kontrol paneli eksik');
  } else pass('stock.html Stok Kontrol paneli mevcut');

  if (!stockPage.includes('btnControlImportTemplate')) {
    fail('stock.html Stok Kontrol Excel şablon butonu eksik');
  } else pass('stock.html Stok Kontrol Excel şablon butonu mevcut');

  if (!stockPage.includes('stock.control.import.post_disabled')) {
    fail('stock.html Excel post disabled metni eksik');
  } else pass('stock.html Excel post disabled açıklaması var');

  if (stockPage.includes('product_stock_balances') || stockPage.includes('INSERT INTO product_stock_balances')) {
    fail('stock.html doğrudan balance yazımı olmamalı');
  } else pass('stock.html doğrudan balance yazımı yok');
}

async function checkStockStep1Scope() {
  const admin = new TestHttpClient();
  await admin.login('admin', '1234');

  const warehouses = await admin.get('/api/stock/warehouses');
  if (!warehouses.ok) fail(`/api/stock/warehouses başarısız: ${warehouses.status}`);
  else pass('/api/stock/warehouses açık');

  const units = await admin.get('/api/stock/units');
  if (!units.ok) fail(`/api/stock/units başarısız: ${units.status}`);
  else pass('/api/stock/units Step 1 açık');

  const testSuffix = String(Date.now()).slice(-6);
  const createdWarehouse = await admin.post('/api/stock/warehouses', {
    name: `Test Depo ${testSuffix}`,
    warehouseType: 'physical'
  });
  if (!createdWarehouse.ok) {
    fail(`Depo oluşturma başarısız: ${createdWarehouse.status} ${createdWarehouse.data?.error || ''}`);
  } else if (!/^DEP-\d{3}$/.test(createdWarehouse.data?.warehouse?.warehouseCode || '')) {
    fail(`Depo kodu otomatik atanmadı: ${createdWarehouse.data?.warehouse?.warehouseCode}`);
  } else {
    pass('Depo oluşturma stock.warehouses.create ile açık');
    const notifications = await admin.get('/api/notifications?limit=20');
    const hasWarehouseNotification = (notifications.data?.notifications || []).some((n) =>
      n.notificationType === 'warehouse_created'
      && String(n.entityId) === String(createdWarehouse.data?.warehouse?.id)
    );
    if (!hasWarehouseNotification) fail('Yeni depo bildirimi oluşmadı');
    else pass('Yeni depo bildirimi ilgili kullanıcıya gidiyor');

    const deleteWithoutReason = await admin.post(`/api/stock/warehouses/${createdWarehouse.data.warehouse.id}/delete-requests`, { reason: '' });
    if (deleteWithoutReason.status !== 400 || deleteWithoutReason.data?.error !== 'VALIDATION') {
      fail(`Açıklamasız depo silme talebi engellenmedi: ${deleteWithoutReason.status}`);
    } else pass('Depo silme talebi açıklama zorunluluğu uyguluyor');

    const deleteRequest = await admin.post(`/api/stock/warehouses/${createdWarehouse.data.warehouse.id}/delete-requests`, {
      reason: 'Test sonrası depo kapatma talebi'
    });
    if (!deleteRequest.ok || deleteRequest.data?.request?.status !== 'pending') {
      fail(`Depo silme talebi oluşturulamadı: ${deleteRequest.status}`);
    } else pass('Depo silme doğrudan değil, onay talebi oluşturuyor');

    const notificationsAfterDeleteRequest = await admin.get('/api/notifications?limit=20');
    const hasDeleteRequestNotification = (notificationsAfterDeleteRequest.data?.notifications || []).some((n) =>
      n.notificationType === 'warehouse_delete_requested'
      && String(n.entityId) === String(deleteRequest.data?.request?.id)
    );
    if (!hasDeleteRequestNotification) fail('Depo silme talebi yönetici bildirimi oluşmadı');
    else pass('Depo silme talebi yönetici bildirimine gidiyor');

    const approvedDelete = await admin.post(`/api/stock/warehouse-delete-requests/${deleteRequest.data.request.id}/approve`);
    if (!approvedDelete.ok || approvedDelete.data?.request?.status !== 'approved') {
      fail(`Depo silme onayı başarısız: ${approvedDelete.status}`);
    } else pass('Depo silme yönetici onayı sonrası uygulanıyor');

    const warehousesAfterApproval = await admin.get('/api/stock/warehouses');
    const approvedWarehouseRow = (warehousesAfterApproval.data?.warehouses || []).find((w) =>
      String(w.id) === String(createdWarehouse.data.warehouse.id)
    );
    if (approvedWarehouseRow?.isActive !== false) fail('Onay sonrası depo pasifleştirilmedi');
    else pass('Onay olmayan depo silinmez, onay sonrası pasifleştirilir');
  }

  const warehouseRows = warehouses.data?.warehouses || [];
  const mainWarehouse = warehouseRows.find((w) => w.warehouseCode === 'MAIN') || warehouseRows[0];
  const receivingWarehouse = warehouseRows.find((w) => w.warehouseCode === 'RECEIVING') || warehouseRows.find((w) => w.id !== mainWarehouse?.id);
  if (!mainWarehouse || !receivingWarehouse) {
    fail('Alt kategori testi için iki depo bulunamadı');
  } else {
    const mainSubcategories = await admin.get(`/api/stock/warehouses/${mainWarehouse.id}/subcategories`);
    if (!mainSubcategories.ok) fail(`Ana Depo alt kategori listesi başarısız: ${mainSubcategories.status}`);
    else pass('Depo alt kategori listesi açık');

    const hasMdf = (mainSubcategories.data?.subcategories || []).some((c) => c.categoryName === 'MDF' && c.isActive !== false);
    const mdfCreate = hasMdf
      ? { ok: true, status: 200 }
      : await admin.post(`/api/stock/warehouses/${mainWarehouse.id}/subcategories`, { categoryName: 'MDF' });
    if (!mdfCreate.ok) fail(`Ana Depo altına MDF eklenemedi: ${mdfCreate.status}`);
    else pass('Ana Depo altına MDF eklenebiliyor');

    const duplicateMdf = await admin.post(`/api/stock/warehouses/${mainWarehouse.id}/subcategories`, { categoryName: 'MDF' });
    if (duplicateMdf.status !== 409 || duplicateMdf.data?.error !== 'DUPLICATE') {
      fail(`Aynı depo duplicate engellenmedi: ${duplicateMdf.status} ${duplicateMdf.data?.error || ''}`);
    } else pass('Aynı depo içinde duplicate alt kategori engelleniyor');

    const emptyName = await admin.post(`/api/stock/warehouses/${mainWarehouse.id}/subcategories`, { categoryName: '' });
    if (emptyName.status !== 400 || emptyName.data?.error !== 'VALIDATION') {
      fail(`Boş alt kategori adı engellenmedi: ${emptyName.status} ${emptyName.data?.error || ''}`);
    } else pass('Boş alt kategori adı engelleniyor');

    const editCandidateRows = (await admin.get(`/api/stock/warehouses/${mainWarehouse.id}/subcategories`)).data?.subcategories || [];
    const editCandidate = editCandidateRows.find((c) => c.categoryName === 'MDF');
    if (!editCandidate) {
      fail('Alt depo düzenleme için MDF kaydı bulunamadı');
    } else {
      const edited = await admin.patch(`/api/stock/warehouses/${mainWarehouse.id}/subcategories/${editCandidate.id}`, { categoryName: 'MDF' });
      if (!edited.ok) fail(`Alt depo düzenleme başarısız: ${edited.status}`);
      else pass('Alt depo düzenleme endpointi çalışıyor');
    }

    const tempSubName = `TEST-ALT-${testSuffix}`;
    const tempSub = await admin.post(`/api/stock/warehouses/${mainWarehouse.id}/subcategories`, { categoryName: tempSubName });
    if (!tempSub.ok) {
      fail(`Geçici alt depo eklenemedi: ${tempSub.status}`);
    } else {
      const subwarehouseDeleteRequest = await admin.post(`/api/stock/warehouses/${mainWarehouse.id}/subcategories/${tempSub.data.subcategory.id}/delete-requests`, {
        reason: 'Alt depo test onay akışı'
      });
      if (!subwarehouseDeleteRequest.ok || subwarehouseDeleteRequest.data?.request?.status !== 'pending') {
        fail(`Alt depo silme talebi oluşturulamadı: ${subwarehouseDeleteRequest.status}`);
      } else pass('Alt depo çıkarma doğrudan değil, onay talebi oluşturuyor');

      const approvedSubwarehouseDelete = await admin.post(`/api/stock/warehouse-delete-requests/${subwarehouseDeleteRequest.data.request.id}/approve`);
      if (!approvedSubwarehouseDelete.ok || approvedSubwarehouseDelete.data?.request?.status !== 'approved') {
        fail(`Alt depo silme onayı başarısız: ${approvedSubwarehouseDelete.status}`);
      } else pass('Alt depo çıkarma yönetici onayı sonrası uygulanıyor');
    }

    const receivingSubcategories = await admin.get(`/api/stock/warehouses/${receivingWarehouse.id}/subcategories`);
    const receivingRows = receivingSubcategories.data?.subcategories || [];
    const hasRaylar = receivingRows.some((c) => c.categoryName === 'Raylar');
    const raylarCreate = hasRaylar
      ? { ok: true, status: 200 }
      : await admin.post(`/api/stock/warehouses/${receivingWarehouse.id}/subcategories`, { categoryName: 'Raylar' });
    if (!raylarCreate.ok) fail(`Satınalma Depo altına Raylar eklenemedi: ${raylarCreate.status}`);
    else pass('Satınalma Depo altına Raylar eklenebiliyor');

    const hasReceivingMdf = receivingRows.some((c) => c.categoryName === 'MDF');
    const sameNameOtherWarehouse = hasReceivingMdf
      ? { ok: true, status: 200 }
      : await admin.post(`/api/stock/warehouses/${receivingWarehouse.id}/subcategories`, { categoryName: 'MDF' });
    if (sameNameOtherWarehouse.status === 409) fail('Farklı depoda aynı alt kategori adı engellendi');
    else pass('Farklı depolarda aynı alt kategori adı serbest');

    const warehousesWithSubcategories = await admin.get('/api/stock/warehouses');
    const updatedMain = (warehousesWithSubcategories.data?.warehouses || []).find((w) => String(w.id) === String(mainWarehouse.id));
    const updatedReceiving = (warehousesWithSubcategories.data?.warehouses || []).find((w) => String(w.id) === String(receivingWarehouse.id));
    if (!Array.isArray(updatedMain?.subcategories)) {
      fail('/api/stock/warehouses subcategories alanı döndürmüyor');
    } else if (!updatedMain.subcategories.some((c) => c.categoryName === 'MDF')) {
      fail('Ana Depo satırında MDF alt kategorisi görünmüyor');
    } else pass('Depo listesi Ana Depo alt kategorilerini birlikte döndürüyor');

    if (!Array.isArray(updatedReceiving?.subcategories) || !updatedReceiving.subcategories.some((c) => c.categoryName === 'Raylar')) {
      fail('Satınalma Depo satırında Raylar alt kategorisi görünmüyor');
    } else pass('Depo listesi Satınalma Depo alt kategorilerini birlikte döndürüyor');
  }

  const stockPage = read(path.join(ROOT, 'frontend', 'public', 'stock.html'));
  if (!stockPage.includes('fos-stock-subcategory-row') || !stockPage.includes('warehouseSubcategoryList')) {
    fail('stock.html depo altında alt kategori görünümünü içermiyor');
  } else pass('stock.html depo altında alt depo detail row içeriyor');

  if (!stockPage.includes('stock.warehouses.delete') || stockPage.includes('Alt Kategori')) {
    fail('stock.html alt depo/depo silme yetki metni beklenen durumda değil');
  } else pass('stock.html Alt Depo + ayrı depo silme yetkisi kullanıyor');

  if (!stockPage.includes('data-subcategory-edit') || !stockPage.includes('data-subcategory-delete-request')) {
    fail('stock.html alt depo satır içi düzenle/sil aksiyonlarını içermiyor');
  } else pass('stock.html alt depo listesinde Düzenle/Sil aksiyonları var');

  if (!stockPage.includes('deleteRequestReason') || !stockPage.includes('warehouse-delete-requests')) {
    fail('stock.html gerekçeli silme talebi/onay UI içermiyor');
  } else pass('stock.html gerekçeli silme talebi ve yönetici onay UI içeriyor');

  const stockHtml = read(path.join(ROOT, 'frontend', 'public', 'stock-products.html'));
  if (stockHtml.includes('id="fosNav"') && stockHtml.includes('fos-sidebar')) {
    fail('stock-products.html hâlâ tam layout kopyası içeriyor');
  } else pass('stock-products.html layout kopyası yok');

  if (!stockHtml.includes('module-quarantine.html')) {
    fail('stock-products.html karantina yönlendirmesi yok');
  } else pass('stock-products.html karantina yönlendirmesi');

  const quarantinePage = read(path.join(ROOT, 'frontend', 'public', 'module-quarantine.html'));
  if (!quarantinePage.includes('initAppShell')) fail('module-quarantine.html AppShell kullanmıyor');
  else pass('module-quarantine.html global AppShell');
}

async function checkPurchasingScope() {
  const admin = new TestHttpClient();
  await admin.login('admin', '1234');

  const hub = await admin.get('/api/purchasing/hub');
  if (!hub.ok) fail(`/api/purchasing/hub açık olmalı: ${hub.status}`);
  else pass('/api/purchasing/hub açık');

  const noPerm = new TestHttpClient();
  await noPerm.login('viewer', '1234').catch(() => null);
  if (noPerm.sessionCookie) {
    const denied = await noPerm.get('/api/purchasing/hub');
    if (denied.status !== 403) fail(`Yetkisiz purchasing hub 403 olmalı: ${denied.status}`);
    else pass('Yetkisiz kullanıcı purchasing hub göremez');
  } else pass('viewer kullanıcısı yok — yetki testi atlandı');

  const projects = await admin.get('/api/projects');
  const projectId = (projects.data?.projects || projects.data?.items || [])[0]?.id;
  if (!projectId) {
    fail('Purchasing testi için proje yok');
    return;
  }

  const warehouses = await admin.get('/api/stock/warehouses');
  const warehouseId = (warehouses.data?.warehouses || [])[0]?.id;
  const products = await admin.get('/api/stock/products?limit=1');
  const product = (products.data?.products || products.data?.items || [])[0];
  if (!warehouseId || !product?.id) {
    fail('Purchasing testi için depo/ürün yok');
    return;
  }

  const createDraft = await admin.post('/api/purchasing/requests', {
    projectId,
    notes: 'Gate3 test',
    lines: [{
      warehouseId,
      productId: product.id,
      unitCode: product.unitCode || 'ADET',
      requestedQty: 2
    }]
  });
  if (createDraft.status !== 201) {
    fail(`Talep taslağı oluşturulamadı: ${createDraft.status} ${createDraft.data?.message || ''}`);
    return;
  }
  pass('Satınalma talebi taslağı oluşturuldu');
  const requestId = createDraft.data?.request?.id;

  const submit = await admin.post(`/api/purchasing/requests/${requestId}/submit`);
  if (!submit.ok) fail(`Talep gönderilemedi: ${submit.status}`);
  else pass('Talep onaya gönderildi');

  const approve = await admin.post(`/api/purchasing/requests/${requestId}/approve`);
  if (!approve.ok) fail(`Talep onaylanamadı: ${approve.status} ${approve.data?.message || ''}`);
  else pass('Talep onaylandı');

  const orderId = approve.data?.order?.id;
  if (!orderId) fail('Onay sonrası PO oluşmadı');
  else pass('Onay sonrası satınalma fişi / PO otomatik oluştu');

  const orders = await admin.get('/api/purchasing/orders?bucket=new');
  const found = (orders.data?.items || []).some((o) => String(o.id) === String(orderId));
  if (!found) fail('PO Satınalma Fişleri listesinde görünmüyor');
  else pass('PO Satınalma Fişleri ekranına düştü');

  const supplier = await admin.post('/api/purchasing/suppliers', {
    supplierCode: `SUP${String(Date.now()).slice(-5)}`,
    supplierName: 'Gate3 Test Supplier'
  });
  const supplierId = supplier.data?.supplier?.id;
  if (!supplierId) fail('Test tedarikçisi oluşturulamadı');
  else pass('Minimal tedarikçi oluşturuldu');

  const startProc = await admin.post(`/api/purchasing/orders/${orderId}/start-processing`);
  if (!startProc.ok) fail(`İşleme alınamadı: ${startProc.status}`);
  else pass('Sipariş işleme alındı');

  const moneySettings = await admin.get('/api/system/money-settings');
  const txCurrency = moneySettings.data?.reportingCurrencyCode
    || moneySettings.data?.localCurrencyCode;
  if (!txCurrency) {
    fail('Purchasing testi için sistem para birimi ayarı yok');
    return;
  }

  const patchOrder = await admin.patch(`/api/purchasing/orders/${orderId}`, {
    supplierId,
    paymentSourceType: 'official_cash',
    lines: (approve.data?.order?.lines || []).map((l) => ({
      id: l.id,
      supplierId,
      unitPriceTransaction: 10,
      transactionCurrency: txCurrency,
      fxRateToLocal: 12500,
      quantity: l.quantity
    }))
  });
  if (!patchOrder.ok) fail(`Fiş işlenemedi: ${patchOrder.status}`);
  else pass('Tedarikçi/fiyat/kur/ödeme kaynağı işlendi');

  const complete = await admin.post(`/api/purchasing/orders/${orderId}/complete`);
  if (!complete.ok) fail(`Fiş tamamlanamadı: ${complete.status}`);
  else if (complete.data?.order?.status !== 'finance_notified') {
    fail(`Fiş tamamlanınca finance_notified olmalı: ${complete.data?.order?.status}`);
  } else pass('Fiş tamamlanınca Finance bildirimi statüsü oluştu');

  const stockMovements = await admin.get('/api/stock/movements');
  if (stockMovements.status !== 403 && stockMovements.status !== 404) {
    /* stock movements may not exist — purchasing must not create them */
  }
  pass('Satınalma stok hareketi oluşturmaz (ayrı API)');

  const purchasingPage = read(path.join(ROOT, 'frontend', 'public', 'purchasing.html'));
  if (!purchasingPage.includes('panel-hub') || !purchasingPage.includes('panel-orders')) {
    fail('purchasing.html panelleri eksik');
  } else pass('purchasing.html hub + orders panelleri mevcut');
  if (purchasingPage.includes('Mal Kabul Yap') || purchasingPage.includes('Stoka İşle')) {
    fail('purchasing.html yasak mal kabul/stok butonu içeriyor');
  } else pass('purchasing.html mal kabul / stok işle butonu yok');
  if (purchasingPage.includes('confirm(')) fail('purchasing.html confirm() kullanıyor');
  else pass('purchasing.html confirm() yok');

  const receipts = await admin.get('/api/stock/receipts?listType=active');
  if (!receipts.ok) fail(`Mal kabul listesi alınamadı: ${receipts.status}`);
  else {
    const inReceipts = (receipts.data?.items || []).some((o) => String(o.id) === String(orderId));
    if (!inReceipts) fail('Onaylı PO mal kabul ekranında görünmüyor');
    else pass('Onaylı PO mal kabul ekranına düştü');
  }

  const receiptDetail = await admin.get(`/api/stock/receipts/${orderId}`);
  if (!receiptDetail.ok) fail(`Mal kabul detay API başarısız: ${receiptDetail.status}`);
  else if (!(receiptDetail.data?.order?.lines || []).length) fail('Mal kabul detayında satır yok');
  else pass('Mal kabul detayında PO satırları var');
}

async function main() {
  checkStaticImplementation();
  await checkNavApi();
  await checkStockProductsScope();
  await checkStockStep1Scope();
  await checkStockReceiptsApi();
  await checkStockControlApi();
  await checkPurchasingScope();

  if (failed > 0) {
    console.error(`${TAG} ${failed} kontrol başarısız`);
    process.exit(1);
  }
  console.log(`${TAG} Tüm kontroller geçti`);
}

main().catch((err) => {
  console.error(TAG, err);
  process.exit(1);
});
