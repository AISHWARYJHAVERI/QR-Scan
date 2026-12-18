const express = require('express');
const Control = require('../models/Control');

const router = express.Router();
const SYNC_KEY = process.env.EVENT_SYNC_KEY || 'qrapp-event-sync-2026';
const TIMEZONE = 'Asia/Kolkata';

const pad = (n) => String(n).padStart(2, '0');

const todayParts = () => {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = {};
  for (const part of formatter.formatToParts(new Date())) {
    if (part.type !== 'literal') parts[part.type] = part.value;
  }
  return parts;
};

const normalizePermissions = (value) => {
  const result = {};
  const put = (aliases, permission) => {
    for (const alias of aliases) {
      const key = String(alias || '').trim().toLowerCase();
      if (key) result[key] = permission;
    }
  };
  if (Array.isArray(value)) {
    for (const item of value) {
      if (!item) continue;
      const permission = {
        scanOverride: !!item.scanOverride,
        pageAccess: !!item.pageAccess,
      };
      put([item.username, item.name, item.phone, item.id, (item.username && item.username.split('@')[0])], permission);
    }
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (!item) continue;
      const permission = {
        scanOverride: !!item.scanOverride,
        pageAccess: !!item.pageAccess,
      };
      put([item.username, item.name, item.phone, key], permission);
    }
  }
  return result;
};

// Called by the QR App server when the Super Admin panel loads, so changes
// made in the Scanner control page are reflected back in the QR App.
router.get('/read-window', async (req, res) => {
  if (req.get('x-sync-key') !== SYNC_KEY) {
    return res.status(401).json({ error: 'Invalid sync key' });
  }

  try {
    const settings = await Control.getSettings();
    const eventDates = Array.isArray(settings.eventDates) ? settings.eventDates : [];
    const days = eventDates.map(value => Number(String(value).slice(8, 10))).filter(n => Number.isInteger(n) && n >= 1 && n <= 31);
    const times = (Array.isArray(settings.slots) ? settings.slots : [])
      .map(slot => `${slot.start}-${slot.end}`);

    res.json({
      ok: true,
      enabled: !!settings.enabled,
      scanningOpen: settings.scanningOpen !== false,
      scanEnabled: settings.scanningOpen !== false, // name used by the QR App
      timeValidationEnabled: settings.timeValidationEnabled !== false,
      days,
      month: Number(settings.eventMonth),
      year: Number(settings.eventYear),
      times,
      slots: Array.isArray(settings.slots) ? settings.slots : [],
      permissions: settings.qrAppPermissions || {},
      eventDates,
      timezone: TIMEZONE,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Called by the QR App server after Event Dates are saved.
// Keeps the scanner window and admin permissions in sync.
router.post('/sync-window', async (req, res) => {
  if (req.get('x-sync-key') !== SYNC_KEY) {
    return res.status(401).json({ error: 'Invalid sync key' });
  }

  const body = req.body || {};

  // QR App Super Admin live switches (it calls the master switch "scanEnabled").
  const switches = {};
  if (typeof body.scanEnabled === 'boolean') switches.scanningOpen = body.scanEnabled;
  if (typeof body.timeValidationEnabled === 'boolean') switches.timeValidationEnabled = body.timeValidationEnabled;
  if (Object.keys(switches).length && body.days === undefined && body.dates === undefined) {
    // A switch press changes only that switch, never the saved schedule.
    try {
      return res.json({ ok: true, settings: await Control.updateSettings(switches) });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  }

  const suppliedDates = Array.isArray(body.dates)
    ? body.dates.map(value => Control.toIsoDate(value)).filter(Boolean)
    : [];
  const days = Array.isArray(body.days) ? body.days.map(Number) : [];

  if (suppliedDates.length !== 4) {
    if (days.length !== 4 || days.some(n => Number.isNaN(n) || n < 1 || n > 31)) {
      return res.status(400).json({ error: 'Provide 4 dates (DD/MM/YYYY) or 4 day numbers (1–31).' });
    }
  }
  const values = suppliedDates.length === 4 ? suppliedDates : days;
  if (new Set(values).size !== 4) {
    return res.status(400).json({ error: 'The 4 event dates must be different.' });
  }

  const times = Array.isArray(body.times) ? body.times.map(String) : [];
  if (times.length && (times.length !== 4 || times.some(t => !/^\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}$/.test(t)))) {
    return res.status(400).json({ error: 'Provide 4 time ranges in HH:mm-HH:mm format.' });
  }

  try {
    const today = todayParts();
    const year = String(body.year || today.year);
    const month = String(body.month || today.month);
    const eventDates = (suppliedDates.length === 4
      ? suppliedDates
      : days.map(d => `${year}-${month}-${pad(d)}`)).sort();
    const startDate = eventDates[0];
    const endDate = eventDates[eventDates.length - 1];

    const patch = {
      startDate,
      endDate,
      eventMonth: Number(month),
      eventYear: Number(year),
      eventDates,
    };
    if (times.length === 4) {
      const current = await Control.getSettings();
      const defs = ['morning', 'afternoon', 'evening', 'night'];
      patch.slots = times.map((range, i) => {
        const [start, end] = range.split(/\s*-\s*/);
        const previous = (current.slots || []).find(s => s && s.key === defs[i]) || {};
        return { key: defs[i], start, end, enabled: previous.enabled !== false };
      });
    }
    if (body.permissions !== undefined) {
      patch.qrAppPermissions = normalizePermissions(body.permissions);
    }

    Object.assign(patch, switches);

    const settings = await Control.updateSettings(patch);
    res.json({ ok: true, startDate, endDate, eventDates, times, timezone: TIMEZONE, settings });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
