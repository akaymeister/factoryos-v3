'use strict';

const express = require('express');
const { requireAuth } = require('../middleware/requireAuth');
const { permissionGate } = require('../middleware/permissionGate');
const { moduleRegistryGuard } = require('../middleware/moduleRegistryGuard');
const { HrError } = require('../services/hrEmployeeService');
const docs = require('../services/hrDocumentService');

const router = express.Router();
const rawDocument = express.raw({ limit: docs.MAX_BYTES, type: () => true });

router.use(requireAuth);
router.use(moduleRegistryGuard('hr'));
router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  next();
});

function sendError(err, res) {
  if (err instanceof HrError) return res.status(err.status).json({ error: err.code, message: err.message });
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'DOC_TOO_LARGE', message: 'Belge en fazla 10 MB olabilir.' });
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

router.get('/employee/:employeeId', permissionGate('hr.employees.view'), async (req, res) => {
  try {
    res.json(await docs.listDocuments(req.params.employeeId));
  } catch (err) {
    sendError(err, res);
  }
});

router.post('/employee/:employeeId', permissionGate('hr.employees.manage'), rawDocument, async (req, res) => {
  try {
    const created = await docs.addDocument(req.params.employeeId, {
      buffer: Buffer.isBuffer(req.body) ? req.body : null,
      contentType: req.headers['content-type'],
      fileName: decodeHeader(req.headers['x-file-name']),
      documentName: decodeHeader(req.headers['x-document-name'])
    }, req.session.userId);
    res.status(201).json(created);
  } catch (err) {
    sendError(err, res);
  }
});

router.get('/:documentId/file', permissionGate('hr.employees.view'), async (req, res) => {
  try {
    const file = await docs.getDocumentFile(req.params.documentId);
    res.set('Content-Type', file.mimeType);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.fileName)}`);
    res.sendFile(file.path);
  } catch (err) {
    sendError(err, res);
  }
});

router.delete('/:documentId', permissionGate('hr.employees.manage'), async (req, res) => {
  try {
    res.json(await docs.deleteDocument(req.params.documentId));
  } catch (err) {
    sendError(err, res);
  }
});

router.use((err, _req, res, next) => {
  if (err && (err.type === 'entity.too.large' || err.status === 413)) {
    return res.status(413).json({ error: 'DOC_TOO_LARGE', message: 'Belge en fazla 10 MB olabilir.' });
  }
  return next(err);
});

module.exports = router;
