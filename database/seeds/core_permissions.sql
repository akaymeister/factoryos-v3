-- Core permission katalog seed (Gate 1 minimum)

INSERT INTO permissions (perm_key, name, description, module_key) VALUES
  ('module.core', 'Çekirdek modül', 'Ana sayfa ve platform kabuğu', 'core'),
  ('core.home.view', 'Ana sayfa', 'Home hub görüntüleme', 'core'),
  ('module.admin', 'Admin modülü', 'Yönetim paneli modül kapısı', 'admin'),
  ('admin.hub.view', 'Admin hub görüntüleme', 'Yönetim paneli ana sayfa', 'admin'),
  ('admin.registry.view', 'Registry görüntüleme', 'Modül/sayfa registry listesi', 'admin'),
  ('admin.registry.manage', 'Registry yönetimi', 'Registry düzenleme', 'admin'),
  ('admin.users.view', 'Kullanıcı listesi', 'Kullanıcıları görüntüleme', 'admin'),
  ('admin.users.manage', 'Kullanıcı yönetimi', 'Kullanıcı CRUD', 'admin'),
  ('admin.permissions.view', 'İzin matrisi görüntüleme', 'Rol/pozisyon izinleri', 'admin'),
  ('admin.permissions.manage', 'İzin yönetimi', 'Rol/pozisyon izin atama', 'admin'),
  ('admin.settings.view', 'Ayarları görüntüleme', 'Sistem ayarları', 'admin'),
  ('admin.settings.manage', 'Ayar yönetimi', 'Sistem ayarlarını düzenleme', 'admin'),
  ('admin.migrations.view', 'Migration durumu', 'Migration paneli görüntüleme', 'admin'),
  ('admin.migrations.run', 'Migration çalıştırma', 'Panel/CLI migration run', 'admin'),
  ('admin.backup.view', 'Yedek listesi', 'Backup kayıtlarını görüntüleme', 'admin'),
  ('admin.backup.manage', 'Yedek yönetimi', 'Manuel backup oluşturma', 'admin'),
  ('admin.logs.view', 'Denetim kayıtları', 'Activity log görüntüleme', 'admin'),
  ('system.money.view', 'Para birimi ayarları görüntüleme', 'Ülke/para birimi foundation read', 'admin'),
  ('system.money.manage', 'Para birimi ayarları yönetimi', 'Ülke/para birimi ayar düzenleme (Gate 3A.2+)', 'admin')
ON DUPLICATE KEY UPDATE
  name = VALUES(name),
  description = VALUES(description),
  module_key = VALUES(module_key);
