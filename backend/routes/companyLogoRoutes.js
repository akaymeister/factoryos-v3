'use strict';

const express = require('express');
const { requireAuth } = require('../middleware/requireAuth');
const { permissionGate } = require('../middleware/permissionGate');
const {
  uploadCompanyLogo,
  CompanySettingsError,
  MAX_LOGO_BYTES
} = require('../services/companySettingsService');

const router = express.Router();

const rawLogoParser = express.raw({
  limit: MAX_LOGO_BYTES,
  type: ['image/png', 'image/jpeg', 'image/webp']
});

router.post(
  '/',
  requireAuth,
  permissionGate('admin.settings.manage'),
  rawLogoParser,
  async (req, res) => {
    try {
      const contentType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (!contentType || !['image/png', 'image/jpeg', 'image/webp'].includes(contentType)) {
        return res.status(400).json({
          error: 'VALIDATION',
          message: 'Logo formatı geçersiz. Desteklenen: png, jpg, webp'
        });
      }
      const buffer = req.body;
      if (!buffer || !Buffer.isBuffer(buffer) || buffer.length === 0) {
        return res.status(400).json({ error: 'VALIDATION', message: 'Logo dosyası boş' });
      }
      const settings = await uploadCompanyLogo(
        req.session.userId,
        buffer,
        contentType,
        req.ip || req.socket?.remoteAddress || null
      );
      res.json({ settings });
    } catch (err) {
      if (err instanceof CompanySettingsError) {
        return res.status(err.status).json({ error: err.code, message: err.message });
      }
      throw err;
    }
  }
);

module.exports = router;
