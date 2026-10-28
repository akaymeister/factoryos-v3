'use strict';

const { gateUser } = require('../middleware/permissionGate');

async function costFlags(userId) {
  return {
    canViewPurchaseCost: await gateUser(userId, ['purchasing.cost.view']),
    canViewStockCost: await gateUser(userId, ['stock.cost.view'])
  };
}

async function overviewFlags(userId) {
  return {
    ...(await costFlags(userId)),
    canViewContracts: await gateUser(userId, ['projects.contracts.view']),
    canViewPayments: await gateUser(userId, ['projects.payments.view']),
    canViewSupply: await gateUser(userId, ['projects.supply.view']),
    canViewLabor: await gateUser(userId, ['projects.labor.view']),
    canViewExpenses: await gateUser(userId, ['projects.expenses.view'])
  };
}

module.exports = { costFlags, overviewFlags };
