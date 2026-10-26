'use strict';

function requireAuth(req, res, next) {
  if (!req.session?.userId) {
    return res.status(401).json({ error: 'UNAUTHORIZED', message: 'Oturum gerekli' });
  }
  next();
}

module.exports = { requireAuth };
