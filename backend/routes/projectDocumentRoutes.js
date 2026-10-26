'use strict';

const express = require('express');
const { requireAuth } = require('../middleware/requireAuth');
const { permissionGate } = require('../middleware/permissionGate');
const { moduleRegistryGuard } = require('../middleware/moduleRegistryGuard');
const { ProjectError } = require('../services/projectService');
const { saveContractFile, readContractFile, MAX_BYTES } = require('../services/projectContractService');
const { saveReceiptFile, readReceiptFile } = require('../services/projectReceiptService');
const quoteFiles = require('../services/projectQuoteService');

const router = express.Router();
const rawFile = express.raw({ limit: MAX_BYTES, type: () => true });

router.use(requireAuth);
router.use(moduleRegistryGuard('projects'));

function sendError(err, res) {
  if (err instanceof ProjectError) return res.status(err.status).json({ error: err.code, message: err.message });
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

router.post('/contracts/:id', permissionGate(['projects.view', 'projects.contracts.manage'], 'all'), rawFile, async (req, res) => {
  try {
    const file = await saveContractFile(req.params.id, {
      fileName: decodeHeader(req.get('x-file-name')),
      mimeType: req.get('content-type') || '',
      buffer: req.body,
      userId: req.session.userId
    });
    res.status(201).json({ file });
  } catch (err) {
    sendError(err, res);
  }
});

router.get('/contracts/:id', permissionGate(['projects.view', 'projects.contracts.view'], 'all'), async (req, res) => {
  try {
    const file = await readContractFile(req.params.id);
    res.set('Content-Type', file.mimeType);
    res.set('Content-Disposition', `inline; filename="${encodeURIComponent(file.fileName)}"`);
    res.send(file.buffer);
  } catch (err) {
    sendError(err, res);
  }
});

router.post('/receipts/:id', permissionGate(['projects.view', 'projects.payments.manage'], 'all'), rawFile, async (req, res) => {
  try {
    const file = await saveReceiptFile(req.params.id, {
      fileName: decodeHeader(req.get('x-file-name')),
      mimeType: req.get('content-type') || '',
      buffer: req.body,
      userId: req.session.userId
    });
    res.status(201).json({ file });
  } catch (err) {
    sendError(err, res);
  }
});

router.get('/receipts/:id', permissionGate(['projects.view', 'projects.payments.view'], 'all'), async (req, res) => {
  try {
    const file = await readReceiptFile(req.params.id);
    res.set('Content-Type', file.mimeType);
    res.set('Content-Disposition', `inline; filename="${encodeURIComponent(file.fileName)}"`);
    res.send(file.buffer);
  } catch (err) {
    sendError(err, res);
  }
});

router.post('/quote-revisions/:id', permissionGate(['projects.view', 'projects.quotes.manage'], 'all'), rawFile, async (req, res) => {
  try {
    const file = await quoteFiles.saveRevisionFile(req.params.id, {
      fileName: decodeHeader(req.get('x-file-name')),
      mimeType: req.get('content-type') || '',
      buffer: req.body,
      userId: req.session.userId
    });
    res.status(201).json({ file });
  } catch (err) {
    sendError(err, res);
  }
});

router.get('/quote-files/:id', permissionGate(['projects.view', 'projects.quotes.view'], 'all'), async (req, res) => {
  try {
    const file = await quoteFiles.readRevisionFile(req.params.id);
    res.set('Content-Type', file.mimeType);
    res.set('Content-Disposition', `inline; filename="${encodeURIComponent(file.fileName)}"`);
    res.send(file.buffer);
  } catch (err) {
    sendError(err, res);
  }
});

module.exports = router;
