'use strict';



/**

 * Stock API — Hub, Depolar, Alt Depolar, Birimler, Ürünler (master).

 */

const express = require('express');

const { requireAuth } = require('../middleware/requireAuth');

const { permissionGate, gateUser } = require('../middleware/permissionGate');

const { moduleRegistryGuard } = require('../middleware/moduleRegistryGuard');

const { getHubCardsForPage } = require('../services/adminRegistryService');

const {

  listWarehouseSubcategories,

  createWarehouseSubcategory,

  updateWarehouseSubcategory,

  reorderWarehouseSubcategories

} = require('../services/stockCategoryService');

const {

  createSubwarehouseDeleteRequest,

  createWarehouseDeleteRequest,

  listPendingWarehouseDeleteRequests,

  approveWarehouseDeleteRequest

} = require('../services/stockWarehouseDeleteRequestService');

const { listWarehouses, createWarehouse, reorderWarehouses, updateWarehouse, activateWarehouse, previewNextWarehouseCode } = require('../services/stockWarehouseService');

const { listUnits, createUnit, updateUnit } = require('../services/stockUnitService');

const { listBrands, createBrand, updateBrand, deleteBrand } = require('../services/stockBrandService');

const {

  listProducts,

  getProductById,

  createProduct,

  updateProduct,

  disableProduct,

  deleteProduct,

  getStockProductPrefix

} = require('../services/stockProductService');

const { listRecentProductActions } = require('../services/stockProductAuditService');

const {

  buildImportTemplateCsv,

  buildImportTemplateXlsx,

  importProductsFromCsv,

  importProductsFromXlsx

} = require('../services/stockProductImportService');

const { notifyWarehouseCreated, notifyWarehouseDeleteRequested } = require('../services/notificationService');

const { getReceiptsSummary, listReceiptOrders, getReceiptOrderDetail } = require('../services/stockReceiptService');
const { acceptPurchaseReceipt } = require('../services/stockReceiptAcceptService');

const {
  getControlSummary,
  listControlItems,
  listCriticalItems,
  suggestProducts,
  getPrintData
} = require('../services/stockControlService');

const { StockError, userCanViewCost } = require('../services/stockCommon');
const { FiscalError } = require('../services/fiscalPeriodGuard');

const { listMovements } = require('../services/stockMovementService');

const { createStockOut, getProjectPurchasedQty, parseIdempotencyKey } = require('../services/stockOutService');
const { createIssueReturn, listReturnableIssues } = require('../services/stockReturnService');
const { cancelGoodsReceipt, closeOrderLineRemainder } = require('../services/stockReceiptCancelService');

function sendStockError(err, res) {
  if (err instanceof FiscalError) return res.status(err.status).json(err.body());
  if (err instanceof StockError) {
    return res.status(err.status).json({ error: err.code, message: err.message });
  }
  console.error(err);
  return res.status(500).json({ error: 'INTERNAL', message: 'Sunucu hatası' });
}

const { listProjects } = require('../services/projectService');



const router = express.Router();

const HUB_CARD_KEYS = new Set([

  'stock.card.warehouses',

  'stock.card.units',

  'stock.card.products',

  'stock.card.brands',

  'stock.card.receipts',

  'stock.card.control',

  'stock.card.out',

  'stock.card.movements'

]);



router.use(requireAuth);

router.use(moduleRegistryGuard('stock'));



function handleError(err, res) {

  if (err instanceof StockError) {

    return res.status(err.status).json({ error: err.code, message: err.message });

  }

  throw err;

}



function scopeLocked(_req, res) {

  return res.status(403).json({

    error: 'STOCK_SCOPE_LOCKED',

    message: 'Bu stok özelliği henüz aktif değil.'

  });

}



router.get('/hub', permissionGate(['stock.hub.view', 'module.stock'], 'all'), async (req, res) => {

  const cards = await getHubCardsForPage('stock.hub', req.session.userId, gateUser);

  res.json({ cards: cards.filter((card) => HUB_CARD_KEYS.has(card.cardKey)) });

});



router.get('/products/prefix-preview', permissionGate('stock.products.create'), async (_req, res) => {

  try {

    const prefix = await getStockProductPrefix();

    res.json({ prefix, preview: `${prefix}-0001` });

  } catch (err) {

    return handleError(err, res);

  }

});



router.get('/products', permissionGate('stock.products.view'), async (req, res) => {

  try {

    const products = await listProducts(req.session.userId, {

      search: req.query.search,

      warehouseId: req.query.warehouseId,

      subcategoryId: req.query.subcategoryId,

      brandId: req.query.brandId,

      unitCode: req.query.unitCode,

      active: req.query.active

    });

    res.json({ products });

  } catch (err) {

    return handleError(err, res);

  }

});



router.get('/products/recent-actions', permissionGate('stock.products.view'), async (req, res) => {

  try {

    const result = await listRecentProductActions({

      search: req.query.search,

      limit: req.query.limit,

      offset: req.query.offset

    });

    res.json(result);

  } catch (err) {

    return handleError(err, res);

  }

});



router.get('/products/import-template', permissionGate('stock.products.import'), async (req, res) => {

  try {

    const format = String(req.query.format || 'xlsx').toLowerCase();

    if (format === 'csv') {

      const csv = await buildImportTemplateCsv(req.session.userId);

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');

      res.setHeader('Content-Disposition', 'attachment; filename="urun-import-sablonu.csv"');

      return res.send(csv);

    }

    const buffer = await buildImportTemplateXlsx(req.session.userId);

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');

    res.setHeader('Content-Disposition', 'attachment; filename="urun-import-sablonu.xlsx"');

    res.send(buffer);

  } catch (err) {

    return handleError(err, res);

  }

});



router.post('/products/import', permissionGate('stock.products.import'), async (req, res) => {

  try {

    const xlsxBase64 = req.body?.xlsxBase64;

    if (xlsxBase64) {

      const buffer = Buffer.from(String(xlsxBase64), 'base64');

      const result = await importProductsFromXlsx(req.session.userId, buffer);

      if (!result.ok) {

        return res.status(400).json({ error: 'IMPORT_VALIDATION', message: 'İçe aktarma doğrulama hatası', ...result });

      }

      return res.status(201).json(result);

    }

    const csvText = req.body?.csv ?? req.body?.content ?? req.body?.fileContent ?? '';

    if (!String(csvText).trim()) {

      return res.status(400).json({ error: 'VALIDATION', message: 'Dosya içeriği boş' });

    }

    const result = await importProductsFromCsv(req.session.userId, csvText);

    if (!result.ok) {

      return res.status(400).json({ error: 'IMPORT_VALIDATION', message: 'İçe aktarma doğrulama hatası', ...result });

    }

    res.status(201).json(result);

  } catch (err) {

    return handleError(err, res);

  }

});



router.post('/products', permissionGate('stock.products.create'), async (req, res) => {

  try {

    const product = await createProduct(req.session.userId, req.body || {});

    res.status(201).json({ product });

  } catch (err) {

    return handleError(err, res);

  }

});



router.patch('/products/:id', permissionGate('stock.products.edit'), async (req, res) => {

  try {

    const product = await updateProduct(req.session.userId, req.params.id, req.body || {});

    res.json({ product });

  } catch (err) {

    return handleError(err, res);

  }

});



router.patch('/products/:id/disable', permissionGate('stock.products.disable'), async (req, res) => {

  try {

    const product = await disableProduct(req.session.userId, req.params.id);

    res.json({ product });

  } catch (err) {

    return handleError(err, res);

  }

});



router.delete('/products/:id', permissionGate('stock.products.delete'), async (req, res) => {

  try {

    const result = await deleteProduct(req.session.userId, req.params.id);

    res.json(result);

  } catch (err) {

    return handleError(err, res);

  }

});



router.get('/products/:id', permissionGate('stock.products.view'), async (req, res) => {

  try {

    const product = await getProductById(req.params.id, req.session.userId);

    if (!product) return res.status(404).json({ error: 'NOT_FOUND', message: 'Ürün bulunamadı' });

    res.json({ product });

  } catch (err) {

    return handleError(err, res);

  }

});



router.get('/brands', permissionGate('stock.brands.view'), async (req, res) => {

  try {

    const brands = await listBrands({ search: req.query.search, activeOnly: req.query.activeOnly !== '0' });

    res.json({ brands });

  } catch (err) {

    return handleError(err, res);

  }

});



router.post('/brands', permissionGate('stock.brands.create'), async (req, res) => {

  try {

    const brand = await createBrand(req.body || {});

    res.status(201).json({ brand });

  } catch (err) {

    return handleError(err, res);

  }

});



router.patch('/brands/:id', permissionGate('stock.brands.edit'), async (req, res) => {

  try {

    const brand = await updateBrand(req.params.id, req.body || {});

    res.json({ brand });

  } catch (err) {

    return handleError(err, res);

  }

});



router.delete('/brands/:id', permissionGate('stock.brands.edit'), async (req, res) => {

  try {

    const result = await deleteBrand(req.params.id);

    res.json(result);

  } catch (err) {

    return handleError(err, res);

  }

});



router.get('/warehouses/code-preview', permissionGate('stock.warehouses.create'), async (_req, res) => {

  try {

    const preview = await previewNextWarehouseCode();

    res.json({ preview });

  } catch (err) {

    return handleError(err, res);

  }

});



router.get('/warehouses', permissionGate('stock.warehouses.view'), async (req, res) => {

  try {

    res.json({ warehouses: await listWarehouses(req.session.userId) });

  } catch (err) {

    return handleError(err, res);

  }

});



router.put('/warehouses/order', permissionGate('stock.warehouses.edit'), async (req, res) => {
  try {
    const warehouses = await reorderWarehouses(req.session.userId, req.body?.ids);
    res.json({ warehouses });
  } catch (err) {
    return handleError(err, res);
  }
});

router.post('/warehouses', permissionGate('stock.warehouses.create'), async (req, res) => {

  try {

    const warehouse = await createWarehouse(req.body || {});

    await notifyWarehouseCreated(req.session.userId, warehouse);

    res.status(201).json({ warehouse });

  } catch (err) {

    return handleError(err, res);

  }

});



router.patch('/warehouses/:id', permissionGate('stock.warehouses.edit'), async (req, res) => {

  try {

    const warehouse = await updateWarehouse(req.params.id, req.body || {});

    res.json({ warehouse });

  } catch (err) {

    return handleError(err, res);

  }

});

router.patch('/warehouses/:id/activate', permissionGate('stock.warehouses.edit'), async (req, res) => {

  try {

    const warehouse = await activateWarehouse(req.params.id);

    res.json({ warehouse });

  } catch (err) {

    return handleError(err, res);

  }

});



router.get('/warehouse-delete-requests', permissionGate('stock.warehouses.delete.approve'), async (_req, res) => {

  try {

    res.json({ requests: await listPendingWarehouseDeleteRequests() });

  } catch (err) {

    return handleError(err, res);

  }

});



router.post('/warehouses/:id/delete-requests', permissionGate('stock.warehouses.delete'), async (req, res) => {

  try {

    const request = await createWarehouseDeleteRequest(req.session.userId, req.params.id, req.body || {});

    await notifyWarehouseDeleteRequested(req.session.userId, request);

    res.status(201).json({ request });

  } catch (err) {

    return handleError(err, res);

  }

});



router.get('/warehouses/:id/subcategories', permissionGate('stock.warehouses.view'), async (req, res) => {

  try {

    res.json({ subcategories: await listWarehouseSubcategories(req.params.id) });

  } catch (err) {

    return handleError(err, res);

  }

});



router.put('/warehouses/:id/subcategories/order', permissionGate('stock.warehouses.edit'), async (req, res) => {

  try {

    const subcategories = await reorderWarehouseSubcategories(req.params.id, req.body?.ids);

    res.json({ subcategories });

  } catch (err) {

    return handleError(err, res);

  }

});



router.post('/warehouses/:id/subcategories', permissionGate('stock.warehouses.create'), async (req, res) => {

  try {

    const subcategory = await createWarehouseSubcategory(req.params.id, req.body || {});

    res.status(201).json({ subcategory });

  } catch (err) {

    return handleError(err, res);

  }

});



router.patch('/warehouses/:id/subcategories/:subCategoryId', permissionGate('stock.warehouses.edit'), async (req, res) => {

  try {

    const subcategory = await updateWarehouseSubcategory(req.params.id, req.params.subCategoryId, req.body || {});

    res.json({ subcategory });

  } catch (err) {

    return handleError(err, res);

  }

});



router.post('/warehouses/:id/subcategories/:subCategoryId/delete-requests', permissionGate('stock.warehouses.delete'), async (req, res) => {

  try {

    const request = await createSubwarehouseDeleteRequest(req.session.userId, req.params.id, req.params.subCategoryId, req.body || {});

    await notifyWarehouseDeleteRequested(req.session.userId, request);

    res.status(201).json({ request });

  } catch (err) {

    return handleError(err, res);

  }

});



router.post('/warehouse-delete-requests/:requestId/approve', permissionGate('stock.warehouses.delete.approve'), async (req, res) => {

  try {

    const request = await approveWarehouseDeleteRequest(req.session.userId, req.params.requestId);

    res.json({ request });

  } catch (err) {

    return handleError(err, res);

  }

});



router.get('/units', permissionGate('stock.units.view'), async (_req, res) => {

  try {

    res.json({ units: await listUnits() });

  } catch (err) {

    return handleError(err, res);

  }

});



router.post('/units', permissionGate('stock.units.create'), async (req, res) => {

  try {

    const unit = await createUnit(req.body || {});

    res.status(201).json({ unit });

  } catch (err) {

    return handleError(err, res);

  }

});



router.patch('/units/:id', permissionGate('stock.units.edit'), async (req, res) => {

  try {

    const unit = await updateUnit(req.params.id, req.body || {});

    res.json({ unit });

  } catch (err) {

    return handleError(err, res);

  }

});



router.get('/receipts/summary', permissionGate(['stock.receipts.view', 'module.stock'], 'all'), async (_req, res) => {

  const summary = await getReceiptsSummary();

  res.json(summary);

});



router.get('/receipts', permissionGate(['stock.receipts.view', 'module.stock'], 'all'), async (req, res) => {

  const data = await listReceiptOrders(req.query || {});

  res.json(data);

});

router.get('/receipts/:id', permissionGate(['stock.receipts.view', 'module.stock'], 'all'), async (req, res) => {
  const order = await getReceiptOrderDetail(Number(req.params.id), req.session.userId);
  if (!order) return res.status(404).json({ error: 'NOT_FOUND', message: 'Sipariş bulunamadı' });
  res.json({ order });
});

router.post('/receipts/:id/accept', permissionGate(['stock.receipts.create', 'module.stock'], 'all'), async (req, res) => {
  try {
    const idempotencyKey = parseIdempotencyKey(req.get('Idempotency-Key'));
    const result = await acceptPurchaseReceipt(req.session.userId, Number(req.params.id), req.body || {}, idempotencyKey);
    const order = await getReceiptOrderDetail(Number(req.params.id), req.session.userId);
    res.status(201).json({ ...result, order });
  } catch (err) {
    if (err instanceof StockError) {
      return res.status(err.status).json({ error: err.code, message: err.message });
    }
    console.error(err);
    return res.status(500).json({ error: 'INTERNAL', message: err.message || 'Sunucu hatası' });
  }
});



router.get('/control/import-template', permissionGate(['stock.control.import', 'module.stock'], 'all'), async (req, res) => {

  try {

    const format = String(req.query.format || 'xlsx').toLowerCase();

    if (format === 'csv') {

      const csv = await buildImportTemplateCsv(req.session.userId);

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');

      res.setHeader('Content-Disposition', 'attachment; filename="urun-import-sablonu.csv"');

      return res.send(csv);

    }

    const buffer = await buildImportTemplateXlsx(req.session.userId);

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');

    res.setHeader('Content-Disposition', 'attachment; filename="urun-import-sablonu.xlsx"');

    res.send(buffer);

  } catch (err) {

    return handleError(err, res);

  }

});



router.get('/control/summary', permissionGate(['stock.control.view', 'module.stock'], 'all'), async (req, res) => {

  const canViewCost = await userCanViewCost(req.session.userId);

  const summary = await getControlSummary(req.session.userId, canViewCost);

  res.json(summary);

});



router.get('/control/suggest-products', permissionGate(['stock.control.view', 'module.stock'], 'all'), async (req, res) => {

  const data = await suggestProducts(req.session.userId, req.query?.q);

  res.json(data);

});



router.get('/control/critical', permissionGate(['stock.control.view', 'module.stock'], 'all'), async (req, res) => {

  const canViewCost = await userCanViewCost(req.session.userId);

  const data = await listCriticalItems(req.session.userId, canViewCost, req.query || {});

  res.json(data);

});



router.get('/control/print-data', permissionGate(['stock.control.print', 'module.stock'], 'all'), async (req, res) => {

  const canViewCost = await userCanViewCost(req.session.userId);

  const data = await getPrintData(req.session.userId, canViewCost, req.query || {});

  res.json(data);

});



router.get('/control', permissionGate(['stock.control.view', 'module.stock'], 'all'), async (req, res) => {

  const canViewCost = await userCanViewCost(req.session.userId);

  const data = await listControlItems(req.session.userId, canViewCost, req.query || {});

  res.json(data);

});



router.get('/movements', permissionGate('stock.movements.view'), async (req, res) => {

  try {

    const movements = await listMovements(req.session.userId, { limit: req.query.limit });

    res.json({ movements });

  } catch (err) {

    return handleError(err, res);

  }

});



router.get('/out/purchased', permissionGate('stock.out.view'), async (req, res) => {

  try {

    const purchased = await getProjectPurchasedQty(req.session.userId, req.query || {});

    res.json(purchased);

  } catch (err) {

    return handleError(err, res);

  }

});



router.post('/out', permissionGate('stock.out.create'), async (req, res) => {

  try {

    const idempotencyKey = parseIdempotencyKey(req.get('Idempotency-Key'));

    const result = await createStockOut(req.session.userId, req.body || {}, idempotencyKey);

    res.status(201).json(result.payload);

  } catch (err) {

    return handleError(err, res);

  }

});

router.get('/out/returnable', permissionGate('stock.out.view'), async (req, res) => {
  try {
    const canViewCost = await userCanViewCost(req.session.userId);
    const data = await listReturnableIssues(req.session.userId, {
      projectId: req.query.projectId || null,
      status: req.query.status === 'all' ? 'all' : 'open',
      limit: req.query.limit
    }, canViewCost);
    res.json(data);
  } catch (err) {
    return sendStockError(err, res);
  }
});

router.post('/receipts/goods/:receiptId/cancel', permissionGate(['stock.receipts.view', 'stock.receipts.cancel'], 'all'), async (req, res) => {
  try {
    const result = await cancelGoodsReceipt(req.session.userId, Number(req.params.receiptId), req.body || {}, req.get('Idempotency-Key'));
    res.status(201).json({ ...result.payload, replayed: result.replayed || undefined });
  } catch (err) {
    return sendStockError(err, res);
  }
});

router.post('/receipts/:orderId/lines/:lineId/close', permissionGate(['stock.receipts.view', 'stock.receipts.close'], 'all'), async (req, res) => {
  try {
    const result = await closeOrderLineRemainder(req.session.userId, Number(req.params.orderId), Number(req.params.lineId), req.body || {});
    res.json(result);
  } catch (err) {
    return sendStockError(err, res);
  }
});

router.post('/out/returns', permissionGate(['stock.out.view', 'stock.out.return'], 'all'), async (req, res) => {
  try {
    const result = await createIssueReturn(req.session.userId, req.body || {}, req.get('Idempotency-Key'));
    res.status(201).json(result.payload);
  } catch (err) {
    if (err instanceof StockError) {
      return res.status(err.status).json({ error: err.code, message: err.message });
    }
    console.error(err);
    return res.status(500).json({ error: 'INTERNAL', message: 'Sunucu hatası' });
  }
});



router.get('/meta/projects', permissionGate('stock.out.view'), async (_req, res) => {

  try {

    const projects = await listProjects({ status: 'active' });

    res.json({

      projects: projects.map((project) => ({

        id: project.id,

        projectCode: project.projectCode,

        projectName: project.projectName

      }))

    });

  } catch (err) {

    return handleError(err, res);

  }

});



router.use([

  '/categories',

  '/categories/:id',

  '/balances',

  '/manual-requests',

  '/manual-requests/:id/approve',

  '/manual-requests/:id/post',

  '/receipts/manual-in',

  '/meta/units'

], scopeLocked);



module.exports = router;

