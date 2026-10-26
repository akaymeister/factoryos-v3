'use strict';

const fs = require('fs');
const path = require('path');
const { withTransaction } = require('../config/db');
const { logActivity } = require('./activityLogService');
const { getSettingValue, upsertSetting } = require('./systemSettingsStore');

const MIN_REASON_LEN = 10;
const MAX_NAME = 255;
const MAX_ADDRESS = 512;
const MAX_PHONE = 64;
const MAX_WEBSITE = 255;
const MAX_LOGO_BYTES = 2 * 1024 * 1024;
const ALLOWED_LOGO_MIME = new Set(['image/png', 'image/jpeg', 'image/webp']);
const LOGO_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

const UPLOAD_DIR = path.join(__dirname, '../../frontend/public/uploads/company');
const PUBLIC_LOGO_PREFIX = '/uploads/company/';

const SETTING_KEYS = {
  companyName: 'company_name',
  address: 'company_address',
  phone: 'company_phone',
  website: 'company_website',
  logoPath: 'company_logo_path'
};

class CompanySettingsError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function validateWebsite(url) {
  if (!url) return '';
  const trimmed = String(url).trim();
  if (trimmed.length > MAX_WEBSITE) {
    throw new CompanySettingsError('VALIDATION', 'Web sitesi çok uzun', 400);
  }
  if (trimmed && !/^https?:\/\/.+/i.test(trimmed) && !/^[a-z0-9.-]+\.[a-z]{2,}/i.test(trimmed)) {
    throw new CompanySettingsError('VALIDATION', 'Web sitesi formatı geçersiz', 400);
  }
  return trimmed;
}

function validateLogoBuffer(buffer, mime) {
  if (!ALLOWED_LOGO_MIME.has(mime)) {
    throw new CompanySettingsError('VALIDATION', 'Logo formatı geçersiz. Desteklenen: png, jpg, webp', 400);
  }
  if (!buffer || buffer.length === 0) {
    throw new CompanySettingsError('VALIDATION', 'Logo dosyası boş', 400);
  }
  if (buffer.length > MAX_LOGO_BYTES) {
    throw new CompanySettingsError('VALIDATION', 'Logo dosyası çok büyük. Maksimum 2 MB.', 400);
  }
  return { mime, buffer, ext: LOGO_EXT[mime] };
}

function saveLogoBuffer(buffer, mime, previousLogoUrl) {
  const parsed = validateLogoBuffer(buffer, mime);
  if (!fs.existsSync(UPLOAD_DIR)) {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  }
  removeLogoFile(previousLogoUrl);
  const filename = `logo-${Date.now()}.${parsed.ext}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, filename), parsed.buffer);
  return `${PUBLIC_LOGO_PREFIX}${filename}`;
}

async function uploadCompanyLogo(userId, buffer, mime, ipAddress = null) {
  const before = await getCompanySettings();
  const newLogoPath = saveLogoBuffer(buffer, mime, before.logoUrl);

  await withTransaction(async (conn) => {
    await upsertSetting(conn, SETTING_KEYS.logoPath, newLogoPath, userId, 'Firma logosu');
  });

  const after = { ...before, logoUrl: newLogoPath };

  await logActivity({
    userId,
    action: 'SYSTEM_COMPANY_LOGO_UPDATED',
    entityType: 'system_settings',
    moduleKey: 'admin',
    summary: 'Firma logosu güncellendi',
    metadata: { actorUserId: userId, before: { logoUrl: before.logoUrl }, after: { logoUrl: newLogoPath } },
    ipAddress
  });

  return after;
}

function removeLogoFile(relativePath) {
  if (!relativePath || !relativePath.startsWith(PUBLIC_LOGO_PREFIX)) return;
  const filename = path.basename(relativePath);
  const full = path.join(UPLOAD_DIR, filename);
  if (fs.existsSync(full)) {
    try {
      fs.unlinkSync(full);
    } catch {
      /* ignore */
    }
  }
}

async function getCompanySettings() {
  const [companyName, address, phone, website, logoPath] = await Promise.all([
    getSettingValue(SETTING_KEYS.companyName),
    getSettingValue(SETTING_KEYS.address),
    getSettingValue(SETTING_KEYS.phone),
    getSettingValue(SETTING_KEYS.website),
    getSettingValue(SETTING_KEYS.logoPath)
  ]);

  return {
    companyName: companyName || '',
    address: address || '',
    phone: phone || '',
    website: website || '',
    logoUrl: logoPath || null
  };
}

async function updateCompanySettings(userId, body, ipAddress = null) {
  const reason = String(body?.reason ?? '').trim();
  if (reason.length < MIN_REASON_LEN) {
    throw new CompanySettingsError('REASON_REQUIRED', 'reason en az 10 karakter olmalı', 400);
  }

  const companyName = String(body.companyName ?? '').trim();
  if (!companyName) {
    throw new CompanySettingsError('VALIDATION', 'Firma adı boş olamaz', 400);
  }
  if (companyName.length > MAX_NAME) {
    throw new CompanySettingsError('VALIDATION', 'Firma adı çok uzun', 400);
  }

  const address = String(body.address ?? '').trim();
  const phone = String(body.phone ?? '').trim();
  const website = validateWebsite(body.website);

  if (address.length > MAX_ADDRESS) {
    throw new CompanySettingsError('VALIDATION', 'Adres çok uzun', 400);
  }
  if (phone.length > MAX_PHONE) {
    throw new CompanySettingsError('VALIDATION', 'Telefon çok uzun', 400);
  }

  const before = await getCompanySettings();
  const after = { ...before, companyName, address, phone, website };

  let newLogoPath = before.logoUrl;
  if (body.removeLogo === true) {
    removeLogoFile(before.logoUrl);
    newLogoPath = null;
    after.logoUrl = null;
  }

  await withTransaction(async (conn) => {
    await upsertSetting(conn, SETTING_KEYS.companyName, companyName, userId, 'Firma adı');
    await upsertSetting(conn, SETTING_KEYS.address, address, userId, 'Firma adresi');
    await upsertSetting(conn, SETTING_KEYS.phone, phone, userId, 'Firma telefonu');
    await upsertSetting(conn, SETTING_KEYS.website, website, userId, 'Firma web sitesi');
    await upsertSetting(conn, SETTING_KEYS.logoPath, newLogoPath || '', userId, 'Firma logosu');
  });

  const changedFields = [];
  for (const key of ['companyName', 'address', 'phone', 'website', 'logoUrl']) {
    if (String(before[key] ?? '') !== String(after[key] ?? '')) {
      changedFields.push(key);
    }
  }

  await logActivity({
    userId,
    action: 'SYSTEM_COMPANY_SETTINGS_UPDATED',
    entityType: 'system_settings',
    moduleKey: 'admin',
    summary: 'Firma bilgileri güncellendi',
    metadata: { actorUserId: userId, before, after, reason, changedFields },
    ipAddress
  });

  return { ...after, changedFields };
}

module.exports = {
  CompanySettingsError,
  getCompanySettings,
  updateCompanySettings,
  uploadCompanyLogo,
  SETTING_KEYS,
  MIN_REASON_LEN,
  MAX_LOGO_BYTES
};
