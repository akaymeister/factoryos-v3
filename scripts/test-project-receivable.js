'use strict';

const {
  lockAmounts,
  contractRateAllocation,
  lineRemaining,
  sumMoney
} = require('../backend/services/projectFx');
const { laborShare } = require('../backend/services/projectLaborMath');

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

const line = lockAmounts({
  amount: 11800000,
  currency: 'UZS',
  localCurrency: 'UZS',
  reportingCurrency: 'USD',
  fxLocalPerReporting: 11800
});
assert(line.amountLocal === 11800000, 'local locked');
assert(line.amountReporting === 1000, 'reporting = local / rate');

const historical = lockAmounts({
  amount: 11800000,
  currency: 'UZS',
  localCurrency: 'UZS',
  reportingCurrency: 'USD',
  fxLocalPerReporting: 11800
});
const later = lockAmounts({
  amount: 11800000,
  currency: 'UZS',
  localCurrency: 'UZS',
  reportingCurrency: 'USD',
  fxLocalPerReporting: 12000
});
assert(historical.amountReporting === 1000, 'stored contract rate');
assert(later.amountReporting !== historical.amountReporting, 'a new rate is a new calculation');
assert(historical.amountReporting === 1000, 'the first locked amount stays 1000');

const fullLocal = contractRateAllocation(11800000, 11800000, 0, 0, 11800000);
const fullReport = contractRateAllocation(11800000, 1000, 0, 0, 11800000);
const remain = lineRemaining(11800000, 11800000, 1000, 11800000, fullLocal, fullReport);
assert(remain.currency === 0, 'full collection clears line currency');
assert(remain.local === 0, 'full collection clears local');
assert(remain.reporting === 0, 'full collection clears reporting');

const spot = lockAmounts({
  amount: 1000,
  currency: 'USD',
  localCurrency: 'UZS',
  reportingCurrency: 'USD',
  fxLocalPerReporting: 12000
});
assert(spot.amountReporting === 1000, 'spot reporting');
assert(spot.amountLocal === 12000000, 'spot local uses collection rate');
const remainAfterSpot = lineRemaining(11800000, 11800000, 1000, 11800000, fullLocal, fullReport);
assert(remainAfterSpot.reporting === 0, 'collection-date rate does not reopen the receivable');

const over = contractRateAllocation(1000, 1000, 0, 0, 1500);
const overRemain = lineRemaining(1000, 1000, 100, 1500, over, contractRateAllocation(1000, 100, 0, 0, 1500));
assert(overRemain.currency < 0, 'over-collection is negative');

const usd = lockAmounts({
  amount: 10,
  currency: 'USD',
  localCurrency: 'UZS',
  reportingCurrency: 'USD',
  fxLocalPerReporting: 11800
});
const uzs = lockAmounts({
  amount: 11800,
  currency: 'UZS',
  localCurrency: 'UZS',
  reportingCurrency: 'USD',
  fxLocalPerReporting: 11800
});
assert(usd.currency !== uzs.currency, 'currencies stay separate');
assert(sumMoney([usd.amountReporting, uzs.amountReporting]) === 11, 'only locked reporting amounts are added');

const eur = lockAmounts({
  amount: 10,
  currency: 'EUR',
  localCurrency: 'UZS',
  reportingCurrency: 'USD',
  fxLocalPerReporting: 11800,
  pair: { base: 'EUR', quote: 'USD', rate: 1.1 }
});
assert(eur.pair.base === 'EUR' && eur.pair.quote === 'USD', 'pair is stored');
assert(eur.amountReporting === 11, 'EUR uses the stored pair, not the top bar');
assert(eur.amountLocal === 129800, 'local = reporting * company rate');

let pairMissing = false;
try {
  lockAmounts({
    amount: 10,
    currency: 'EUR',
    localCurrency: 'UZS',
    reportingCurrency: 'USD',
    fxLocalPerReporting: 11800
  });
} catch (err) {
  pairMissing = err.code === 'FX_PAIR_REQUIRED';
}
assert(pairMissing, 'third currency without a pair is rejected');

const zero = laborShare(500, 8, 0);
assert(zero.share === 0 && zero.reason === 'zero_basis', 'zero basis is not allocated');
const part = laborShare(1000, 2, 8);
assert(part.share === 250, 'normal hours ratio');
const none = laborShare(1000, 0, 8);
assert(none.share === 0 && none.reason === 'zero_project_hours', 'project-less hours take no share');

console.log('OK project receivable rules');
