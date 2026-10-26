'use strict';

/**
 * Ortak firma kaynağı finance_parties tablosudur.
 * Finans, satın alma ve projeler oluşturma, güncelleme ve aramayı buradan yapar.
 * Satın alma satırı purchase_suppliers kimliğinde kalır. Tedarikçi rolü,
 * aynı işlemde tek bir uyumluluk satırı ve finance_party_supplier_links bağlar.
 * Bu hizmet kasa, borç, alacak veya proje maliyeti yazmaz.
 * Aynı adlar birleştirilmez. Kimliksiz firma açılabilir.
 */

const { query } = require('../config/db');
const fin = require('./financeService');

const { FinanceError, internals } = fin;
const { financeTransaction, nextNumber, writeAudit, cleanText } = internals;
const TAX_TYPES = new Set(['tax_number', 'national_id', 'passport', 'other']);

let companySchemaReady = false;

function mapCompany(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    code: row.party_code,
    name: row.name,
    isCustomer: Boolean(row.is_customer),
    isSupplier: Boolean(row.is_supplier),
    isActive: Boolean(row.is_active),
    countryCode: row.country_code || null,
    taxIdType: row.tax_id_type || null,
    taxId: row.tax_id || null,
    contactName: row.contact_name || null,
    phone: row.phone || null,
    email: row.email || null,
    defaultTermDays: row.default_term_days != null ? Number(row.default_term_days) : null,
    description: row.description || null,
    createdBy: row.created_by ? Number(row.created_by) : null,
    createdAt: row.created_at,
    purchaseSupplierId: row.purchase_supplier_id ? Number(row.purchase_supplier_id) : null,
    legacySupplierCode: row.legacy_supplier_code || null
  };
}

async function assertCompanySchema() {
  if (companySchemaReady) return;
  await fin.assertFinanceSchema();
  const rows = await query(
    `SELECT
       (SELECT COUNT(*) FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'projects' AND COLUMN_NAME = 'customer_party_id') AS project_party,
       (SELECT COUNT(*) FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'company_match_decisions') AS decisions,
       (SELECT COUNT(*) FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'finance_supplier_bills' AND COLUMN_NAME = 'party_name_snapshot') AS bill_snapshot,
       (SELECT COUNT(*) FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'finance_work_areas') AS work_areas`
  );
  if (!Number(rows[0].project_party) || !Number(rows[0].decisions) || !Number(rows[0].bill_snapshot) || !Number(rows[0].work_areas)) {
    throw new FinanceError(
      'FINANCE_SCHEMA_PENDING',
      'Ortak firma kurulum adımı eksik. Komut: npm run db:migrate. Bu istek migration başlatmaz.',
      503
    );
  }
  companySchemaReady = true;
}

function identityOf(body) {
  const taxId = cleanText(body.taxId, 64);
  const taxIdType = cleanText(body.taxIdType, 32);
  const countryCode = cleanText(body.countryCode, 2);
  if (!taxId && !taxIdType) {
    return { countryCode: countryCode ? countryCode.toUpperCase() : null, taxIdType: null, taxId: null, normalized: null };
  }
  if (!taxId || !taxIdType || !countryCode || !TAX_TYPES.has(taxIdType)) {
    throw new FinanceError(
      'PARTY_IDENTITY',
      'Kimlik varsa ülke, kimlik türü ve numara birlikte verilir. Numarasız firma da açılabilir.'
    );
  }
  return {
    countryCode: countryCode.toUpperCase(),
    taxIdType,
    taxId,
    normalized: taxId.replace(/\s+/g, '').toUpperCase()
  };
}

function roleFlags(body) {
  const isCustomer = Boolean(body.isCustomer);
  const isSupplier = Boolean(body.isSupplier);
  if (!isCustomer && !isSupplier) {
    throw new FinanceError('PARTY_ROLE', 'Firma müşteri, tedarikçi veya her ikisi olmalıdır. İkinci bir kopya açılmaz.');
  }
  return { isCustomer, isSupplier };
}

function termOf(value, current) {
  if (value == null || value === '') return current === undefined ? null : current;
  const term = Number(value);
  if (!Number.isInteger(term) || term < 0 || term > 3650) {
    throw new FinanceError('PARTY_TERM', 'Vade günü 0 ile 3650 arasında olmalıdır.');
  }
  return term;
}

async function insertEvent(conn, partyId, userId, action, summary, metadata) {
  await conn.query(
    `INSERT INTO finance_party_events (party_id, action, summary, metadata, changed_by)
     VALUES (?,?,?,?,?)`,
    [partyId, action, summary, metadata ? JSON.stringify(metadata) : null, userId || null]
  );
  await writeAudit(conn, {
    userId,
    action,
    entityType: 'finance_party',
    entityId: partyId,
    summary
  });
}

async function recordDecision(conn, { subjectType, subjectId, decision, partyId, reason, userId }) {
  const cleanReason = cleanText(reason, 500);
  if (!cleanReason) {
    throw new FinanceError('MATCH_REASON', 'Eşleştirme gerekçesi zorunludur. İsim eşitliği tek başına gerekçe değildir.');
  }
  await conn.query(
    `INSERT INTO company_match_decisions
      (subject_type, subject_id, decision, party_id, reason, decided_by)
     VALUES (?,?,?,?,?,?)`,
    [subjectType, subjectId, decision, partyId || null, cleanReason, userId || null]
  );
}

async function loadCompany(conn, id) {
  const [rows] = await conn.query(
    `SELECT p.*, s.id AS purchase_supplier_id, s.supplier_code AS legacy_supplier_code
     FROM finance_parties p
     LEFT JOIN finance_party_supplier_links l ON l.id = (
       SELECT MIN(id) FROM finance_party_supplier_links WHERE party_id = p.id
     )
     LEFT JOIN purchase_suppliers s ON s.id = l.purchase_supplier_id
     WHERE p.id = ?`,
    [id]
  );
  return rows[0] || null;
}

async function ensureSupplierShadow(conn, party, userId) {
  const [links] = await conn.query(
    `SELECT l.purchase_supplier_id, s.supplier_code
     FROM finance_party_supplier_links l
     INNER JOIN purchase_suppliers s ON s.id = l.purchase_supplier_id
     WHERE l.party_id = ?
     ORDER BY l.id
     LIMIT 1`,
    [party.id]
  );
  if (links.length) return links[0];
  const [taken] = await conn.query(
    'SELECT id FROM purchase_suppliers WHERE supplier_code = ? LIMIT 1',
    [party.party_code]
  );
  if (taken.length) {
    throw new FinanceError(
      'COMPANY_CODE_CONFLICT',
      'Ortak firma kodu eski bir satın alma tedarikçi koduyla çakışıyor. Yeni kopya açılmadı. Eşleştirme ekranından bağlayın.',
      409
    );
  }
  const [inserted] = await conn.query(
    `INSERT INTO purchase_suppliers (supplier_code, supplier_name, contact_name, phone, email, is_active)
     VALUES (?,?,?,?,?,1)`,
    [party.party_code, party.name, party.contact_name, party.phone, party.email]
  );
  await conn.query(
    `INSERT INTO finance_party_supplier_links (party_id, purchase_supplier_id, reason, linked_by)
     VALUES (?,?,?,?)`,
    [party.id, inserted.insertId, 'Ortak firma kaydıyla aynı işlemde açıldı', userId || null]
  );
  return { purchase_supplier_id: inserted.insertId, supplier_code: party.party_code };
}

async function assertNoSupplierConflict(conn, purchaseSupplierId, partyId) {
  const [rows] = await conn.query(
    `SELECT DISTINCT b.party_id, b.document_no
     FROM purchase_orders o
     INNER JOIN goods_receipts gr ON gr.purchase_order_id = o.id
     INNER JOIN goods_receipt_items gri ON gri.goods_receipt_id = gr.id
     INNER JOIN finance_bill_matches m ON m.goods_receipt_item_id = gri.id AND m.released_at IS NULL
     INNER JOIN finance_supplier_bills b ON b.id = m.bill_id
     WHERE o.supplier_id = ?`,
    [purchaseSupplierId]
  );
  const foreign = rows.filter((row) => Number(row.party_id) !== Number(partyId));
  if (foreign.length) {
    throw new FinanceError(
      'MATCH_CONFLICT',
      `Bu tedarikçinin teslimatı ${foreign[0].document_no} belgesinde başka firmaya bağlı. Eşleştirme reddedildi. Firmalar birleştirilmedi.`,
      409
    );
  }
}

async function createCompany(userId, body) {
  await assertCompanySchema();
  const name = cleanText(body.name, 255);
  if (!name) throw new FinanceError('PARTY_NAME', 'Firma adı zorunludur.');
  const roles = roleFlags(body);
  const identity = identityOf(body);
  const term = termOf(body.defaultTermDays);
  return financeTransaction(async (conn) => {
    if (identity.countryCode) {
      const [countries] = await conn.query('SELECT code FROM countries WHERE code = ?', [identity.countryCode]);
      if (!countries.length) throw new FinanceError('COUNTRY_NOT_FOUND', 'Ülke kodu bulunamadı.', 404);
    }
    const code = await nextNumber(conn, 'party', 'CAR', 6);
    let inserted;
    try {
      [inserted] = await conn.query(
        `INSERT INTO finance_parties
          (party_code, name, is_customer, is_supplier, country_code, tax_id_type, tax_id, tax_id_normalized,
           contact_name, phone, email, default_term_days, description, created_by)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          code,
          name,
          roles.isCustomer ? 1 : 0,
          roles.isSupplier ? 1 : 0,
          identity.countryCode,
          identity.taxIdType,
          identity.taxId,
          identity.normalized,
          cleanText(body.contactName, 128),
          cleanText(body.phone, 64),
          cleanText(body.email, 128),
          term,
          cleanText(body.description, 500),
          userId || null
        ]
      );
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') {
        throw new FinanceError(
          'PARTY_IDENTITY_EXISTS',
          'Bu ülke ve kimlik türünde aynı kimlik numarası zaten kayıtlı. Aynı adlı firmalar birleştirilmez.',
          409
        );
      }
      throw err;
    }
    const id = Number(inserted.insertId);
    const [createdRows] = await conn.query('SELECT * FROM finance_parties WHERE id = ? FOR UPDATE', [id]);
    if (roles.isSupplier) await ensureSupplierShadow(conn, createdRows[0], userId);
    if (Array.isArray(body.workAreaIds)) await replaceWorkAreas(conn, id, body.workAreaIds);
    await insertEvent(conn, id, userId, 'finance.party.create', `${code} ${name}`, {
      roles,
      identity: identity.taxIdType
    });
    return withAreas(mapCompany(await loadCompany(conn, id)), await areasForParty(conn, id));
  });
}

async function updateCompany(userId, partyId, body) {
  await assertCompanySchema();
  return financeTransaction(async (conn) => {
    const [locked] = await conn.query('SELECT * FROM finance_parties WHERE id = ? FOR UPDATE', [partyId]);
    const current = locked[0];
    if (!current) throw new FinanceError('COMPANY_NOT_FOUND', 'Firma bulunamadı.', 404);
    const name = body.name != null ? cleanText(body.name, 255) : current.name;
    if (!name) throw new FinanceError('PARTY_NAME', 'Firma adı zorunludur.');
    const roles = body.isCustomer != null || body.isSupplier != null
      ? roleFlags({
        isCustomer: body.isCustomer != null ? body.isCustomer : current.is_customer,
        isSupplier: body.isSupplier != null ? body.isSupplier : current.is_supplier
      })
      : { isCustomer: Boolean(current.is_customer), isSupplier: Boolean(current.is_supplier) };
    if (current.is_supplier && !roles.isSupplier) {
      const [bills] = await conn.query(
        `SELECT id FROM finance_supplier_bills
         WHERE party_id = ? AND status = 'posted' AND bill_role = 'debt' LIMIT 1`,
        [partyId]
      );
      if (bills.length) {
        throw new FinanceError('PARTY_ROLE_IN_USE', 'Açık borç kaydı varken tedarikçi rolü kapatılamaz.', 409);
      }
    }
    if (current.is_customer && !roles.isCustomer) {
      const [projects] = await conn.query(
        'SELECT id FROM projects WHERE customer_party_id = ? LIMIT 1',
        [partyId]
      );
      if (projects.length) {
        throw new FinanceError('PARTY_ROLE_IN_USE', 'Bağlı proje varken müşteri rolü kapatılamaz.', 409);
      }
    }
    const identity = body.taxId != null || body.taxIdType != null || body.countryCode != null
      ? identityOf({
        taxId: body.taxId != null ? body.taxId : current.tax_id,
        taxIdType: body.taxIdType != null ? body.taxIdType : current.tax_id_type,
        countryCode: body.countryCode != null ? body.countryCode : current.country_code
      })
      : {
        countryCode: current.country_code,
        taxIdType: current.tax_id_type,
        taxId: current.tax_id,
        normalized: current.tax_id_normalized
      };
    if (identity.countryCode) {
      const [countries] = await conn.query('SELECT code FROM countries WHERE code = ?', [identity.countryCode]);
      if (!countries.length) throw new FinanceError('COUNTRY_NOT_FOUND', 'Ülke kodu bulunamadı.', 404);
    }
    const isActive = body.isActive != null ? (body.isActive ? 1 : 0) : current.is_active;
    const term = body.defaultTermDays != null ? termOf(body.defaultTermDays) : current.default_term_days;
    try {
      await conn.query(
        `UPDATE finance_parties
         SET name = ?, is_customer = ?, is_supplier = ?, is_active = ?, country_code = ?, tax_id_type = ?,
             tax_id = ?, tax_id_normalized = ?, contact_name = ?, phone = ?, email = ?,
             default_term_days = ?, description = ?
         WHERE id = ?`,
        [
          name,
          roles.isCustomer ? 1 : 0,
          roles.isSupplier ? 1 : 0,
          isActive,
          identity.countryCode,
          identity.taxIdType,
          identity.taxId,
          identity.normalized,
          body.contactName != null ? cleanText(body.contactName, 128) : current.contact_name,
          body.phone != null ? cleanText(body.phone, 64) : current.phone,
          body.email != null ? cleanText(body.email, 128) : current.email,
          term,
          body.description != null ? cleanText(body.description, 500) : current.description,
          partyId
        ]
      );
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') {
        throw new FinanceError('PARTY_IDENTITY_EXISTS', 'Bu kimlik başka bir firmada kayıtlı. Kayıtlar birleştirilmedi.', 409);
      }
      throw err;
    }
    const [updated] = await conn.query('SELECT * FROM finance_parties WHERE id = ?', [partyId]);
    if (roles.isSupplier) await ensureSupplierShadow(conn, updated[0], userId);
    if (Array.isArray(body.workAreaIds)) await replaceWorkAreas(conn, partyId, body.workAreaIds);
    await insertEvent(conn, partyId, userId, 'finance.party.update', `${current.party_code} güncellendi`, {
      isActive,
      isCustomer: roles.isCustomer,
      isSupplier: roles.isSupplier
    });
    return withAreas(mapCompany(await loadCompany(conn, partyId)), await areasForParty(conn, partyId));
  });
}

async function listCompanyCountries() {
  await assertCompanySchema();
  const rows = await query(
    `SELECT code, name
     FROM countries
     WHERE is_active = 1
     ORDER BY name`
  );
  return rows.map((row) => ({ code: row.code, name: row.name }));
}

async function listCompanies(filters = {}) {
  await assertCompanySchema();
  const role = String(filters.role || 'all');
  const active = String(filters.active == null || filters.active === '' ? 'all' : filters.active);
  const q = String(filters.q || '').trim().slice(0, 128);
  let sql = `
    SELECT p.*, s.id AS purchase_supplier_id, s.supplier_code AS legacy_supplier_code
    FROM finance_parties p
    LEFT JOIN finance_party_supplier_links l ON l.id = (
      SELECT MIN(id) FROM finance_party_supplier_links WHERE party_id = p.id
    )
    LEFT JOIN purchase_suppliers s ON s.id = l.purchase_supplier_id
    WHERE 1=1`;
  const params = {};
  if (role === 'customer') sql += ' AND p.is_customer = 1';
  else if (role === 'supplier') sql += ' AND p.is_supplier = 1';
  else if (role === 'both') sql += ' AND p.is_customer = 1 AND p.is_supplier = 1';
  if (active === '1' || active === 'true') sql += ' AND p.is_active = 1';
  else if (active === '0' || active === 'false') sql += ' AND p.is_active = 0';
  if (q) {
    sql += ' AND (p.name LIKE :q OR p.party_code LIKE :q OR s.supplier_code LIKE :q)';
    params.q = `%${q}%`;
  }
  sql += ' ORDER BY p.name, p.party_code LIMIT 200';
  const rows = await query(sql, params);
  const companies = rows.map(mapCompany);
  return attachWorkAreas(companies);
}

async function getCompany(id) {
  await assertCompanySchema();
  const rows = await query(
    `SELECT p.*, s.id AS purchase_supplier_id, s.supplier_code AS legacy_supplier_code
     FROM finance_parties p
     LEFT JOIN finance_party_supplier_links l ON l.id = (
       SELECT MIN(id) FROM finance_party_supplier_links WHERE party_id = p.id
     )
     LEFT JOIN purchase_suppliers s ON s.id = l.purchase_supplier_id
     WHERE p.id = :id`,
    { id }
  );
  const company = mapCompany(rows[0]);
  if (!company) return null;
  const [withWork] = await attachWorkAreas([company]);
  return withWork;
}

async function requireActiveRole(partyId, role) {
  await assertCompanySchema();
  const company = await getCompany(partyId);
  if (!company) throw new FinanceError('COMPANY_NOT_FOUND', 'Firma bulunamadı.', 404);
  if (!company.isActive) {
    throw new FinanceError(
      'COMPANY_INACTIVE',
      'Pasif firma yeni seçimde kullanılamaz. Geçmiş kayıtlarda görünmeye devam eder.',
      409
    );
  }
  const ok = role === 'customer' ? company.isCustomer : company.isSupplier;
  if (!ok) {
    const missing = role === 'customer' ? 'müşteri' : 'tedarikçi';
    throw new FinanceError(
      'ROLE_REQUIRED',
      `Seçilen firmada ${missing} rolü yok. Yetkiniz varsa aynı firmaya bu rolü ekleyin. Yeni firma açılmadı.`,
      409
    );
  }
  return company;
}

async function linkLegacySupplier(userId, body) {
  await assertCompanySchema();
  const partyId = Number(body.partyId);
  const supplierId = Number(body.purchaseSupplierId);
  const reason = cleanText(body.reason, 500);
  if (!reason) {
    throw new FinanceError('MATCH_REASON', 'Eşleştirme gerekçesi zorunludur. İsim eşitliği tek başına gerekçe değildir.');
  }
  return financeTransaction(async (conn) => {
    const [parties] = await conn.query('SELECT * FROM finance_parties WHERE id = ? FOR UPDATE', [partyId]);
    const party = parties[0];
    if (!party) throw new FinanceError('COMPANY_NOT_FOUND', 'Firma bulunamadı.', 404);
    if (!party.is_supplier) {
      throw new FinanceError(
        'ROLE_REQUIRED',
        'Bu firmada tedarikçi rolü yok. Yetkiniz varsa önce aynı firmaya tedarikçi rolü ekleyin. İkinci firma açılmadı.',
        409
      );
    }
    const [suppliers] = await conn.query(
      'SELECT id, supplier_code, supplier_name FROM purchase_suppliers WHERE id = ? FOR UPDATE',
      [supplierId]
    );
    if (!suppliers.length) throw new FinanceError('SUPPLIER_NOT_FOUND', 'Satın alma tedarikçisi bulunamadı.', 404);
    const [existing] = await conn.query(
      'SELECT party_id FROM finance_party_supplier_links WHERE purchase_supplier_id = ?',
      [supplierId]
    );
    if (existing.length) {
      if (Number(existing[0].party_id) === partyId) {
        return {
          partyId,
          purchaseSupplierId: supplierId,
          supplierCode: suppliers[0].supplier_code,
          replay: true
        };
      }
      throw new FinanceError('SUPPLIER_ALREADY_LINKED', 'Bu satın alma tedarikçisi zaten başka bir firmaya bağlı. Birleştirme yapılmadı.', 409);
    }
    await assertNoSupplierConflict(conn, supplierId, partyId);
    await conn.query(
      `INSERT INTO finance_party_supplier_links (party_id, purchase_supplier_id, reason, linked_by)
       VALUES (?,?,?,?)`,
      [partyId, supplierId, reason, userId || null]
    );
    await recordDecision(conn, {
      subjectType: 'purchase_supplier',
      subjectId: supplierId,
      decision: 'link',
      partyId,
      reason,
      userId
    });
    await insertEvent(conn, partyId, userId, 'finance.party.link_supplier', `${party.party_code} ← ${suppliers[0].supplier_code}`, {
      purchaseSupplierId: supplierId,
      reason
    });
    return { partyId, purchaseSupplierId: supplierId, supplierCode: suppliers[0].supplier_code, replay: false };
  });
}

async function createFromLegacySupplier(userId, body) {
  await assertCompanySchema();
  const supplierId = Number(body.purchaseSupplierId);
  const reason = cleanText(body.reason, 500);
  if (!reason) throw new FinanceError('MATCH_REASON', 'Eşleştirme gerekçesi zorunludur. İsim eşitliği tek başına gerekçe değildir.');
  return financeTransaction(async (conn) => {
    const [suppliers] = await conn.query(
      'SELECT * FROM purchase_suppliers WHERE id = ? FOR UPDATE',
      [supplierId]
    );
    if (!suppliers.length) throw new FinanceError('SUPPLIER_NOT_FOUND', 'Satın alma tedarikçisi bulunamadı.', 404);
    const supplier = suppliers[0];
    const [existing] = await conn.query(
      'SELECT party_id FROM finance_party_supplier_links WHERE purchase_supplier_id = ?',
      [supplierId]
    );
    if (existing.length) {
      throw new FinanceError('SUPPLIER_ALREADY_LINKED', 'Bu tedarikçi zaten bir firmaya bağlı. Yeni firma açılmadı.', 409);
    }
    const code = await nextNumber(conn, 'party', 'CAR', 6);
    const [inserted] = await conn.query(
      `INSERT INTO finance_parties
        (party_code, name, is_customer, is_supplier, contact_name, phone, email, created_by)
       VALUES (?,?,0,1,?,?,?,?)`,
      [code, supplier.supplier_name, supplier.contact_name, supplier.phone, supplier.email, userId || null]
    );
    const partyId = Number(inserted.insertId);
    await assertNoSupplierConflict(conn, supplierId, partyId);
    await conn.query(
      `INSERT INTO finance_party_supplier_links (party_id, purchase_supplier_id, reason, linked_by)
       VALUES (?,?,?,?)`,
      [partyId, supplierId, reason, userId || null]
    );
    await recordDecision(conn, {
      subjectType: 'purchase_supplier',
      subjectId: supplierId,
      decision: 'create',
      partyId,
      reason,
      userId
    });
    await insertEvent(conn, partyId, userId, 'finance.party.create', `${code} ${supplier.supplier_name}`, {
      fromPurchaseSupplierId: supplierId
    });
    return mapCompany(await loadCompany(conn, partyId));
  });
}

async function leaveUnmatched(userId, body) {
  await assertCompanySchema();
  const subjectType = body.subjectType === 'project' ? 'project' : body.subjectType === 'purchase_supplier' ? 'purchase_supplier' : '';
  const subjectId = Number(body.subjectId);
  if (!subjectType || !Number.isInteger(subjectId) || subjectId < 1) {
    throw new FinanceError('MATCH_SUBJECT', 'Eşleştirilmeyecek kayıt seçilmedi.');
  }
  return financeTransaction(async (conn) => {
    if (subjectType === 'purchase_supplier') {
      const [rows] = await conn.query('SELECT id FROM purchase_suppliers WHERE id = ?', [subjectId]);
      if (!rows.length) throw new FinanceError('SUPPLIER_NOT_FOUND', 'Satın alma tedarikçisi bulunamadı.', 404);
    } else {
      const [rows] = await conn.query('SELECT id FROM projects WHERE id = ?', [subjectId]);
      if (!rows.length) throw new FinanceError('PROJECT_NOT_FOUND', 'Proje bulunamadı.', 404);
    }
    await recordDecision(conn, {
      subjectType,
      subjectId,
      decision: 'leave',
      partyId: null,
      reason: body.reason,
      userId
    });
    return { subjectType, subjectId, decision: 'leave' };
  });
}

async function linkProjectCustomer(userId, body) {
  await assertCompanySchema();
  const projectId = Number(body.projectId);
  const partyId = Number(body.partyId);
  const reason = cleanText(body.reason, 500);
  if (!reason) throw new FinanceError('MATCH_REASON', 'Eşleştirme gerekçesi zorunludur. İsim eşitliği tek başına gerekçe değildir.');
  const company = await requireActiveRole(partyId, 'customer');
  return financeTransaction(async (conn) => {
    const [projects] = await conn.query('SELECT * FROM projects WHERE id = ? FOR UPDATE', [projectId]);
    const project = projects[0];
    if (!project) throw new FinanceError('PROJECT_NOT_FOUND', 'Proje bulunamadı.', 404);
    if (project.customer_party_id && Number(project.customer_party_id) === partyId) {
      return {
        projectId,
        partyId,
        customerName: project.customer_name || null,
        companyCode: company.code,
        replay: true
      };
    }
    const [docs] = await conn.query(
      `SELECT
         (SELECT COUNT(*) FROM project_contracts WHERE project_id = ?) AS contracts,
         (SELECT COUNT(*) FROM project_receipts WHERE project_id = ?) AS receipts`,
      [projectId, projectId]
    );
    const hasHistory = Number(docs[0].contracts) || Number(docs[0].receipts);
    if (project.customer_party_id && hasHistory) {
      throw new FinanceError(
        'CUSTOMER_CHANGE_BLOCKED',
        'Bu projede sözleşme veya tahsilat kaydı var. Bağlı müşteri bu ekrandan değiştirilemez. Eski kayıtlar başka firmaya taşınmaz. İleride ayrı bir müşteri değişikliği süreci gerekir.',
        409
      );
    }
    const snapshot = project.customer_name || company.name;
    await conn.query(
      `UPDATE projects
       SET customer_party_id = ?, customer_name = ?, updated_by = ?
       WHERE id = ?`,
      [partyId, snapshot, userId || null, projectId]
    );
    await recordDecision(conn, {
      subjectType: 'project',
      subjectId: projectId,
      decision: 'link',
      partyId,
      reason,
      userId
    });
    return { projectId, partyId, customerName: snapshot, companyCode: company.code };
  });
}

async function createFromProject(userId, body) {
  await assertCompanySchema();
  const projectId = Number(body.projectId);
  const reason = cleanText(body.reason, 500);
  if (!reason) throw new FinanceError('MATCH_REASON', 'Eşleştirme gerekçesi zorunludur. İsim eşitliği tek başına gerekçe değildir.');
  const projects = await query(
    'SELECT id, customer_name, customer_party_id FROM projects WHERE id = :id',
    { id: projectId }
  );
  const project = projects[0];
  if (!project) throw new FinanceError('PROJECT_NOT_FOUND', 'Proje bulunamadı.', 404);
  if (project.customer_party_id) {
    throw new FinanceError('PROJECT_ALREADY_LINKED', 'Proje zaten bir müşteriye bağlı. Yeni firma açılmadı.', 409);
  }
  const name = cleanText(project.customer_name, 255);
  if (!name) throw new FinanceError('PARTY_NAME', 'Eski müşteri metni boş. Ortak firma adı olmadan açılmaz.');
  const company = await createCompany(userId, { name, isCustomer: true });
  const linked = await linkProjectCustomer(userId, { projectId, partyId: company.id, reason });
  return { company, project: linked };
}

async function previewMatches() {
  await assertCompanySchema();
  const linkedSuppliers = await query(
    `SELECT s.id AS purchase_supplier_id, s.supplier_code AS legacy_supplier_code, s.supplier_name,
            p.id AS party_id, p.party_code, p.name AS party_name
     FROM purchase_suppliers s
     INNER JOIN finance_party_supplier_links l ON l.purchase_supplier_id = s.id
     INNER JOIN finance_parties p ON p.id = l.party_id
     ORDER BY p.party_code, s.supplier_code
     LIMIT 300`
  );
  const unlinkedSuppliers = await query(
    `SELECT s.id AS purchase_supplier_id, s.supplier_code AS legacy_supplier_code, s.supplier_name
     FROM purchase_suppliers s
     LEFT JOIN finance_party_supplier_links l ON l.purchase_supplier_id = s.id
     WHERE l.id IS NULL
     ORDER BY s.supplier_name
     LIMIT 300`
  );
  const projectsWithoutCustomer = await query(
    `SELECT p.id, p.project_code, p.project_name, p.customer_name
     FROM projects p
     WHERE p.customer_party_id IS NULL
     ORDER BY p.id DESC
     LIMIT 300`
  );
  const nameSuggestions = await query(
    `SELECT s.id AS purchase_supplier_id, s.supplier_code AS legacy_supplier_code, s.supplier_name,
            p.id AS party_id, p.party_code, p.name AS party_name
     FROM purchase_suppliers s
     LEFT JOIN finance_party_supplier_links l ON l.purchase_supplier_id = s.id
     INNER JOIN finance_parties p
       ON LOWER(TRIM(p.name)) = LOWER(TRIM(s.supplier_name))
     WHERE l.id IS NULL
     ORDER BY s.supplier_name
     LIMIT 300`
  );
  const projectNameSuggestions = await query(
    `SELECT pr.id AS project_id, pr.project_code, pr.customer_name,
            p.id AS party_id, p.party_code, p.name AS party_name
     FROM projects pr
     INNER JOIN finance_parties p
       ON pr.customer_party_id IS NULL
      AND pr.customer_name IS NOT NULL
      AND LOWER(TRIM(p.name)) = LOWER(TRIM(pr.customer_name))
     ORDER BY pr.id DESC
     LIMIT 300`
  );
  const conflicts = await query(
    `SELECT s.id AS purchase_supplier_id, s.supplier_code AS legacy_supplier_code,
            l.party_id AS link_party_id, b.party_id AS bill_party_id, b.document_no
     FROM finance_party_supplier_links l
     INNER JOIN purchase_suppliers s ON s.id = l.purchase_supplier_id
     INNER JOIN purchase_orders o ON o.supplier_id = l.purchase_supplier_id
     INNER JOIN goods_receipts gr ON gr.purchase_order_id = o.id
     INNER JOIN goods_receipt_items gri ON gri.goods_receipt_id = gr.id
     INNER JOIN finance_bill_matches m ON m.goods_receipt_item_id = gri.id AND m.released_at IS NULL
     INNER JOIN finance_supplier_bills b ON b.id = m.bill_id
     WHERE b.party_id <> l.party_id
     LIMIT 100`
  );
  const leftUnmatched = await query(
    `SELECT d.subject_type, d.subject_id, d.reason, d.decided_by, d.created_at
     FROM company_match_decisions d
     INNER JOIN (
       SELECT subject_type, subject_id, MAX(id) AS id
       FROM company_match_decisions
       GROUP BY subject_type, subject_id
     ) latest ON latest.id = d.id
     WHERE d.decision = 'leave'
     LIMIT 300`
  );
  return {
    linkedSuppliers: linkedSuppliers.map((row) => ({
      purchaseSupplierId: Number(row.purchase_supplier_id),
      legacySupplierCode: row.legacy_supplier_code,
      supplierName: row.supplier_name,
      partyId: Number(row.party_id),
      companyCode: row.party_code,
      companyName: row.party_name
    })),
    unlinkedSuppliers: unlinkedSuppliers.map((row) => ({
      purchaseSupplierId: Number(row.purchase_supplier_id),
      legacySupplierCode: row.legacy_supplier_code,
      supplierName: row.supplier_name
    })),
    projectsWithoutCustomer: projectsWithoutCustomer.map((row) => ({
      projectId: Number(row.id),
      projectCode: row.project_code,
      projectName: row.project_name,
      customerName: row.customer_name || null
    })),
    identityCandidates: [],
    nameSuggestions: [
      ...nameSuggestions.map((row) => ({
        subjectType: 'purchase_supplier',
        purchaseSupplierId: Number(row.purchase_supplier_id),
        legacySupplierCode: row.legacy_supplier_code,
        label: row.supplier_name,
        partyId: Number(row.party_id),
        companyCode: row.party_code,
        companyName: row.party_name,
        suggestionOnly: true
      })),
      ...projectNameSuggestions.map((row) => ({
        subjectType: 'project',
        projectId: Number(row.project_id),
        projectCode: row.project_code,
        label: row.customer_name,
        partyId: Number(row.party_id),
        companyCode: row.party_code,
        companyName: row.party_name,
        suggestionOnly: true
      }))
    ],
    conflicts: conflicts.map((row) => ({
      purchaseSupplierId: Number(row.purchase_supplier_id),
      legacySupplierCode: row.legacy_supplier_code,
      linkPartyId: Number(row.link_party_id),
      billPartyId: Number(row.bill_party_id),
      documentNo: row.document_no
    })),
    leftUnmatched: leftUnmatched.map((row) => ({
      subjectType: row.subject_type,
      subjectId: Number(row.subject_id),
      reason: row.reason,
      decidedBy: row.decided_by ? Number(row.decided_by) : null,
      createdAt: row.created_at
    }))
  };
}

function workNameKey(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('tr-TR');
}

function withAreas(company, areas) {
  if (!company) return null;
  company.workAreas = areas || [];
  return company;
}

async function areasForParty(conn, partyId) {
  const [rows] = await conn.query(
    `SELECT w.id, w.name
     FROM finance_party_work_areas pw
     INNER JOIN finance_work_areas w ON w.id = pw.work_area_id
     WHERE pw.party_id = ?
     ORDER BY w.name`,
    [partyId]
  );
  return rows.map((row) => ({ id: Number(row.id), name: row.name }));
}

async function replaceWorkAreas(conn, partyId, ids) {
  const clean = [...new Set((ids || []).map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))];
  await conn.query('DELETE FROM finance_party_work_areas WHERE party_id = ?', [partyId]);
  for (const id of clean) {
    const [found] = await conn.query(
      'SELECT id FROM finance_work_areas WHERE id = ? AND is_active = 1',
      [id]
    );
    if (!found.length) throw new FinanceError('WORK_AREA_NOT_FOUND', 'Çalışma alanı bulunamadı.', 404);
    await conn.query(
      'INSERT INTO finance_party_work_areas (party_id, work_area_id) VALUES (?,?)',
      [partyId, id]
    );
  }
}

async function attachWorkAreas(companies) {
  if (!companies.length) return companies;
  const ids = companies.map((company) => company.id);
  const rows = await query(
    `SELECT pw.party_id AS partyId, w.id, w.name
     FROM finance_party_work_areas pw
     INNER JOIN finance_work_areas w ON w.id = pw.work_area_id
     WHERE pw.party_id IN (${ids.map(() => '?').join(',')})
     ORDER BY w.name`,
    ids
  );
  const grouped = new Map();
  for (const row of rows) {
    const partyId = Number(row.partyId);
    if (!grouped.has(partyId)) grouped.set(partyId, []);
    grouped.get(partyId).push({ id: Number(row.id), name: row.name });
  }
  return companies.map((company) => withAreas(company, grouped.get(company.id) || []));
}

async function listWorkAreas() {
  await assertCompanySchema();
  const rows = await query(
    `SELECT id, name, is_active
     FROM finance_work_areas
     WHERE is_active = 1
     ORDER BY name`
  );
  return rows.map((row) => ({ id: Number(row.id), name: row.name, isActive: Boolean(row.is_active) }));
}

async function createWorkArea(userId, body) {
  await assertCompanySchema();
  const name = cleanText(body.name || body.workAreaName, 160);
  if (!name) throw new FinanceError('WORK_AREA_REQUIRED', 'Çalışma alanı adı zorunludur.');
  const key = workNameKey(name);
  return financeTransaction(async (conn) => {
    const [existing] = await conn.query(
      'SELECT id, name, is_active FROM finance_work_areas WHERE name_key = ?',
      [key]
    );
    if (existing.length) {
      if (!existing[0].is_active) {
        await conn.query('UPDATE finance_work_areas SET is_active = 1, name = ? WHERE id = ?', [name, existing[0].id]);
      }
      return { id: Number(existing[0].id), name: existing[0].is_active ? existing[0].name : name, isActive: true };
    }
    try {
      const [inserted] = await conn.query(
        'INSERT INTO finance_work_areas (name, name_key, created_by) VALUES (?,?,?)',
        [name, key, userId || null]
      );
      return { id: Number(inserted.insertId), name, isActive: true };
    } catch (err) {
      if (err.code !== 'ER_DUP_ENTRY') throw err;
      const [again] = await conn.query('SELECT id, name FROM finance_work_areas WHERE name_key = ?', [key]);
      if (!again.length) throw err;
      return { id: Number(again[0].id), name: again[0].name, isActive: true };
    }
  });
}

module.exports = {
  FinanceError,
  mapCompany,
  assertCompanySchema,
  createCompany,
  updateCompany,
  listCompanyCountries,
  listWorkAreas,
  createWorkArea,
  listCompanies,
  getCompany,
  requireActiveRole,
  linkLegacySupplier,
  createFromLegacySupplier,
  leaveUnmatched,
  linkProjectCustomer,
  createFromProject,
  previewMatches
};
