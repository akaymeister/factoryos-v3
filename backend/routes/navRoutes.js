'use strict';

const express = require('express');
const { requireAuth } = require('../middleware/requireAuth');
const { gateUser } = require('../middleware/permissionGate');
const { buildNavForUser } = require('../services/adminRegistryService');

const router = express.Router();

router.get('/', requireAuth, async (req, res) => {
  try {
    const nav = await buildNavForUser(req.session.userId, gateUser);
    res.json(nav);
  } catch (err) {
    res.status(500).json({ error: 'NAV_ERROR', message: err.message });
  }
});

module.exports = router;
