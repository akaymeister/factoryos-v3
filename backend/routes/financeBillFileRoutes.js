'use strict';

const express = require('express');
const { requireAuth } = require('../middleware/requireAuth');
const { permissionGate } = require('../middleware/permissionGate');
const { moduleRegistryGuard } = require('../middleware/moduleRegistryGuard');
const fin = require('../services/financeService');
const { FinanceError } = fin;
const payables = require('../services/financePayablesService');

const router = express.Router();
const rawFile = express.raw({ limit: '10mb', type: () => true });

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

function sendError(err, res) {
  const safe = fin.asSchemaError(err);
  if (safe) return res.status(safe.status).json({ error: safe.code, message: safe.message });
  if (err instanceof FinanceError) {
    return res.status(err.status).json({ error: err.code, message: err.message });
  }
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'FILE_TOO_LARGE', message: 'Belge en fazla 10 MB olabilir.' });
  }
  throw err;
}

function decodeHeader(value) {
  try {
    return decodeURIComponent(String(value || ''));
  } catch {
    return String(value || '');
  }
}

router.post('/:billId', permissionGate('finance.bills.manage'), rawFile, async (req, res) => {
  try {
    const file = await payables.saveBillFile(req.session.userId, req.params.billId, {
      fileName: decodeHeader(req.get('x-file-name')),
      mimeType: String(req.get('content-type') || '').split(';')[0].trim(),
      buffer: req.body
    });
    res.status(201).json({ file });
  } catch (err) {
    sendError(err, res);
  }
});

router.get('/:fileId', permissionGate(['finance.bills.view', 'finance.bills.manage'], 'any'), async (req, res) => {
  try {
    const file = await payables.readBillFile(req.params.fileId);
    res.set('Content-Type', file.mimeType);
    res.set('Content-Disposition', `inline; filename="${encodeURIComponent(file.fileName)}"`);
    res.send(file.buffer);
  } catch (err) {
    sendError(err, res);
  }
});

module.exports = router;
