'use strict';

const express = require('express');
const { requireAuth } = require('../middleware/requireAuth');
const { permissionGate } = require('../middleware/permissionGate');
const { moduleRegistryGuard } = require('../middleware/moduleRegistryGuard');
const { savePhoto, removePhoto, HrError } = require('../services/hrEmployeeService');

const router = express.Router();
const rawPhoto = express.raw({
  limit: '2mb',
  type: ['image/png', 'image/jpeg', 'image/webp']
});

router.use(requireAuth);
router.use(moduleRegistryGuard('hr'));

router.post('/:id', permissionGate('hr.employees.manage'), rawPhoto, async (req, res) => {
  try {
    const contentType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(contentType)) {
      return res.status(400).json({ error: 'VALIDATION', message: 'Fotoğraf png, jpg veya webp olmalıdır.' });
    }
    const saved = await savePhoto(req.params.id, req.body, contentType);
    res.json(saved);
  } catch (err) {
    if (err instanceof HrError) return res.status(err.status).json({ error: err.code, message: err.message });
    throw err;
  }
});

router.delete('/:id', permissionGate('hr.employees.manage'), async (req, res) => {
  try {
    res.json(await removePhoto(req.params.id));
  } catch (err) {
    if (err instanceof HrError) return res.status(err.status).json({ error: err.code, message: err.message });
    throw err;
  }
});

module.exports = router;
