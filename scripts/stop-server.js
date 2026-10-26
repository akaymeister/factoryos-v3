'use strict';
/**
 * FactoryOS dev sunucusunu durdurur (PORT / varsayılan 3001).
 * Windows: arka planda kalan node süreçleri için Ctrl+C yerine kullanın.
 */
require('dotenv').config();

const { execSync } = require('child_process');

const port = String(process.env.PORT || 3001).trim();

function killWindowsPort(p) {
  let out = '';
  try {
    out = execSync(`netstat -ano -p tcp | findstr ":${p}" | findstr LISTENING`, {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore']
    });
  } catch {
    console.log(`Port ${p} üzerinde dinleyen süreç yok.`);
    return;
  }

  const pids = new Set();
  for (const line of out.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const pid = trimmed.split(/\s+/).pop();
    if (pid && /^\d+$/.test(pid) && pid !== '0') pids.add(pid);
  }

  if (!pids.size) {
    console.log(`Port ${p} üzerinde dinleyen süreç yok.`);
    return;
  }

  for (const pid of pids) {
    try {
      execSync(`taskkill /PID ${pid} /F /T`, { stdio: 'ignore' });
      console.log(`Durduruldu: PID ${pid} (port ${p})`);
    } catch {
      console.warn(`PID ${pid} durdurulamadı (zaten kapalı olabilir).`);
    }
  }
}

function killUnixPort(p) {
  try {
    const out = execSync(`lsof -ti tcp:${p}`, { encoding: 'utf8' }).trim();
    if (!out) {
      console.log(`Port ${p} üzerinde dinleyen süreç yok.`);
      return;
    }
    for (const pid of out.split(/\s+/)) {
      if (!pid) continue;
      try {
        process.kill(Number(pid), 'SIGTERM');
        console.log(`Durduruldu: PID ${pid} (port ${p})`);
      } catch {
        console.warn(`PID ${pid} durdurulamadı.`);
      }
    }
  } catch {
    console.log(`Port ${p} üzerinde dinleyen süreç yok.`);
  }
}

if (process.platform === 'win32') killWindowsPort(port);
else killUnixPort(port);
