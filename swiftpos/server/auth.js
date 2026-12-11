const jwt = require('jsonwebtoken');
const { get, getSetting } = require('./db');

function permsFor(role) {
  const r = get('SELECT permissions FROM roles WHERE name=?', [role]);
  return r ? JSON.parse(r.permissions) : [];
}
const sign = user => jwt.sign({ id: user.id }, getSetting('secret'), { expiresIn: '12h' });

// Users are re-read on every request so role changes and deactivation take effect immediately.
function verify(token) {
  const { id } = jwt.verify(token, getSetting('secret'));
  const u = get('SELECT id, name, username, role, active FROM users WHERE id=?', [id]);
  if (!u || !u.active) throw new Error('inactive');
  u.permissions = permsFor(u.role);
  return u;
}

// auth()            -> any signed-in user
// auth('a', 'b')    -> signed in AND has at least one of the listed permissions
function auth(...need) {
  return (req, res, next) => {
    try {
      req.user = verify((req.headers.authorization || '').replace(/^Bearer /, ''));
    } catch {
      return res.status(401).json({ error: 'Sign in again to continue.' });
    }
    if (need.length && !need.some(p => req.user.permissions.includes(p))) {
      return res.status(403).json({ error: "Your role doesn't allow this." });
    }
    next();
  };
}

module.exports = { auth, sign, verify, permsFor };
