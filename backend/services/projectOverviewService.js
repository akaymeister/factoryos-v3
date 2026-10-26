'use strict';

const { query } = require('../config/db');
const { ProjectError, getProjectById } = require('./projectService');
const { resolveMoneySettings } = require('./moneyService');
const { getTopbarFxRate } = require('./fxRateService');
const { sumMoney } = require('./projectFx');
const { loadContractBases, asNumber } = require('./contractBase');
const { projectSupply } = require('./projectSupplyService');
const { projectLabor } = require('./projectLaborService');
const { expenseSummary } = require('./projectExpenseService');

function bucket(rows, currencyKey, amountKey) {
  const map = new Map();
  for (const row of rows) {
    const currency = row[currencyKey];
    if (!currency) continue;
    map.set(currency, (map.get(currency) || 0) + Number(row[amountKey] || 0));
  }
  return [...map.entries()].map(([currency, amount]) => ({ currency, amount: sumMoney([amount]) }));
}

async function projectOverview(projectId, flags) {
  const project = await getProjectById(projectId);
  if (!project) throw new ProjectError('NOT_FOUND', 'Proje bulunamadı', 404);
  const money = await resolveMoneySettings();
  const lines = await loadContractBases({ projectIds: [Number(projectId)] });
  const spots = await query(
    `SELECT amount_reporting_spot FROM project_receipts WHERE project_id = :projectId`,
    { projectId }
  );
  const supply = flags.canViewSupply ? await projectSupply(projectId, flags) : {};
  const labor = flags.canViewLabor ? await projectLabor(projectId) : {};
  const expenses = flags.canViewExpenses ? (await expenseSummary([Number(projectId)])).get(Number(projectId)) : null;
  const contractsOn = Boolean(flags.canViewContracts);
  const paymentsOn = Boolean(flags.canViewPayments);
  const supplyOn = Boolean(flags.canViewSupply);
  const laborOn = Boolean(flags.canViewLabor);
  const expensesOn = Boolean(flags.canViewExpenses);
  const top = await getTopbarFxRate().catch(() => null);

  const remainRows = lines.map((row) => ({
    currency: row.currency,
    amount: asNumber(row.remaining),
    reporting: asNumber(row.remainingReporting)
  }));
  const contractRows = lines.map((row) => ({
    currency: row.currency,
    amount: asNumber(row.base)
  }));

  return {
    project,
    localCurrency: money.localCurrencyCode,
    reportingCurrency: money.reportingCurrencyCode,
    todayRate: top && top.rate != null ? Number(top.rate) : null,
    visible: { contracts: contractsOn, payments: paymentsOn, supply: supplyOn, labor: laborOn, expenses: expensesOn },
    contractTotalReporting: contractsOn ? sumMoney(lines.map((row) => asNumber(row.baseReporting))) : null,
    contractByCurrency: contractsOn ? bucket(contractRows, 'currency', 'amount') : [],
    collectionContractRateReporting: paymentsOn ? sumMoney(lines.map((row) => asNumber(row.collectedReporting))) : null,
    collectionSpotReporting: paymentsOn ? sumMoney(spots.map((row) => row.amount_reporting_spot)) : null,
    remainingReporting: paymentsOn ? sumMoney(remainRows.map((row) => row.reporting)) : null,
    remainingByCurrency: paymentsOn ? bucket(remainRows, 'currency', 'amount') : [],
    purchaseReporting: supplyOn ? supply.purchaseTotalReporting : null,
    purchaseLocal: supplyOn ? supply.purchaseTotalLocal : null,
    purchaseUnpricedLines: supplyOn ? supply.purchaseUnpricedLines : 0,
    consumptionReporting: supplyOn ? supply.consumptionTotalReporting : null,
    consumptionKnownReporting: supplyOn ? supply.consumptionKnownReporting : null,
    consumptionLocal: supplyOn ? supply.consumptionTotalLocal : null,
    consumptionUncosted: supplyOn ? supply.consumptionUncosted : 0,
    laborConfirmedReporting: laborOn ? labor.confirmedReporting : null,
    laborEstimatedReporting: laborOn ? labor.estimatedReporting : null,
    laborCurrency: labor.reportingCurrency || money.reportingCurrencyCode,
    directExpenseReporting: expensesOn ? expenses.directReporting : null,
    allocatedExpenseReporting: expensesOn ? expenses.allocatedReporting : null,
    generalExpenseReporting: expensesOn ? expenses.totalReporting : null,
    generalExpenseIncomplete: expensesOn ? expenses.incompleteCount > 0 : null
  };
}

module.exports = { projectOverview };
