// Cash drawer on a serial / USB-serial port (e.g. "Prolific PL2303GC USB Serial COM Port (COM3)").
// Uses the `serialport` package when installed; otherwise falls back to PowerShell (Windows) or the
// device file (Linux/macOS), so it still works with zero extra installs.
const fs = require('fs');
const { spawn, spawnSync } = require('child_process');

let SerialPort = null;
try { ({ SerialPort } = require('serialport')); } catch { /* optional dependency not available */ }

const DEFAULT_COMMAND = '1B 70 00 19 FA'; // ESC p 0 25 250: standard ESC/POS "kick drawer pin 2"

function parseCommand(hex) {
  const parts = String(hex || DEFAULT_COMMAND).trim().split(/[\s,]+/).filter(Boolean);
  const bytes = parts.map(h => parseInt(h.replace(/^0x/i, ''), 16));
  if (!bytes.length || bytes.length > 64 || bytes.some(b => Number.isNaN(b) || b < 0 || b > 255)) {
    throw new Error('Drawer command must be hex bytes, for example "1B 70 00 19 FA".');
  }
  return Buffer.from(bytes);
}

function validPort(p) {
  p = String(p || '').trim();
  const ok = process.platform === 'win32' ? /^COM\d{1,3}$/i.test(p) : /^\/dev\/[\w./-]+$/.test(p);
  if (!ok) throw new Error(p ? `"${p}" isn't a serial port name. Use something like COM3 (Windows) or /dev/ttyUSB0 (Linux).` : 'Choose the cash drawer port in Settings → Cash drawer first.');
  return p;
}

const withTimeout = (promise, ms, port) => Promise.race([promise,
  new Promise((_, rej) => setTimeout(() => rej(new Error(`The drawer on ${port} didn't respond within ${ms / 1000} s.`)), ms))]);

function friendly(err, port) {
  const m = String(err?.message || err);
  if (/access denied|busy|EBUSY|resource busy/i.test(m)) return new Error(`${port} is in use by another program (an OPOS/vendor utility or another SwiftPOS window). Close it and try again.`);
  if (/file not found|cannot find|ENOENT|does not exist|not found|no such file/i.test(m)) return new Error(`${port} wasn't found. Check the USB cable and the port number in Device Manager → Ports (COM & LPT).`);
  return new Error(`Couldn't open the drawer on ${port}: ${m}`);
}

// Some USB "drawer trigger" boxes open on a control-line pulse (DTR or RTS) instead of data bytes.
const SIGNALS = { bytes: null, dtr: ['dtr'], rts: ['rts'], both: ['dtr', 'rts'] };

function viaSerialport(path, baudRate, data, lines) {
  return new Promise((resolve, reject) => {
    const sp = new SerialPort({ path, baudRate, autoOpen: false, hupcl: false });
    sp.open(err => {
      if (err) return reject(err);
      if (lines) {
        const on = Object.fromEntries(lines.map(l => [l, true])), off = Object.fromEntries(lines.map(l => [l, false]));
        return sp.set(on, e1 => {
          if (e1) { sp.close(() => {}); return reject(e1); }
          setTimeout(() => sp.set(off, () => sp.close(() => resolve())), 250);
        });
      }
      sp.write(data, werr => {
        if (werr) { sp.close(() => {}); return reject(werr); }
        sp.drain(() => setTimeout(() => sp.close(() => resolve()), 150));
      });
    });
  });
}

function viaPowerShell(port, baud, data, lines) {
  // Port and bytes are validated above, so nothing user-typed reaches the script unchecked.
  const bytes = [...data].map(b => '0x' + b.toString(16).padStart(2, '0')).join(',');
  const pulse = lines ? lines.map(l => `$p.${l === 'dtr' ? 'DtrEnable' : 'RtsEnable'}=$true;`).join(' ') + ' Start-Sleep -Milliseconds 250; ' +
    lines.map(l => `$p.${l === 'dtr' ? 'DtrEnable' : 'RtsEnable'}=$false;`).join(' ') : `$b = [byte[]](${bytes}); $p.Write($b, 0, $b.Length); Start-Sleep -Milliseconds 150;`;
  const script = `$ErrorActionPreference='Stop'; $p = New-Object System.IO.Ports.SerialPort '${port}',${baud},'None',8,'One';
    $p.Open(); ${pulse} $p.Close()`;
  return new Promise((resolve, reject) => {
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { windowsHide: true });
    let errText = '';
    ps.stderr.on('data', d => { errText += d; });
    ps.on('error', reject);
    ps.on('close', code => (code === 0 ? resolve() : reject(new Error(errText.split('\n')[0] || `PowerShell exited with ${code}`))));
  });
}

function viaDevice(port, baud, data) {
  const flag = process.platform === 'darwin' ? '-f' : '-F';
  spawnSync('stty', [flag, port, String(baud), 'raw', '-echo']);
  fs.writeFileSync(port, data);
}

let queue = Promise.resolve(); // one drawer command at a time, even if two sales finish together

function openDrawer({ port, baud, command, signal }) {
  const run = async () => {
    const p = validPort(port), b = Number(baud) || 9600, lines = SIGNALS[signal] || null;
    const data = lines ? null : parseCommand(command);
    try {
      if (SerialPort) await withTimeout(viaSerialport(p, b, data, lines), 4000, p);
      else if (process.platform === 'win32') await withTimeout(viaPowerShell(p, b, data, lines), 10000, p);
      else if (lines) throw new Error('DTR/RTS pulses need the serialport package. Run npm install.');
      else viaDevice(p, b, data);
    } catch (e) { throw /didn't respond|isn't a serial|Choose the/.test(e.message) ? e : friendly(e, p); }
  };
  const job = queue.then(run, run);
  queue = job.catch(() => {});
  return job;
}

async function listPorts() {
  if (SerialPort) {
    try {
      return (await SerialPort.list()).map(p => ({ path: p.path, label: [p.friendlyName || p.manufacturer, p.path].filter(Boolean).join(' · ') }));
    } catch { /* fall through */ }
  }
  if (process.platform === 'win32') {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '[System.IO.Ports.SerialPort]::GetPortNames() -join ","'], { encoding: 'utf8', windowsHide: true });
    return String(r.stdout || '').trim().split(',').filter(Boolean).map(p => ({ path: p, label: p }));
  }
  try {
    return fs.readdirSync('/dev').filter(f => /^(ttyUSB|ttyACM|ttyS\d|cu\.usb|tty\.usb)/.test(f)).map(f => ({ path: '/dev/' + f, label: '/dev/' + f }));
  } catch { return []; }
}

module.exports = { openDrawer, listPorts, DEFAULT_COMMAND, driver: () => (SerialPort ? 'serialport' : process.platform === 'win32' ? 'powershell' : 'device file') };
