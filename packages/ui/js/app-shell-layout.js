'use strict';

export function renderAppShellLayout({
  breadcrumbI18nKey,
  contentHtml,
  includeEntityModal = true
} = {}) {
  document.body.innerHTML = `
    <div class="fos-app">
      <aside class="fos-sidebar">
        <div class="fos-brand">
          <div class="fos-brand-mark">
            <div class="fos-brand-icon">FO</div>
            <div class="fos-brand-text">
              <strong data-i18n="app.name">FactoryOS V3</strong>
              <span data-i18n="footer.gate">Gate 1 · Çekirdek iskelet</span>
            </div>
          </div>
        </div>
        <nav class="fos-nav" id="fosNav"></nav>
        <div class="fos-sidebar-foot">FactoryOS V3</div>
      </aside>
      <div class="fos-main">
        <header class="fos-topbar">
          <div class="fos-topbar-start">
            <button type="button" class="fos-sidebar-toggle" id="fosSidebarToggle" aria-label="Sidebar">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 18l-6-6 6-6"/></svg>
            </button>
            <div class="fos-breadcrumb"><strong data-i18n="${breadcrumbI18nKey || 'app.name'}"></strong></div>
            <span class="fos-badge-super" id="fosSuperBadge" hidden data-i18n="badge.super_admin">Süper Yönetim</span>
          </div>
          <div class="fos-topbar-actions" id="fosTopbarActions">
            <div class="fos-lang" id="fosLangSwitcher"></div>
            <div class="fos-shell-control fos-notify-wrap">
              <button type="button" class="fos-notify-btn" id="fosNotifyBtn" aria-expanded="false" aria-haspopup="true" data-i18n-title="shell.notifications.title">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
                <span class="fos-notify-badge" id="fosNotifyBadge" hidden>0</span>
              </button>
              <div class="fos-dropdown fos-notify-panel" id="fosNotifyPanel" hidden role="menu">
                <div class="fos-dropdown-header" data-i18n="shell.notifications.title">Bildirimler</div>
                <p class="fos-dropdown-empty" data-i18n="shell.notifications.empty">Şu anda yeni bildirim yok</p>
              </div>
            </div>
            <div class="fos-shell-control fos-user-menu-wrap">
              <button type="button" class="fos-user-menu-trigger" id="fosUserMenuTrigger" aria-expanded="false" aria-haspopup="true">
                <span class="fos-avatar" id="fosAvatar">--</span>
                <span class="fos-user-menu-name" id="fosUserMenuName"></span>
                <svg class="fos-user-menu-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
              </button>
              <div class="fos-dropdown fos-user-menu" id="fosUserMenu" hidden role="menu">
                <button type="button" class="fos-dropdown-item" data-shell-action="profile" data-i18n="shell.user_menu.profile">Profilim</button>
                <a href="/change-password.html" class="fos-dropdown-item" data-i18n="shell.user_menu.change_password">Şifre değiştir</a>
                <button type="button" class="fos-dropdown-item" data-shell-action="notifications" data-i18n="shell.user_menu.notifications">Bildirimler</button>
                <div class="fos-dropdown-divider"></div>
                <button type="button" class="fos-dropdown-item fos-dropdown-item-danger" data-shell-action="logout" data-i18n="shell.user_menu.logout">Çıkış</button>
              </div>
            </div>
          </div>
        </header>
        <main class="fos-content">${contentHtml || ''}</main>
      </div>
    </div>
    <div class="fos-locale-toast" id="fosLocaleToast" hidden role="status"></div>
    ${includeEntityModal ? `
      <div class="fos-modal-backdrop" id="entityEditModalBackdrop" hidden></div>
      <div class="fos-modal" id="entityEditModal" hidden role="dialog" aria-labelledby="entityEditModalTitle" aria-modal="true">
        <div class="fos-modal-header">
          <h2 id="entityEditModalTitle"></h2>
          <button type="button" class="fos-btn fos-btn-ghost fos-btn-sm" id="entityEditModalClose" data-i18n="common.close">Kapat</button>
        </div>
        <div class="fos-modal-body">
          <p id="entityEditModalError" class="fos-alert fos-alert-error" hidden></p>
          <div id="entityEditModalBody"></div>
        </div>
        <div class="fos-modal-footer">
          <button type="button" class="fos-btn fos-btn-secondary" id="entityEditModalCancel" data-i18n="common.cancel">İptal</button>
          <button type="button" class="fos-btn fos-btn-primary" id="entityEditModalSave" data-i18n="common.save">Kaydet</button>
        </div>
      </div>
    ` : ''}
    <div class="fos-modal-overlay" id="fosProfileOverlay" hidden>
      <div class="fos-modal fos-profile-placeholder" role="dialog" aria-labelledby="fosProfileTitle">
        <h2 id="fosProfileTitle" data-i18n="shell.profile.placeholder_title">Profil</h2>
        <p data-i18n="shell.profile.placeholder_body">Profil düzenleme yakında eklenecek.</p>
        <button type="button" class="fos-btn fos-btn-secondary" id="fosProfileClose" data-i18n="common.close">Kapat</button>
      </div>
    </div>
  `;
}
