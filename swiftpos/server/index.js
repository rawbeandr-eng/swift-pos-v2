const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const db = require('./db');
const realtime = require('./realtime');

async function start({ port = Number(process.env.PORT) || 3000, host = process.env.HOST || '0.0.0.0' } = {}) {
  await db.init();
  const app = express();
  const server = http.createServer(app);
  const io = new Server(server);

  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback'); // correct client IPs behind Cloudflare Tunnel / reverse proxies on the same host
  app.use(express.json({ limit: '2mb' }));
  app.use('/uploads', express.static(db.UPLOAD_DIR, { maxAge: '1h' }));
  app.use('/api', require('./routes')(io));
  app.use(express.static(path.join(__dirname, '..', 'public')));
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    const dup = /UNIQUE constraint failed: \w+\.(\w+)/.exec(err.message || '');
    if (dup) return res.status(409).json({ error: `That ${dup[1].replace('_hash', '').replace('_', ' ')} is already in use.` });
    if (!err.expose) console.error(err);
    res.status(err.status || 500).json({ error: err.expose ? err.message : 'Something went wrong on the server. Check the server log.', ...(err.expose ? err.info : {}) });
  });
  realtime.attach(io);

  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); });
  console.log(`SwiftPOS running → http://localhost:${port}  (data: ${db.DATA_DIR})`);
  return { server, io, port };
}

module.exports = { start };

if (require.main === module) {
  start().catch(e => { console.error(e.code === 'EADDRINUSE' ? `Port already in use. Set PORT=xxxx and retry.` : e); process.exit(1); });
  const stop = () => { db.saveNow(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
