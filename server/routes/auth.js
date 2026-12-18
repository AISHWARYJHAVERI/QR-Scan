const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Control = require('../models/Control');
const auth = require('../middleware/auth');

const router = express.Router();

// Master scanning switch: while it is OFF only the Super Admin may enter.
const CLOSED = { error: 'Time is over. Scanning is closed.', code: 'SCANNING_CLOSED' };
const isScanningClosed = async () => (await Control.getSettings()).scanningOpen === false;

const MOBILE_PATTERN = /^\d{10,15}$/;

router.post('/register', async (req, res) => {
  try {
    if (await isScanningClosed()) return res.status(403).json(CLOSED);
    const mobile = String(req.body.mobile || '').replace(/\s+/g, '');
    const password = req.body.password;
    if (!mobile || !password) {
      return res.status(400).json({ error: 'Mobile number and password required' });
    }
    if (!MOBILE_PATTERN.test(mobile)) {
      return res.status(400).json({ error: 'Enter a valid mobile number (10–15 digits)' });
    }
    if (await User.findByMobile(mobile)) {
      return res.status(409).json({ error: 'Mobile number already registered' });
    }
    if (await User.findByUsername(mobile)) {
      return res.status(409).json({ error: 'Mobile number already registered' });
    }
    // Only two self-registrations are allowed (Aishwary and admin-created accounts excluded).
    if (await User.countSelfRegistered() >= 2) {
      return res.status(403).json({ error: 'Registration is closed', code: 'REGISTRATION_CLOSED' });
    }
    const hashed = await bcrypt.hash(password, 10);
    const user = await User.create({ mobile, password: hashed, isAdmin: true });
    const token = jwt.sign({ userId: user._id.toString() }, process.env.JWT_SECRET, { expiresIn: '7d' });
    res.status(201).json({
      token,
      user: {
        id: user._id,
        username: user.username,
        mobile: user.mobile,
        email: user.email,
        displayName: user.username,
        isAdmin: !!user.isAdmin,
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/login', async (req, res) => {
  try {
    const identifier = String(req.body.mobile || req.body.email || req.body.username || '').trim();
    const password = req.body.password;
    if (!identifier || !password) {
      return res.status(400).json({ error: 'Username/mobile and password required' });
    }

    // Two privileged logins share the username. The super-admin password always goes
    // to the super-admin page; the admin password enters the main app. A wrong password
    // falls through to the normal user database.
    const controlMatch = await Control.verifyCredentials(identifier, password);
    if (controlMatch) {
      const role = controlMatch.role;
      if (role !== 'super' && await isScanningClosed()) return res.status(403).json(CLOSED);
      const controlUser = await Control.getControlUser(role);
      const token = jwt.sign(
        { userId: controlUser.id, control: true, role },
        process.env.JWT_SECRET,
        { expiresIn: '7d' }
      );
      return res.json({
        token,
        user: controlUser,
        redirect: role === 'super' ? '/control.html' : null,
      });
    }

    const user = await User.findByMobile(identifier)
      || await User.findByEmail(identifier)
      || await User.findByUsername(identifier);
    if (!user) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    const match = await bcrypt.compare(password, user.password);
    if (!match) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    const settings = await Control.getSettings();
    if (settings.scanningOpen === false) return res.status(403).json(CLOSED);
    const permission = (settings.permissions && settings.permissions[user._id.toString()]) || {};
    const token = jwt.sign({ userId: user._id.toString() }, process.env.JWT_SECRET, { expiresIn: '7d' });
    res.json({
      token,
      user: {
        id: user._id,
        username: user.username,
        mobile: user.mobile,
        email: user.email,
        displayName: user.username,
        isAdmin: !!user.isAdmin,
        settingsAccess: !!permission.pageAccess,
        scanOverride: !!permission.scanOverride,
      },
      redirect: null,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/me', auth, async (req, res) => {
  res.json({ user: req.user });
});

router.put('/change-password', auth, async (req, res) => {
  try {
    const { newPassword } = req.body;
    if (!newPassword) {
      return res.status(400).json({ error: 'New password required' });
    }
    if (newPassword.length < 6) {
      return res.status(400).json({ error: 'New password must be at least 6 characters' });
    }
    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }
    const hashed = await bcrypt.hash(newPassword, 10);
    const { getDb } = require('../models/db');
    const { ObjectId } = require('mongodb');
    const db = getDb();
    await db.collection('users').updateOne(
      { _id: new ObjectId(req.user.id) },
      { $set: { password: hashed } }
    );
    res.json({ message: 'Password changed successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
