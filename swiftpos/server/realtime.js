// Socket.IO relay between registers, customer displays and live admin dashboards.
const { verify } = require('./auth');
const carts = new Map(); // last cart per register, so a display that (re)connects catches up instantly
const regId = r => String(r || '1').slice(0, 20);

function attach(io) {
  io.on('connection', socket => {
    let user = null;
    try { if (socket.handshake.auth?.token) user = verify(socket.handshake.auth.token); } catch { /* anonymous (display) */ }
    if (user?.permissions.includes('reports')) socket.join('admin');

    socket.on('display:join', reg => {
      const r = regId(reg);
      socket.join('display:' + r);
      socket.emit('cart:update', carts.get(r) || { items: [] });
    });

    socket.on('cart:update', state => {
      if (!user?.permissions.includes('pos') || typeof state !== 'object') return;
      const r = regId(state.register);
      carts.set(r, state);
      io.to('display:' + r).emit('cart:update', state);
    });
  });
}

module.exports = { attach, carts, regId };
