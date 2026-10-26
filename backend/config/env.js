'use strict';

require('dotenv').config();

const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT || 3001),
  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'factoryos',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'factoryos_v3'
  },
  sessionSecret: process.env.SESSION_SECRET || 'dev-insecure-change-me',
  sessionMaxAgeMs: Number(process.env.SESSION_MAX_AGE_MS || 8 * 60 * 60 * 1000),
  remoteAccess: {
    enabled: process.env.REMOTE_ACCESS_ENABLED !== 'false',
    cloudflaredPath: process.env.CLOUDFLARED_PATH || '',
    target: process.env.REMOTE_ACCESS_TARGET || `http://127.0.0.1:${Number(process.env.PORT || 3001)}`,
    durationHours: Math.min(Math.max(Number(process.env.REMOTE_ACCESS_DURATION_HOURS) || 4, 1), 24),
    mock: process.env.REMOTE_ACCESS_MOCK === 'true' || process.env.REMOTE_ACCESS_MOCK === '1'
  }
};

module.exports = env;
