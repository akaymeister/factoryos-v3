'use strict';

const path = require('path');
const express = require('express');
const session = require('express-session');
const cookieParser = require('cookie-parser');

const env = require('./config/env');
const authRoutes = require('./routes/authRoutes');
const publicRoutes = require('./routes/publicRoutes');
const navRoutes = require('./routes/navRoutes');
const adminRoutes = require('./routes/adminRoutes');
const systemRoutes = require('./routes/systemRoutes');
const projectsRoutes = require('./routes/projectsRoutes');
const stockRoutes = require('./routes/stockRoutes');
const purchasingRoutes = require('./routes/purchasingRoutes');
const hrRoutes = require('./routes/hrRoutes');
const hrPhotoRoutes = require('./routes/hrPhotoRoutes');
const hrDocumentRoutes = require('./routes/hrDocumentRoutes');
const notificationsRoutes = require('./routes/notificationsRoutes');

const companyLogoRoutes = require('./routes/companyLogoRoutes');
const { shutdownRemoteAccess } = require('./services/remoteAccessRuntimeService');
const { syncDueCompensation } = require('./services/hrSalaryMonthService');
const { fiscalContext, FiscalError } = require('./services/fiscalPeriodGuard');

const app = express();
const publicDir = path.join(__dirname, '../frontend/public');
const uiDir = path.join(__dirname, '../packages/ui');

app.use(cookieParser());
app.use(
  session({
    name: 'fos.sid',
    secret: env.sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: env.nodeEnv === 'production',
      maxAge: env.sessionMaxAgeMs
    }
  })
);

// Logo binary upload — JSON body limitine takılmaması için ayrı route (max 2 MB)
app.use('/api/admin/settings/company/logo', companyLogoRoutes);
app.use('/api/hr/employee-photo', hrPhotoRoutes);
app.use('/api/hr/employee-documents', hrDocumentRoutes);
app.use('/api/projects/documents', require('./routes/projectDocumentRoutes'));
app.use('/api/finance/bill-files', require('./routes/financeBillFileRoutes'));

const jsonDefault = express.json({ limit: '100kb' });
const jsonLineAttachment = express.json({ limit: '16mb' });
const jsonEmployeeImport = express.json({ limit: '2mb' });
app.use((req, res, next) => {
  if (req.method === 'POST' && req.path === '/api/purchasing/line-attachment') {
    return jsonLineAttachment(req, res, next);
  }
  if (req.method === 'POST' && req.path.startsWith('/api/hr/employees/import/')) {
    return jsonEmployeeImport(req, res, next);
  }
  return jsonDefault(req, res, next);
});
app.use(express.urlencoded({ extended: true, limit: '100kb' }));
app.use(fiscalContext);

app.use('/packages/ui', express.static(uiDir));
app.use('/locales', express.static(path.join(publicDir, 'locales')));
app.use(express.static(publicDir));

// Operasyon verisi tarayıcı önbelleğinden dönmemeli. Her API okuması güncel DB durumunu alır.
app.use('/api', (_req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  next();
});

app.use('/api/public', publicRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/nav', navRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/system', systemRoutes);
app.use('/api/projects', projectsRoutes);
app.use('/api/factory', require('./routes/factoryRoutes'));
app.use('/api/stock', stockRoutes);
app.use('/api/purchasing', purchasingRoutes);
app.use('/api/hr', hrRoutes);
app.use('/api/notifications', notificationsRoutes);
app.use('/api/approvals', require('./routes/approvalsRoutes'));
app.use('/api/finance', require('./routes/financeRoutes'));
app.use('/api/companies', require('./routes/companyRoutes'));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, version: '0.1.0-gate1' });
});

app.use((err, req, res, _next) => {
  if (err.type === 'entity.too.large' || err.status === 413) {
    const url = String(req.originalUrl || '');
    let message = 'İstek gövdesi çok büyük.';
    if (url.includes('/company/logo')) message = 'Logo dosyası çok büyük. Maksimum 2 MB.';
    else if (url.includes('/line-attachment')) {
      message = 'Dosya çok büyük. Görsel en fazla 5 MB, PDF en fazla 10 MB olabilir.';
    }
    return res.status(413).json({ error: 'PAYLOAD_TOO_LARGE', message });
  }
  if (err instanceof FiscalError) {
    return res.status(err.status).json(err.body());
  }
  console.error(err);
  res.status(500).json({ error: 'INTERNAL', message: err.message });
});

const COMPENSATION_SYNC_MS = 60 * 60 * 1000;

function runCompensationSync() {
  syncDueCompensation().catch((err) => console.error('Zam senkronu başarısız:', err.message));
}

app.listen(env.port, () => {
  console.log(`FactoryOS V3 API + shell → http://localhost:${env.port}`);
  runCompensationSync();
  setInterval(runCompensationSync, COMPENSATION_SYNC_MS).unref();
}).on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(
      `Port ${env.port} zaten kullanımda. Önce: npm run stop — ardından npm start veya npm run dev`
    );
  } else {
    console.error('Sunucu başlatılamadı:', err.message);
  }
  process.exit(1);
});

function gracefulShutdown() {
  shutdownRemoteAccess().finally(() => process.exit(0));
}

process.on('SIGINT', gracefulShutdown);
process.on('SIGTERM', gracefulShutdown);

module.exports = app;
