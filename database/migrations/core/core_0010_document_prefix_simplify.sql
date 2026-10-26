-- core_0010_document_prefix_simplify.sql
-- Resmi 4 prefix key; eski keylerden veri taşıma (UI göstermez)

INSERT INTO system_settings (setting_key, setting_value, value_type, description)
SELECT 'purchase_prefix',
  COALESCE(
    NULLIF((SELECT setting_value FROM system_settings s WHERE s.setting_key = 'purchase_prefix' LIMIT 1), ''),
    NULLIF((SELECT setting_value FROM system_settings s WHERE s.setting_key = 'purchase_order_prefix' LIMIT 1), ''),
    NULLIF((SELECT setting_value FROM system_settings s WHERE s.setting_key = 'purchase_request_prefix' LIMIT 1), ''),
    'PO'
  ),
  'string', 'Satınalma ön eki'
WHERE NOT EXISTS (SELECT 1 FROM system_settings WHERE setting_key = 'purchase_prefix');

INSERT INTO system_settings (setting_key, setting_value, value_type, description)
SELECT 'stock_prefix',
  COALESCE(
    NULLIF((SELECT setting_value FROM system_settings s WHERE s.setting_key = 'stock_prefix' LIMIT 1), ''),
    NULLIF((SELECT setting_value FROM system_settings s WHERE s.setting_key = 'stock_entry_prefix' LIMIT 1), ''),
    NULLIF((SELECT setting_value FROM system_settings s WHERE s.setting_key = 'stock_exit_prefix' LIMIT 1), ''),
    NULLIF((SELECT setting_value FROM system_settings s WHERE s.setting_key = 'goods_receipt_prefix' LIMIT 1), ''),
    'STK'
  ),
  'string', 'Stok ön eki'
WHERE NOT EXISTS (SELECT 1 FROM system_settings WHERE setting_key = 'stock_prefix');

INSERT INTO system_settings (setting_key, setting_value, value_type, description)
SELECT 'project_prefix',
  COALESCE(
    NULLIF((SELECT setting_value FROM system_settings s WHERE s.setting_key = 'project_prefix' LIMIT 1), ''),
    'PRJ'
  ),
  'string', 'Proje ön eki'
WHERE NOT EXISTS (SELECT 1 FROM system_settings WHERE setting_key = 'project_prefix');

INSERT INTO system_settings (setting_key, setting_value, value_type, description)
SELECT 'payment_prefix',
  COALESCE(
    NULLIF((SELECT setting_value FROM system_settings s WHERE s.setting_key = 'payment_prefix' LIMIT 1), ''),
    'PAY'
  ),
  'string', 'Ödeme ön eki'
WHERE NOT EXISTS (SELECT 1 FROM system_settings WHERE setting_key = 'payment_prefix');
