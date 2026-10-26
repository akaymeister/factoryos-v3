'use strict';

const express = require('express');
const { getPublicConfig } = require('../services/configService');

const router = express.Router();

router.get('/config', async (_req, res) => {
  try {
    const config = await getPublicConfig();
    res.json(config);
  } catch (err) {
    res.status(500).json({ error: 'CONFIG_ERROR', message: err.message });
  }
});

router.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'factoryos-v3', gate: 1 });
});

module.exports = router;
