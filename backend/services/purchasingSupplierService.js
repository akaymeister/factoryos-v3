'use strict';

const { query } = require('../config/db');
const { PurchasingError } = require('./purchasingCommon');
const companies = require('./companyService');
const { FinanceError } = require('./financeService');

function mapSupplier(row) {
  const legacy = row.legacy_supplier_code || null;
  return {
    id: Number(row.id),
    supplierCode: row.party_code,
    legacySupplierCode: legacy,
    supplierName: row.name,
    companyId: Number(row.company_id),
    contactName: row.contact_name || null,
    phone: row.phone || null,
    email: row.email || null,
    isActive: Boolean(row.is_active)
  };
}

function asPurchasingError(err) {
  if (err instanceof FinanceError) return new PurchasingError(err.code, err.message, err.status || 400);
  return err;
}

async function listSuppliers({ activeOnly = true } = {}) {
  const rows = await query(
    `SELECT p.id AS company_id, p.party_code, p.name, p.contact_name, p.phone, p.email, p.is_active,
            s.id, s.supplier_code AS legacy_supplier_code
     FROM finance_parties p
     INNER JOIN finance_party_supplier_links l ON l.party_id = p.id
     INNER JOIN purchase_suppliers s ON s.id = l.purchase_supplier_id
     WHERE p.is_supplier = 1
       AND (:activeOnly = 0 OR p.is_active = 1)
     ORDER BY p.name, p.party_code, s.supplier_code`,
    { activeOnly: activeOnly ? 1 : 0 }
  );
  return { suppliers: rows.map(mapSupplier) };
}

async function createSupplier(userId, body = {}) {
  try {
    const company = await companies.createCompany(userId, {
      name: body.supplierName || body.name,
      isSupplier: true,
      isCustomer: Boolean(body.isCustomer),
      countryCode: body.countryCode,
      taxIdType: body.taxIdType,
      taxId: body.taxId,
      contactName: body.contactName,
      phone: body.phone,
      email: body.email,
      defaultTermDays: body.defaultTermDays,
      description: body.description
    });
    return {
      id: company.purchaseSupplierId,
      supplierCode: company.code,
      legacySupplierCode: company.legacySupplierCode,
      supplierName: company.name,
      companyId: company.id,
      contactName: company.contactName,
      phone: company.phone,
      email: company.email,
      isActive: company.isActive
    };
  } catch (err) {
    throw asPurchasingError(err);
  }
}

module.exports = { listSuppliers, createSupplier };
