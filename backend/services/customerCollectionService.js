'use strict';

const { query } = require('../config/db');
const { ProjectError } = require('./projectService');
const { listContracts } = require('./projectContractService');

function mapCustomer(row) {
  return { id: Number(row.id), code: row.party_code, name: row.name };
}

async function listCollectionSources({ customerId = null, projectId = null } = {}) {
  const customers = await query(
    `SELECT id, party_code, name
     FROM finance_parties
     WHERE is_customer = 1 AND is_active = 1
     ORDER BY name, id`
  );
  const result = {
    customers: customers.map(mapCustomer),
    projects: [],
    contracts: []
  };
  if (customerId == null || customerId === '') return result;
  const cid = Number(customerId);
  if (!Number.isInteger(cid) || cid < 1) {
    throw new ProjectError('CUSTOMER_REQUIRED', 'Müşteri seçilmeli.', 400);
  }
  const party = await query(
    `SELECT id FROM finance_parties
     WHERE id = :id AND is_customer = 1 AND is_active = 1
     LIMIT 1`,
    { id: cid }
  );
  if (!party.length) throw new ProjectError('CUSTOMER_NOT_FOUND', 'Kayıtlı müşteri bulunamadı.', 404);
  const projects = await query(
    `SELECT id, project_code, project_name
     FROM projects
     WHERE customer_party_id = :id
       AND is_active = 1
       AND status <> 'archived'
       AND archived_at IS NULL
     ORDER BY project_name, id`,
    { id: cid }
  );
  result.projects = projects.map((row) => ({
    id: Number(row.id),
    code: row.project_code,
    name: row.project_name
  }));
  if (projectId == null || projectId === '') return result;
  const pid = Number(projectId);
  if (!result.projects.some((row) => row.id === pid)) {
    throw new ProjectError('PROJECT_CUSTOMER', 'Proje bu müşteriye ait değil.', 400);
  }
  const listed = await listContracts(pid);
  result.contracts = (listed.contracts || []).map((contract) => ({
    id: contract.id,
    contractNo: contract.contractNo,
    lines: (contract.lines || []).map((line) => ({
      id: line.id,
      name: line.name,
      currency: line.currency,
      amount: line.amount,
      amountReportingLocked: line.amountReportingLocked,
      closedAmount: line.closedAmount,
      allocatedReporting: line.allocatedReporting,
      remainingCurrency: line.remainingCurrency
    }))
  }));
  return result;
}

async function lockCollectionChain(conn, { customerId, projectId, contractId, lineId, accountId }) {
  const [parties] = await conn.query(
    `SELECT id FROM finance_parties
     WHERE id = ? AND is_customer = 1 AND is_active = 1
     FOR UPDATE`,
    [customerId]
  );
  if (!parties.length) throw new ProjectError('CUSTOMER_NOT_FOUND', 'Kayıtlı müşteri bulunamadı.', 404);
  const [projects] = await conn.query(
    `SELECT id, customer_party_id, project_code
     FROM projects
     WHERE id = ? AND is_active = 1 AND status <> 'archived' AND archived_at IS NULL
     FOR UPDATE`,
    [projectId]
  );
  if (!projects.length) throw new ProjectError('PROJECT_NOT_FOUND', 'Proje bulunamadı.', 404);
  if (Number(projects[0].customer_party_id) !== Number(customerId)) {
    throw new ProjectError('PROJECT_CUSTOMER', 'Proje bu müşteriye ait değil.', 400);
  }
  const [contracts] = await conn.query(
    'SELECT id, project_id FROM project_contracts WHERE id = ? FOR UPDATE',
    [contractId]
  );
  if (!contracts.length || Number(contracts[0].project_id) !== Number(projectId)) {
    throw new ProjectError('CONTRACT_PROJECT', 'Sözleşme bu projeye ait değil.', 400);
  }
  const [lines] = await conn.query(
    'SELECT id, contract_id FROM project_contract_lines WHERE id = ? FOR UPDATE',
    [lineId]
  );
  if (!lines.length || Number(lines[0].contract_id) !== Number(contractId)) {
    throw new ProjectError('LINE_CONTRACT', 'Bedel kalemi seçilen sözleşmeye ait değil.', 400);
  }
  const [accounts] = await conn.query(
    'SELECT * FROM finance_accounts WHERE id = ? FOR UPDATE',
    [accountId]
  );
  if (!accounts.length) throw new ProjectError('ACCOUNT_NOT_FOUND', 'Hesap bulunamadı.', 404);
  return { account: accounts[0], projectCode: projects[0].project_code };
}

module.exports = { listCollectionSources, lockCollectionChain };
