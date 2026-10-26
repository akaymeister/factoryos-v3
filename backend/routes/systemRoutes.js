'use strict';

const express = require('express');
const { requireAuth } = require('../middleware/requireAuth');
const { permissionGate } = require('../middleware/permissionGate');
const {
  listCountries,
  listCurrencies,
  resolveMoneySettings,
  updateMoneySettings
} = require('../services/moneyService');
const { getDashboardFxRates, getTopbarFxRate, setManualTopbarRate } = require('../services/fxRateService');

const router = express.Router();

const moneyViewPerm = ['system.money.view', 'admin.settings.view'];

router.get('/countries', requireAuth, permissionGate(moneyViewPerm), async (_req, res) => {
  try {
    const countries = await listCountries();
    res.json({ countries });
  } catch (err) {
    res.status(500).json({ error: 'COUNTRIES_ERROR', message: err.message });
  }
});

router.get('/currencies', requireAuth, permissionGate(moneyViewPerm), async (_req, res) => {
  try {
    const currencies = await listCurrencies();
    res.json({ currencies });
  } catch (err) {
    res.status(500).json({ error: 'CURRENCIES_ERROR', message: err.message });
  }
});

router.get('/money-settings', requireAuth, permissionGate(moneyViewPerm), async (_req, res) => {
  try {
    const settings = await resolveMoneySettings();
    res.json({
      companyCountryCode: settings.companyCountryCode,
      localCurrencyCode: settings.localCurrencyCode,
      reportingCurrencyCode: settings.reportingCurrencyCode,
      storageDecimals: settings.storageDecimals,
      countries: settings.countries,
      currencies: settings.currencies
    });
  } catch (err) {
    res.status(500).json({ error: 'MONEY_SETTINGS_ERROR', message: err.message });
  }
});

router.patch('/money-settings', requireAuth, permissionGate('system.money.manage'), async (req, res) => {
  try {
    const result = await updateMoneySettings(
      req.session.userId,
      req.body,
      req.ip || req.socket?.remoteAddress || null
    );
    res.json(result);
  } catch (err) {
    if (err.code === 'REASON_REQUIRED') {
      return res.status(400).json({ error: 'REASON_REQUIRED', message: err.message });
    }
    if (err.code === 'VALIDATION_ERROR') {
      return res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: err.message,
        field: err.field || null
      });
    }
    res.status(500).json({ error: 'MONEY_SETTINGS_UPDATE_ERROR', message: err.message });
  }
});

router.get('/fx-dashboard', requireAuth, permissionGate(['core.home.view', 'system.money.view']), async (req, res) => {
  try {
    const data = await getDashboardFxRates({
      refresh: req.query.refresh === '1',
      userId: req.session.userId
    });
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: 'FX_DASHBOARD_ERROR', message: err.message });
  }
});

router.post('/fx-topbar', requireAuth, permissionGate('system.money.manage'), async (req, res) => {
  try {
    const data = await setManualTopbarRate(req.session.userId, req.body?.rate);
    res.json(data);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.code || 'FX_MANUAL_ERROR', message: err.message });
  }
});

router.get('/fx-topbar', requireAuth, async (req, res) => {
  try {
    const data = await getTopbarFxRate({
      refresh: req.query.refresh === '1',
      userId: req.session.userId
    });
    res.json(data);
  } catch {
    res.status(200).json({
      baseCurrency: 'USD',
      localCurrency: null,
      rate: null,
      label: 'Kur alınamadı',
      source: null,
      fetchedAt: null,
      cached: false,
      error: 'FX_UNAVAILABLE',
      informationalOnly: true
    });
  }
});

module.exports = router;
