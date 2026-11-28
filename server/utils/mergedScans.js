const { Scan } = require('../models/Scan');

const CACHE_MS = 5000;
let cachedScans = [];
let cachedAt = 0;
let pendingFetch = null;

// QR-Scan and QR-App both hold scan records. The dashboard must show one combined,
// deduplicated list so older QR-App scans are not invisible.
async function fetchQrAppScans() {
  const baseUrl = process.env.QR_APP_API_URL;
  if (!baseUrl) return [];
  if (cachedScans.length && Date.now() - cachedAt < CACHE_MS) return cachedScans;
  if (pendingFetch) return pendingFetch;

  pendingFetch = (async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(`${baseUrl}/api/scans?limit=1000`, {
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`QR App returned ${res.status}`);
      const data = await res.json();
      cachedScans = (data.scans || []).map(s => ({
        _id: s._id,
        qrValue: s.qrValue,
        timeSlot: s.timeSlot,
        scannedAt: s.scannedAt,
        scanDate: s.scanDate || new Date(s.scannedAt).toISOString().slice(0, 10),
        scannedBy: s.scannedBy || 'anonymous',
        scannedByName: s.scannedByName || s.scannedBy || 'anonymous',
        source: 'qr-app',
      }));
      cachedAt = Date.now();
      return cachedScans;
    } catch (err) {
      console.warn('QR App scan fetch failed:', err.message);
      return cachedScans; // stale data is better than an empty table
    } finally {
      clearTimeout(timeout);
      pendingFetch = null;
    }
  })();

  return pendingFetch;
}

const scanKey = (s) => [
  String(s.qrValue || ''),
  s.scannedAt ? new Date(s.scannedAt).toISOString() : '',
  String(s.timeSlot || ''),
  String(s.scannedByName || s.scannedBy || 'anonymous'),
].join('|');

async function getMergedScans({ slot = 'all', q = '' } = {}) {
  const local = await Scan.findAll({ page: 1, limit: 100000, slot: 'all', q: '' });
  const remote = await fetchQrAppScans();

  // QR-App stores the account id for scans synced from QR-Scan; map it back to the
  // human-readable name already stored locally.
  const nameById = new Map(
    local.scans
      .filter(s => s.scannedBy && s.scannedByName)
      .map(s => [String(s.scannedBy), s.scannedByName])
  );

  const seen = new Set();
  const merged = [];
  for (const raw of [...local.scans, ...remote]) {
    const s = {
      ...raw,
      scannedByName: nameById.get(String(raw.scannedBy)) || raw.scannedByName || raw.scannedBy || 'anonymous',
    };
    const key = scanKey(s);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(s);
  }

  merged.sort((a, b) => new Date(b.scannedAt) - new Date(a.scannedAt));
  return merged.filter(s => {
    if (slot && slot !== 'all' && s.timeSlot !== slot) return false;
    if (q && !String(s.qrValue || '').toLowerCase().includes(String(q).toLowerCase())) return false;
    return true;
  });
}

function getMergedAnalytics(scans) {
  const bySlot = { morning: 0, afternoon: 0, evening: 0, night: 0 };
  const uniqueQRs = new Set();
  const scanners = new Set();
  const byScannerMap = new Map();

  for (const s of scans) {
    if (Object.prototype.hasOwnProperty.call(bySlot, s.timeSlot)) bySlot[s.timeSlot] += 1;
    if (s.qrValue) uniqueQRs.add(s.qrValue);
    const name = String(s.scannedByName || s.scannedBy || 'anonymous');
    scanners.add(name);
    byScannerMap.set(name, (byScannerMap.get(name) || 0) + 1);
  }

  const byScanner = [...byScannerMap.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);

  return {
    total: scans.length,
    bySlot,
    uniqueQRs: uniqueQRs.size,
    totalUsers: scanners.size,
    byScanner,
  };
}

module.exports = { getMergedScans, getMergedAnalytics };
