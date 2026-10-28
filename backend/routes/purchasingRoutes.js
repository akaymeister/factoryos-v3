'use strict';

const express = require('express');
const { requireAuth } = require('../middleware/requireAuth');
const { permissionGate, gateUser } = require('../middleware/permissionGate');
const { moduleRegistryGuard } = require('../middleware/moduleRegistryGuard');
const { PurchasingError, userCanViewPurchasingCost } = require('../services/purchasingCommon');
const { getHub } = require('../services/purchasingHubService');
const {
  listRequests,
  getRequestById,
  createRequest,
  updateRequest,
  submitRequest,
  approveRequest,
  rejectRequest,
  sendRevision,
  cancelLine,
  reviseLineQty
} = require('../services/purchasingRequestService');
const {
  listOrders,
  getOrderById,
  updateOrder,
  completeOrder,
  startOrderProcessing,
  cancelOrderLine,
  splitOrderLine
} = require('../services/purchasingOrderService');
const { listSuppliers, createSupplier } = require('../services/purchasingSupplierService');
const {
  listAttachments,
  addAttachment,
  deleteAttachment
} = require('../services/purchasingAttachmentService');
const { listProductsForRequest, previewNextRequestNo } = require('../services/purchasingProductService');
const { listPaymentLines, settleLine } = require('../services/purchasePaymentService');
const { listPurchasingTargets } = require('../services/purchasingTargetService');
const { FiscalError } = require('../services/fiscalPeriodGuard');

const router = express.Router();

router.use(requireAuth);
router.use(moduleRegistryGuard('purchasing'));

function handleError(err, res) {
  if (err instanceof FiscalError) return res.status(err.status).json(err.body());
  if (err && err.status && err.code) {
    return res.status(err.status).json({ error: err.code, message: err.message });
  }
  console.error(err);
  return res.status(500).json({ error: 'INTERNAL', message: err.message || 'Sunucu hatası' });
}

router.get('/hub', permissionGate(['purchasing.hub.view', 'module.purchasing']), async (req, res) => {
  try {
    res.json(await getHub(req.session.userId));
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/next-request-code', permissionGate(['purchasing.requests.create', 'module.purchasing']), async (_req, res) => {
  try {
    res.json(await previewNextRequestNo());
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/targets', permissionGate(['module.purchasing', 'purchasing.requests.create'], 'all'), async (req, res) => {
  try {
    res.json(await listPurchasingTargets(req.session.userId));
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/products', permissionGate(['purchasing.requests.create', 'purchasing.requests.view', 'module.purchasing'], 'any'), async (req, res) => {
  try {
    res.json(await listProductsForRequest(req.query || {}));
  } catch (err) {
    return handleError(err, res);
  }
});

router.post('/line-attachment', permissionGate(['purchasing.requests.create', 'module.purchasing']), async (req, res) => {
  try {
    res.status(201).json(await uploadLineAttachmentFromBody(req.body || {}));
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/requests', permissionGate(['purchasing.requests.view', 'purchasing.requests.create', 'module.purchasing'], 'any'), async (req, res) => {
  try {
    res.json(await listRequests(req.session.userId, req.query));
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/requests/:id', permissionGate(['purchasing.requests.view', 'purchasing.requests.create', 'module.purchasing'], 'any'), async (req, res) => {
  try {
    res.json({ request: await getRequestById(Number(req.params.id), req.session.userId) });
  } catch (err) {
    return handleError(err, res);
  }
});

router.post('/requests', permissionGate(['purchasing.requests.create', 'module.purchasing']), async (req, res) => {
  try {
    const request = await createRequest(req.session.userId, req.body || {});
    res.status(201).json({ request });
  } catch (err) {
    return handleError(err, res);
  }
});

router.patch('/requests/:id', permissionGate(['purchasing.requests.create', 'module.purchasing']), async (req, res) => {
  try {
    const request = await updateRequest(req.session.userId, Number(req.params.id), req.body || {});
    res.json({ request });
  } catch (err) {
    return handleError(err, res);
  }
});

router.post('/requests/:id/submit', permissionGate(['purchasing.requests.create', 'module.purchasing']), async (req, res) => {
  try {
    const request = await submitRequest(req.session.userId, Number(req.params.id));
    res.json({ request });
  } catch (err) {
    return handleError(err, res);
  }
});

router.post('/requests/:id/approve', permissionGate(['purchasing.requests.approve', 'module.purchasing']), async (req, res) => {
  try {
    const result = await approveRequest(req.session.userId, Number(req.params.id));
    res.json(result);
  } catch (err) {
    return handleError(err, res);
  }
});

router.post('/requests/:id/reject', permissionGate(['purchasing.requests.approve', 'module.purchasing']), async (req, res) => {
  try {
    const request = await rejectRequest(req.session.userId, Number(req.params.id), req.body || {});
    res.json({ request });
  } catch (err) {
    return handleError(err, res);
  }
});

router.post('/requests/:id/revision', permissionGate(['purchasing.requests.approve', 'module.purchasing']), async (req, res) => {
  try {
    const request = await sendRevision(req.session.userId, Number(req.params.id), req.body || {});
    res.json({ request });
  } catch (err) {
    return handleError(err, res);
  }
});

router.post('/requests/:id/lines/:lineId/cancel', permissionGate(['purchasing.requests.approve', 'module.purchasing']), async (req, res) => {
  try {
    const request = await cancelLine(req.session.userId, Number(req.params.id), Number(req.params.lineId), req.body || {});
    res.json({ request });
  } catch (err) {
    return handleError(err, res);
  }
});

router.post('/requests/:id/lines/:lineId/revise-qty', permissionGate(['purchasing.requests.approve', 'module.purchasing']), async (req, res) => {
  try {
    const request = await reviseLineQty(req.session.userId, Number(req.params.id), Number(req.params.lineId), req.body || {});
    res.json({ request });
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/payments', permissionGate(['purchasing.orders.view', 'purchasing.payments.view'], 'any'), async (req, res) => {
  try {
    const orderId = req.query.orderId ? Number(req.query.orderId) : null;
    const data = await listPaymentLines({
      orderId: Number.isInteger(orderId) && orderId > 0 ? orderId : null
    });
    const canCost = await userCanViewPurchasingCost(req.session.userId);
    const canPay = await gateUser(req.session.userId, ['purchasing.payments.view', 'purchasing.payments.manage'], 'any');
    if (!canCost && !canPay) {
      data.lines = data.lines.map((line) => ({ ...line, unitPrice: null, amount: null, canSettle: false }));
      data.accounts = [];
    }
    res.json(data);
  } catch (err) {
    return handleError(err, res);
  }
});

router.post('/payments', permissionGate('purchasing.payments.manage'), async (req, res) => {
  try {
    res.status(201).json(await settleLine(req.session.userId, req.body || {}));
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/orders', permissionGate(['purchasing.orders.view', 'module.purchasing']), async (req, res) => {
  try {
    const canViewCost = await userCanViewPurchasingCost(req.session.userId);
    res.json(await listOrders(req.query, canViewCost));
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/orders/:id', permissionGate(['purchasing.orders.view', 'module.purchasing']), async (req, res) => {
  try {
    const canViewCost = await userCanViewPurchasingCost(req.session.userId);
    res.json({ order: await getOrderById(Number(req.params.id), canViewCost) });
  } catch (err) {
    return handleError(err, res);
  }
});

router.patch('/orders/:id', permissionGate(['purchasing.orders.process', 'module.purchasing']), async (req, res) => {
  try {
    const order = await updateOrder(req.session.userId, Number(req.params.id), req.body || {});
    const canViewCost = await userCanViewPurchasingCost(req.session.userId);
    res.json({ order: await getOrderById(order.id, canViewCost) });
  } catch (err) {
    return handleError(err, res);
  }
});

router.post('/orders/:id/start-processing', permissionGate(['purchasing.orders.process', 'module.purchasing']), async (req, res) => {
  try {
    const order = await startOrderProcessing(req.session.userId, Number(req.params.id));
    const canViewCost = await userCanViewPurchasingCost(req.session.userId);
    res.json({ order: await getOrderById(order.id, canViewCost) });
  } catch (err) {
    return handleError(err, res);
  }
});

router.post('/orders/:id/lines/:lineId/split', permissionGate(['purchasing.orders.process', 'module.purchasing']), async (req, res) => {
  try {
    const order = await splitOrderLine(req.session.userId, Number(req.params.id), Number(req.params.lineId), req.body || {});
    const canViewCost = await userCanViewPurchasingCost(req.session.userId);
    res.json({ order: await getOrderById(order.id, canViewCost) });
  } catch (err) {
    return handleError(err, res);
  }
});

router.post('/orders/:id/lines/:lineId/cancel', permissionGate(['purchasing.orders.process', 'module.purchasing']), async (req, res) => {
  try {
    const order = await cancelOrderLine(req.session.userId, Number(req.params.id), Number(req.params.lineId), req.body || {});
    const canViewCost = await userCanViewPurchasingCost(req.session.userId);
    res.json({ order: await getOrderById(order.id, canViewCost) });
  } catch (err) {
    return handleError(err, res);
  }
});

router.post('/orders/:id/complete', permissionGate(['purchasing.orders.process', 'module.purchasing']), async (req, res) => {
  try {
    const order = await completeOrder(req.session.userId, Number(req.params.id));
    const canViewCost = await userCanViewPurchasingCost(req.session.userId);
    res.json({ order: await getOrderById(order.id, canViewCost) });
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/suppliers', permissionGate(['purchasing.orders.view', 'purchasing.orders.process', 'module.purchasing', 'companies.view'], 'any'), async (req, res) => {
  try {
    res.json(await listSuppliers());
  } catch (err) {
    return handleError(err, res);
  }
});

router.post('/suppliers', permissionGate(['purchasing.orders.process', 'module.purchasing', 'companies.create'], 'any'), async (req, res) => {
  try {
    const body = req.body || {};
    if (body.isCustomer) {
      const allowed = await gateUser(req.session.userId, ['companies.roles.manage', 'finance.parties.manage', 'companies.create'], 'any');
      if (!allowed) {
        return res.status(403).json({
          error: 'ROLE_FORBIDDEN',
          message: 'Tedarikçiye müşteri rolü eklemek için rol yetkisi gerekir. İkinci firma açılmadı.'
        });
      }
    }
    const supplier = await createSupplier(req.session.userId, body);
    res.status(201).json({ supplier });
  } catch (err) {
    return handleError(err, res);
  }
});

router.get('/requests/:id/attachments', permissionGate(['purchasing.requests.view', 'purchasing.requests.create', 'module.purchasing'], 'any'), async (req, res) => {
  try {
    res.json(await listAttachments(Number(req.params.id)));
  } catch (err) {
    return handleError(err, res);
  }
});

router.post('/requests/:id/attachments', permissionGate(['purchasing.requests.create', 'module.purchasing']), async (req, res) => {
  try {
    const attachment = await addAttachment(req.session.userId, Number(req.params.id), req.body || {});
    res.status(201).json({ attachment });
  } catch (err) {
    return handleError(err, res);
  }
});

router.delete('/requests/:id/attachments/:attachmentId', permissionGate(['purchasing.requests.create', 'module.purchasing']), async (req, res) => {
  try {
    res.json(await deleteAttachment(req.session.userId, Number(req.params.id), Number(req.params.attachmentId)));
  } catch (err) {
    return handleError(err, res);
  }
});

module.exports = router;
