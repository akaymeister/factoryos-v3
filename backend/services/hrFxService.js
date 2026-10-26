'use strict';

const { resolveMoneySettings } = require('./moneyService');
const { roundSystemFx } = require('./hrWageEngine');
const { getTopbarFxRate } = require('./fxRateService');

const MISSING = 'Üst barda geçerli kur yok. Kur simgesinden girilmeden tutar üretilmez.';

/**
 * Para birimleri admin ayarından gelir.
 * Kur, üst bardaki kurdur: 1 USD = X yerel. Ayrı bir İK kuru yoktur.
 */
async function resolveHrReportingRate() {
  const money = await resolveMoneySettings();
  const local = money.localCurrencyCode || null;
  const reporting = money.reportingCurrencyCode || null;
  if (!local || !reporting) {
    return { error: 'HR_CURRENCY_SETTINGS_MISSING', local, reporting, message: 'Para birimi ayarı yok. Tutar üretilmedi.' };
  }
  if (local === reporting) {
    return {
      local,
      reporting,
      rate: 1,
      source: 'same_currency',
      sameCurrency: true
    };
  }
  if (reporting !== 'USD') {
    return {
      error: 'HR_FX_DIRECTION',
      local,
      reporting,
      message: 'Üst bar kuru 1 USD karşılığıdır. Rapor para birimi USD olmadığı için tutar üretilmedi.'
    };
  }
  const top = await getTopbarFxRate();
  const rate = top && top.localCurrency === local ? roundSystemFx(top.rate) : null;
  if (rate == null) {
    return {
      error: 'HR_SYSTEM_FX_MISSING',
      local,
      reporting,
      message: MISSING
    };
  }
  return {
    local,
    reporting,
    rate,
    source: top.source === 'manual' ? 'topbar_manual' : 'topbar',
    sameCurrency: false,
    direction: 'reporting_to_local'
  };
}

module.exports = { resolveHrReportingRate };
