const jwt = require('jsonwebtoken');

function createAccessToken(userId, secret, expiresIn) {
  return jwt.sign(
    { sub: userId },
    secret,
    { algorithm: 'HS256', expiresIn }
  );
}

function isPublicApiRequest(req) {
  return req.method === 'OPTIONS'
    || (req.method === 'GET' && ['/health', '/push/public-key'].includes(req.path))
    || (req.method === 'POST' && req.path === '/auth/login')
    || (req.method === 'GET' && /^\/tasks\/public\/[^/]+$/.test(req.path));
}

function createAuthMiddleware(User, secret) {
  return async (req, res, next) => {
    if (isPublicApiRequest(req)) return next();

    const authorization = req.headers.authorization;
    const match = typeof authorization === 'string' && authorization.match(/^Bearer\s+(.+)$/i);
    if (!match) {
      return res.status(401).json({ message: 'Se requiere un token Bearer válido.' });
    }

    let payload;
    try {
      payload = jwt.verify(match[1], secret, { algorithms: ['HS256'] });
    } catch {
      return res.status(401).json({ message: 'Token inválido o vencido.' });
    }

    if (!payload || typeof payload !== 'object' || typeof payload.sub !== 'string') {
      return res.status(401).json({ message: 'Token inválido o vencido.' });
    }

    try {
      const user = await User.findById(payload.sub)
        .select('-password -salt -pushSubscriptions')
        .populate('companies', 'name');
      if (!user) return res.status(401).json({ message: 'La cuenta del token ya no existe.' });

      req.authUser = user;
      next();
    } catch (error) {
      console.error('Error al validar la sesión:', error);
      res.status(500).json({ message: 'No se pudo validar la sesión.' });
    }
  };
}

function requireAdmin(req, res, next) {
  if (req.authUser?.role !== 'admin') {
    return res.status(403).json({ message: 'Se requiere una cuenta administradora.' });
  }
  next();
}

module.exports = { createAccessToken, createAuthMiddleware, requireAdmin };
