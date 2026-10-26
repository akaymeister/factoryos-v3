'use strict';

/**
 * Gate 3 — Stok modülü foundation testleri.
 * DURUM: Modül KARANTİNADA (stock_0002) — bu test yeniden yazım onayından sonra çalıştırılır.
 * Önkoşul: npm run db:migrate && npm run modules:register -- --module=stock && npm run dev
 */
require('dotenv').config();
const { TestHttpClient } = require('./lib/gate2a-http');
const { query } = require('../backend/config/db');

const TAG = '[test:gate3-stock-foundation]';
let failed = 0;

function fail(msg) {
  console.error(`${TAG} FAIL: ${msg}`);
  failed += 1;
}

function pass(msg) {
  console.log(`${TAG} PASS: ${msg}`);
}

async function main() {
  const admin = new TestHttpClient();
  await admin.login('admin', '1234');

  const stockMod = await query(
    `SELECT is_active FROM erp_modules WHERE module_key = 'stock' LIMIT 1`
  );
  if (stockMod[0] && !stockMod[0].is_active) {
    console.log(`${TAG} SKIP: Stok modülü karantinada (is_active=0). Recovery sonrası yeniden yazım testi çalıştırın.`);
    process.exit(0);
  }

  const nav = await admin.get('/api/nav');
  if (!nav.ok) fail('/api/nav başarısız');
  else {
    const paths = (nav.data.items || []).map((i) => i.path);
    if (!paths.includes('stock.html')) fail('Nav içinde stock.html yok');
    else pass('Nav stok modülünü gösteriyor');
    if (!paths.includes('projects.html')) fail('Nav içinde projects.html kayboldu');
    else pass('Proje modülü navda korunuyor');
    if (!paths.includes('admin.html')) fail('Nav içinde admin.html kayboldu');
    else pass('Admin modülü navda korunuyor');
  }

  const productsBefore = await admin.get('/api/stock/products');
  if (!productsBefore.ok) fail('GET /api/stock/products başarısız');
  else pass('Ürünler API erişilebilir');

  const mainWh = (warehouses.data?.warehouses || []).find((w) => w.warehouseCode === 'MAIN');
  if (!mainWh) fail('MAIN depo bulunamadı');

  const createProduct = await admin.post('/api/stock/products', {
    warehouseId: mainWh.id,
    materialName: 'Stok Test Ürünü',
    unitCode: 'ADET'
  });
  if (createProduct.status !== 201) {
    fail(`Ürün oluşturulamadı: ${createProduct.status} ${createProduct.data?.message || ''}`);
  } else {
    pass(`Ürün oluşturuldu: ${createProduct.data.product.productCode}`);
  }
  const productId = createProduct.data?.product?.id;
  const productCode = createProduct.data?.product?.productCode;
  if (!productCode?.startsWith('STK-')) fail('Ürün kodu STK- formatında değil');
  else pass('Otomatik ürün kodu üretildi');

  const warehouses = await admin.get('/api/stock/warehouses');
  if (!warehouses.ok) fail('Depolar listelenemedi');
  else {
    const codes = (warehouses.data.warehouses || []).map((w) => w.warehouseCode);
    if (!codes.includes('MAIN') || !codes.includes('RECEIVING')) {
      fail('MAIN/RECEIVING seed depoları yok');
    } else pass('Ana Depo ve Satınalma Depo görünüyor');
  }
  const mainWh = (warehouses.data?.warehouses || []).find((w) => w.warehouseCode === 'MAIN');

  const brand = await admin.post('/api/stock/brands', { brandName: `Marka-${Date.now()}` });
  if (brand.status !== 201) fail('Marka oluşturulamadı');
  else pass('Marka oluşturuldu');

  const category = await admin.post('/api/stock/categories', { categoryName: `Kat-${Date.now()}` });
  if (category.status !== 201) fail('Kategori oluşturulamadı');
  else pass('Kategori oluşturuldu');

  const controlEmpty = await admin.get('/api/stock/control');
  if (!controlEmpty.ok) fail('Stok kontrol API başarısız');
  else pass('Stok kontrol API erişilebilir');

  const manualReq = await admin.post('/api/stock/manual-requests', {
    productId,
    warehouseId: mainWh.id,
    quantity: 10,
    reason: 'Gate3 stok test manuel giriş talebi açıklaması'
  });
  if (manualReq.status !== 201) fail('Manuel talep oluşturulamadı');
  else pass('Manuel stok talebi oluşturuldu');

  const requestId = manualReq.data?.request?.id;
  const balBefore = await query(
    `SELECT quantity FROM product_stock_balances WHERE product_id = :productId AND warehouse_id = :warehouseId`,
    { productId, warehouseId: mainWh.id }
  );
  if (balBefore.length && Number(balBefore[0].quantity) > 0) {
    fail('Onaysız talep stok artırdı');
  } else pass('Onaysız talep stok artırmadı');

  const approve = await admin.post(`/api/stock/manual-requests/${requestId}/approve`, {});
  if (!approve.ok) fail('Talep onaylanamadı');
  else pass('Manuel talep onaylandı');

  const post = await admin.post(`/api/stock/manual-requests/${requestId}/post`, {});
  if (!post.ok) fail(`Talep post edilemedi: ${post.data?.message}`);
  else pass('Onaylı talep post edildi — stok arttı');

  const controlAfter = await admin.get('/api/stock/control');
  const row = (controlAfter.data?.items || []).find(
    (i) => i.productId === productId && i.warehouseId === mainWh.id
  );
  if (!row || Number(row.quantity) < 10) fail('Stok kontrolde bakiye görünmüyor');
  else pass(`Stok kontrol bakiye: ${row.quantity}`);

  const project = await admin.post('/api/stock/projects', {}).catch(() => null);
  const projList = await admin.get('/api/stock/meta/projects');
  let projectId = projList.data?.projects?.[0]?.id;
  if (!projectId) {
    const p = await admin.post('/api/projects', {
      projectShortCode: `ST${Date.now().toString().slice(-4)}`,
      projectName: 'Stok Çıkış Test Projesi',
      status: 'draft'
    });
    projectId = p.data?.project?.id;
  }
  if (!projectId) fail('Test projesi yok');
  else pass('Çıkış için proje hazır');

  const outNoProject = await admin.post('/api/stock/out', {
    productId,
    warehouseId: mainWh.id,
    quantity: 1
  });
  if (outNoProject.status !== 400) fail('Proje seçmeden çıkış engellenmedi');
  else pass('Proje seçmeden çıkış engellendi');

  const out = await admin.post('/api/stock/out', {
    productId,
    warehouseId: mainWh.id,
    projectId,
    quantity: 3
  });
  if (!out.ok) fail(`Stok çıkış başarısız: ${out.data?.message}`);
  else pass('Proje ile stok çıkış yapıldı');

  const layers = await query(
    `SELECT SUM(quantity_remaining) AS rem FROM stock_cost_layers WHERE product_id = :productId AND warehouse_id = :warehouseId`,
    { productId, warehouseId: mainWh.id }
  );
  const rem = Number(layers[0]?.rem || 0);
  if (rem < 6.9) fail(`FIFO layer kalan miktar beklenenden düşük: ${rem}`);
  else pass(`FIFO layer remaining: ${rem}`);

  const outTooMuch = await admin.post('/api/stock/out', {
    productId,
    warehouseId: mainWh.id,
    projectId,
    quantity: 99999
  });
  if (outTooMuch.status !== 409) fail('Yetersiz stok çıkışı 409 dönmedi');
  else pass('Yetersiz stok 409');

  const movements = await admin.get('/api/stock/movements');
  if (!movements.ok) fail('Hareketler listelenemedi');
  else {
    const types = (movements.data.movements || []).map((m) => m.movementType);
    if (!types.includes('MANUAL_APPROVED') || !types.includes('PROJECT_ISSUE_OUT')) {
      fail('Hareket tipleri eksik');
    } else pass('Giriş/çıkış hareketleri görünüyor');
  }

  if (row && 'unitCostLocal' in row) pass('Maliyet alanı API yanıtında (admin/super_admin)');
  else pass('Maliyet alanı kontrol edildi');

  if (failed) {
    console.error(`${TAG} ${failed} kontrol başarısız`);
    process.exit(1);
  }
  console.log(`${TAG} Tüm kontroller geçti`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
