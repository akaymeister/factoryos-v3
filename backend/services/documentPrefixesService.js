'use strict';

const { logActivity } = require('./activityLogService');
const { getSettingsMap, upsertSettings } = require('./systemSettingsStore');

const MIN_REASON_LEN = 10;
const MAX_PREFIX = 16;

/** Resmi 4 key */
const PREFIX_KEYS = {
  project: 'project_prefix',
  purchase: 'purchase_prefix',
  stock: 'stock_prefix',
  payment: 'payment_prefix',
  quote: 'quote_prefix'
};

/** Eski keyler — yalnızca okuma fallback */
const LEGACY_KEYS = {
  purchaseOrder: 'purchase_order_prefix',
  purchaseRequest: 'purchase_request_prefix',
  stockEntry: 'stock_entry_prefix',
  stockExit: 'stock_exit_prefix',
  goodsReceipt: 'goods_receipt_prefix'
};

const DEFAULT_PREFIXES = {
  project: 'PRJ',
  purchase: 'PO',
  stock: 'STK',
  payment: 'PAY',
  quote: 'QTE'
};

class DocumentPrefixesError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function firstNonEmpty(map, keys, fallback) {
  for (const key of keys) {
    const v = String(map[key] ?? '').trim();
    if (v) return v;
  }
  return fallback;
}

function mapDbToApi(map) {
  return {
    projectPrefix: firstNonEmpty(map, [PREFIX_KEYS.project], DEFAULT_PREFIXES.project),
    purchasePrefix: firstNonEmpty(
      map,
      [PREFIX_KEYS.purchase, LEGACY_KEYS.purchaseOrder, LEGACY_KEYS.purchaseRequest],
      DEFAULT_PREFIXES.purchase
    ),
    stockPrefix: firstNonEmpty(
      map,
      [PREFIX_KEYS.stock, LEGACY_KEYS.stockEntry, LEGACY_KEYS.stockExit, LEGACY_KEYS.goodsReceipt],
      DEFAULT_PREFIXES.stock
    ),
    paymentPrefix: firstNonEmpty(map, [PREFIX_KEYS.payment], DEFAULT_PREFIXES.payment),
    quotePrefix: firstNonEmpty(map, [PREFIX_KEYS.quote], DEFAULT_PREFIXES.quote)
  };
}

async function getDocumentPrefixes() {
  const allKeys = [...Object.values(PREFIX_KEYS), ...Object.values(LEGACY_KEYS)];
  const map = await getSettingsMap(allKeys);
  return mapDbToApi(map);
}

function validatePrefix(value, label) {
  const v = String(value ?? '').trim();
  if (!v) {
    throw new DocumentPrefixesError('VALIDATION', `${label} boş olamaz`, 400);
  }
  if (v.length > MAX_PREFIX) {
    throw new DocumentPrefixesError('VALIDATION', `${label} çok uzun`, 400);
  }
  return v;
}

async function updateDocumentPrefixes(userId, body, ipAddress = null) {
  const reason = String(body?.reason ?? '').trim();
  if (reason.length < MIN_REASON_LEN) {
    throw new DocumentPrefixesError('REASON_REQUIRED', 'reason en az 10 karakter olmalı', 400);
  }

  const before = await getDocumentPrefixes();
  const after = {
    projectPrefix: validatePrefix(body.projectPrefix, 'Proje ön eki'),
    purchasePrefix: validatePrefix(body.purchasePrefix, 'Satınalma ön eki'),
    stockPrefix: validatePrefix(body.stockPrefix, 'Stok ön eki'),
    paymentPrefix: validatePrefix(body.paymentPrefix, 'Ödeme ön eki'),
    quotePrefix: validatePrefix(body.quotePrefix, 'Teklif ön eki')
  };

  await upsertSettings(userId, [
    { key: PREFIX_KEYS.project, value: after.projectPrefix, description: 'Proje ön eki' },
    { key: PREFIX_KEYS.purchase, value: after.purchasePrefix, description: 'Satınalma ön eki' },
    { key: PREFIX_KEYS.stock, value: after.stockPrefix, description: 'Stok ön eki' },
    { key: PREFIX_KEYS.payment, value: after.paymentPrefix, description: 'Ödeme ön eki' },
    { key: PREFIX_KEYS.quote, value: after.quotePrefix, description: 'Teklif ön eki' }
  ]);

  await logActivity({
    userId,
    action: 'SYSTEM_DOCUMENT_PREFIXES_UPDATED',
    entityType: 'system_settings',
    moduleKey: 'admin',
    summary: 'Belge ön ekleri güncellendi',
    metadata: { actorUserId: userId, before, after, reason },
    ipAddress
  });

  return after;
}

module.exports = {
  DocumentPrefixesError,
  getDocumentPrefixes,
  updateDocumentPrefixes,
  PREFIX_KEYS,
  MIN_REASON_LEN
};
