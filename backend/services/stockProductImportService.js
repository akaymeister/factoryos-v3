'use strict';

const XLSX = require('xlsx');
const ExcelJS = require('exceljs');
const { StockError, getUserWarehouseScopeIds } = require('./stockCommon');
const {
  createProduct,
  assertWarehouseAccess,
  assertUnitCode,
  normalizeProductBody,
  assertUniqueProductIdentity
} = require('./stockProductService');
const { toUpperProductName } = require('./stockProductHelpers');
const { logProductAudit } = require('./stockProductAuditService');
const { query } = require('../config/db');

const TEMPLATE_HEADERS = [
  'Depo Kodu',
  'Depo Adı',
  'Alt Kategori',
  'Ürün Adı',
  'Birim',
  'Marka',
  'En',
  'Boy',
  'Yükseklik',
  'Kalınlık',
  'Kritik Stok',
  'Açıklama',
  'Fiyat'
];

const TEMPLATE_INPUT_ROWS = 1000;
const WAREHOUSE_SHEET = 'Depolar';
const SUBCATEGORY_SHEET = 'Alt Kategoriler';

function escapeCsvCell(value) {
  const s = String(value ?? '');
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/** Şablon her indirmede üretilir: o anki aktif ve kullanıcının yetkili olduğu depolar. */
async function listTemplateWarehouses(userId) {
  const scopeIds = await getUserWarehouseScopeIds(userId);
  const rows = await query(
    `SELECT id, warehouse_code, name FROM stock_warehouses
     WHERE deleted_at IS NULL AND is_active = 1
     ORDER BY warehouse_code`
  );
  if (!scopeIds || !scopeIds.length) return rows;
  const allowed = new Set(scopeIds.map(Number));
  return rows.filter((w) => allowed.has(Number(w.id)));
}

/** Depo sırasına göre gruplu: Excel'deki bağımlı liste depo bloğunu bu sıradan bulur. */
async function listTemplateSubcategories(warehouses) {
  if (!warehouses.length) return [];
  const ids = warehouses.map((w) => Number(w.id));
  const rows = await query(
    `SELECT warehouse_id, category_name FROM stock_categories
     WHERE deleted_at IS NULL AND is_active = 1 AND warehouse_id IN (${ids.map(() => '?').join(',')})
     ORDER BY category_name`,
    ids
  );
  const result = [];
  for (const w of warehouses) {
    for (const r of rows) {
      if (Number(r.warehouse_id) === Number(w.id)) result.push({ code: w.warehouse_code, name: w.name, category: r.category_name });
    }
  }
  return result;
}

function templateSample(warehouses) {
  const first = warehouses[0];
  return [[first ? first.warehouse_code : '', first ? first.name : '', '', '', 'ADET', '', '', '', '', '', '', '', '']];
}

async function buildImportTemplateXlsx(userId) {
  const warehouses = await listTemplateWarehouses(userId);
  const subcategories = await listTemplateSubcategories(warehouses);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Urunler');
  const list = wb.addWorksheet(WAREHOUSE_SHEET);
  const subList = wb.addWorksheet(SUBCATEGORY_SHEET);

  subList.addRow(['Depo Kodu', 'Depo Adı', 'Alt Kategori']);
  subList.getRow(1).font = { bold: true };
  subcategories.forEach((s) => subList.addRow([s.code, s.name, s.category]));
  subList.columns = [{ width: 16 }, { width: 28 }, { width: 32 }];
  ws.getColumn(3).width = 24;

  ws.addRow(TEMPLATE_HEADERS);
  ws.getRow(1).font = { bold: true };
  ws.columns = TEMPLATE_HEADERS.map((header) => ({ width: Math.max(12, String(header).length + 2) }));
  ws.getColumn(2).width = 24;
  templateSample(warehouses).forEach((row) => ws.addRow(row));

  list.addRow(['Depo Kodu', 'Depo Adı']);
  list.getRow(1).font = { bold: true };
  warehouses.forEach((w) => list.addRow([w.warehouse_code, w.name]));
  list.columns = [{ width: 16 }, { width: 32 }];

  if (warehouses.length) {
    const last = warehouses.length + 1;
    const codeList = { type: 'list', allowBlank: true, formulae: [`${WAREHOUSE_SHEET}!$A$2:$A$${last}`] };
    const nameList = { type: 'list', allowBlank: true, formulae: [`${WAREHOUSE_SHEET}!$B$2:$B$${last}`] };
    for (let r = 2; r <= TEMPLATE_INPUT_ROWS + 1; r += 1) {
      ws.getCell(r, 1).dataValidation = codeList;
      ws.getCell(r, 2).dataValidation = nameList;
    }
  }

  if (subcategories.length) {
    const s = `'${SUBCATEGORY_SHEET}'`;
    const last = subcategories.length + 1;
    for (let r = 2; r <= TEMPLATE_INPUT_ROWS + 1; r += 1) {
      // Depo kodu seçiliyse yalnız o deponun bloğu, değilse tüm alt kategoriler listelenir.
      const formula = `IF($A${r}="",${s}!$C$2:$C$${last},`
        + `OFFSET(${s}!$C$1,MATCH($A${r},${s}!$A$1:$A$${last},0)-1,0,COUNTIF(${s}!$A$2:$A$${last},$A${r}),1))`;
      ws.getCell(r, 3).dataValidation = {
        type: 'list',
        allowBlank: true,
        showErrorMessage: false,
        formulae: [formula]
      };
    }
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

function parseXlsxBuffer(buffer) {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const sheetName = wb.SheetNames[0];
  if (!sheetName) return [];
  const sheet = wb.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: false });
  return rows.map((row) => (Array.isArray(row) ? row.map((cell) => String(cell ?? '').trim()) : []));
}

async function buildImportTemplateCsv(userId) {
  const lines = [TEMPLATE_HEADERS.map(escapeCsvCell).join(',')];
  for (const row of templateSample(await listTemplateWarehouses(userId))) {
    lines.push(row.map(escapeCsvCell).join(','));
  }
  return `\uFEFF${lines.join('\r\n')}`;
}

function parseCsvText(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  const content = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i];
    if (inQuotes) {
      if (ch === '"') {
        if (content[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && content[i + 1] === '\n') i += 1;
      row.push(cell);
      if (row.some((c) => String(c).trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  if (row.some((c) => String(c).trim() !== '')) rows.push(row);
  return rows;
}

function normalizeHeader(value) {
  return String(value ?? '')
    .trim()
    .toLocaleLowerCase('tr-TR')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ı/g, 'i')
    .replace(/\s+/g, ' ');
}

const HEADER_MAP = {
  'depo kodu': 'warehouseCode',
  'depo adi': 'warehouseName',
  'alt kategori': 'subcategoryName',
  'urun adi': 'materialName',
  birim: 'unitCode',
  marka: 'brandName',
  en: 'widthMm',
  boy: 'depthMm',
  yukseklik: 'heightMm',
  kalinlik: 'thicknessMm',
  'kritik stok': 'criticalStockQty',
  aciklama: 'description',
  fiyat: 'price'
};

function mapRowToObject(headers, values) {
  const obj = {};
  headers.forEach((header, idx) => {
    const key = HEADER_MAP[normalizeHeader(header)];
    if (key) obj[key] = String(values[idx] ?? '').trim();
  });
  return obj;
}

async function resolveWarehouse(userId, row) {
  if (row.warehouseCode) {
    const rows = await query(
      `SELECT id, name, warehouse_code FROM stock_warehouses
       WHERE warehouse_code = :code AND deleted_at IS NULL AND is_active = 1 LIMIT 1`,
      { code: row.warehouseCode.trim().toUpperCase() }
    );
    if (rows.length) {
      await assertWarehouseAccess(userId, rows[0].id);
      return rows[0];
    }
  }
  if (row.warehouseName) {
    const rows = await query(
      `SELECT id, name, warehouse_code FROM stock_warehouses
       WHERE name = :name AND deleted_at IS NULL AND is_active = 1 LIMIT 1`,
      { name: row.warehouseName.trim() }
    );
    if (rows.length) {
      await assertWarehouseAccess(userId, rows[0].id);
      return rows[0];
    }
  }
  return null;
}

async function resolveSubcategory(warehouseId, name) {
  if (!name) return null;
  const rows = await query(
    `SELECT id, category_name FROM stock_categories
     WHERE warehouse_id = :warehouseId AND category_name = :name
       AND deleted_at IS NULL AND is_active = 1 LIMIT 1`,
    { warehouseId, name: name.trim() }
  );
  return rows[0] || null;
}

async function resolveBrand(name) {
  if (!name) return null;
  const upper = toUpperProductName(name);
  const rows = await query(
    `SELECT id, brand_name FROM stock_brands
     WHERE UPPER(brand_name) = :upper AND deleted_at IS NULL AND is_active = 1 LIMIT 1`,
    { upper }
  );
  return rows[0] || null;
}

async function validateImportRow(userId, row, lineNo) {
  const errors = [];
  const warehouse = await resolveWarehouse(userId, row);
  if (!warehouse) errors.push('Depo bulunamadı (Depo Kodu veya Depo Adı zorunlu)');
  else if (row.warehouseCode && row.warehouseName
    && normalizeHeader(warehouse.name) !== normalizeHeader(row.warehouseName)) {
    errors.push(`Depo kodu (${warehouse.warehouse_code}) ile depo adı (${row.warehouseName}) aynı depoya ait değil`);
  }

  let subcategory = null;
  if (warehouse && row.subcategoryName) {
    subcategory = await resolveSubcategory(warehouse.id, row.subcategoryName);
    if (!subcategory) errors.push('Alt kategori bu depoda bulunamadı');
  }

  const materialName = toUpperProductName(row.materialName);
  if (!materialName) errors.push('Ürün adı zorunludur');

  let unitCode = null;
  if (!row.unitCode) errors.push('Birim zorunludur');
  else {
    try {
      unitCode = await assertUnitCode(row.unitCode);
    } catch {
      errors.push('Geçersiz birim');
    }
  }

  let brand = null;
  if (row.brandName) {
    brand = await resolveBrand(row.brandName);
    if (!brand) errors.push('Marka bulunamadı');
  }

  const normalized = materialName
    ? normalizeProductBody({
      materialName,
      widthMm: row.widthMm || null,
      depthMm: row.depthMm || null,
      heightMm: row.heightMm || null,
      thicknessMm: row.thicknessMm || null,
      criticalStockQty: row.criticalStockQty || null,
      description: row.description || null
    })
    : null;

  let price = null;
  if (row.price) {
    const n = Number(String(row.price).replace(',', '.'));
    if (!Number.isFinite(n) || n < 0) errors.push('Geçersiz fiyat');
    else price = n;
  }

  return {
    lineNo,
    errors,
    data: errors.length ? null : {
      warehouse,
      subcategory,
      brand,
      unitCode,
      normalized,
      price
    }
  };
}

async function importProductsFromMatrix(userId, matrix) {
  if (!matrix.length) throw new StockError('VALIDATION', 'Boş dosya', 400);

  const headers = matrix[0];
  const dataRows = matrix.slice(1);
  if (!dataRows.length) throw new StockError('VALIDATION', 'İçe aktarılacak satır yok', 400);

  const validated = [];
  const seenNames = new Set();
  for (let i = 0; i < dataRows.length; i += 1) {
    const rowObj = mapRowToObject(headers, dataRows[i]);
    const result = await validateImportRow(userId, rowObj, i + 2);
    if (!result.errors.length && result.data?.normalized?.materialName) {
      const normalized = result.data.normalized;
      const measureKey = (value) => (value == null ? '0' : String(value));
      const key = [
        normalized.materialName,
        result.data.brand?.id || 0,
        measureKey(normalized.widthMm),
        measureKey(normalized.depthMm),
        measureKey(normalized.thicknessMm)
      ].join('|');
      if (seenNames.has(key)) {
        result.errors.push('Dosyada aynı ürün adı, marka ve ölçü tekrarlıyor');
        result.data = null;
      } else {
        seenNames.add(key);
        try {
          await assertUniqueProductIdentity({
            materialName: normalized.materialName,
            brandId: result.data.brand?.id ?? null,
            widthMm: normalized.widthMm,
            depthMm: normalized.depthMm,
            thicknessMm: normalized.thicknessMm
          });
        } catch (err) {
          result.errors.push(err.message || 'Aynı ürün adı, marka ve ölçü zaten kayıtlı');
          result.data = null;
        }
      }
    }
    validated.push(result);
  }

  const rowErrors = validated.filter((v) => v.errors.length);
  if (rowErrors.length) {
    return {
      ok: false,
      created: 0,
      errors: rowErrors.map((r) => ({
        line: r.lineNo,
        messages: r.errors
      }))
    };
  }

  const createdProducts = [];
  for (const item of validated) {
    const { warehouse, subcategory, brand, unitCode, normalized, price } = item.data;
    const product = await createProduct(userId, {
      warehouseId: warehouse.id,
      subcategoryId: subcategory?.id ?? null,
      materialName: normalized.materialName,
      unitCode,
      brandId: brand?.id ?? null,
      widthMm: normalized.widthMm,
      depthMm: normalized.depthMm,
      heightMm: normalized.heightMm,
      thicknessMm: normalized.thicknessMm,
      criticalStockQty: normalized.criticalStockQty,
      description: normalized.description,
      referenceUnitPrice: price
    }, { skipAudit: true });

    await logProductAudit({
      productId: product.id,
      productCode: product.productCode,
      materialName: product.materialName,
      displayName: product.displayName,
      warehouseId: warehouse.id,
      warehouseName: warehouse.name,
      brandId: brand?.id ?? null,
      brandName: brand?.brand_name ?? null,
      action: 'import',
      actorUserId: userId,
      metadata: { price: price ?? null }
    });

    createdProducts.push(product);
  }

  return {
    ok: true,
    created: createdProducts.length,
    products: createdProducts,
    errors: []
  };
}

async function importProductsFromCsv(userId, csvText) {
  return importProductsFromMatrix(userId, parseCsvText(csvText));
}

async function importProductsFromXlsx(userId, buffer) {
  if (!buffer || !buffer.length) throw new StockError('VALIDATION', 'Boş dosya', 400);
  return importProductsFromMatrix(userId, parseXlsxBuffer(buffer));
}

module.exports = {
  TEMPLATE_HEADERS,
  buildImportTemplateCsv,
  buildImportTemplateXlsx,
  importProductsFromCsv,
  importProductsFromXlsx
};
