const express = require('express');
const path = require('path');
const fs = require('fs');
const { createClient } = require('@supabase/supabase-js');

const app = express();
const port = Number(process.env.PORT) || 10000;

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY;
const SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY;
const APP_URL = process.env.APP_URL || '';

const missingEnv = [
  ['SUPABASE_URL', SUPABASE_URL],
  ['SUPABASE_PUBLISHABLE_KEY', SUPABASE_PUBLISHABLE_KEY],
  ['SUPABASE_SECRET_KEY', SUPABASE_SECRET_KEY]
].filter(([, value]) => !value).map(([name]) => name);

const authOptions = { auth: { persistSession: false, autoRefreshToken: false } };
const supabasePublic = missingEnv.length ? null : createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, authOptions);
const supabaseAdmin = missingEnv.length ? null : createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, authOptions);

app.disable('x-powered-by');
app.use(express.json({ limit: '5mb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

function requireBackend(req, res, next) {
  if (missingEnv.length) {
    return res.status(500).json({ error: 'Backend environment variables missing', missingEnv });
  }
  next();
}

function cleanText(value, max = 120) {
  return String(value || '').trim().slice(0, max);
}

function defaultGameState() {
  return {
    balance: 0,
    tapLevel: 1,
    properties: {},
    companies: {},
    luxury: {},
    stocks: {},
    notifications: [],
    auctions: [],
    aiManager: { employed: false, paused: false, settings: {}, activity: [] },
    income: { rentalTotalEarned: 0, companyTotalEarned: 0, lastAccumulationAt: new Date().toISOString() }
  };
}

async function ensureProfileAndSave(user, profileInput = {}) {
  const profile = {
    id: user.id,
    email: user.email,
    full_name: cleanText(profileInput.fullName || user.user_metadata?.full_name || ''),
    username: cleanText(profileInput.username || user.user_metadata?.username || '', 40) || null
  };
  const { error: profileError } = await supabaseAdmin.from('profiles').upsert(profile, { onConflict: 'id' });
  if (profileError) throw profileError;

  const { data: existing, error: readError } = await supabaseAdmin
    .from('game_saves')
    .select('user_id,state,version,updated_at')
    .eq('user_id', user.id)
    .maybeSingle();
  if (readError) throw readError;
  if (existing) return existing;

  const { data, error } = await supabaseAdmin
    .from('game_saves')
    .insert({ user_id: user.id, state: defaultGameState(), version: 1 })
    .select('user_id,state,version,updated_at')
    .single();
  if (error) throw error;
  return data;
}

async function requireUser(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) return res.status(401).json({ error: 'Login required' });
    const { data, error } = await supabasePublic.auth.getUser(token);
    if (error || !data.user) return res.status(401).json({ error: 'Session expired. Login again.' });
    req.user = data.user;
    next();
  } catch (error) {
    res.status(401).json({ error: 'Session expired. Login again.' });
  }
}

app.get('/api/health', async (req, res) => {
  if (missingEnv.length) {
    return res.json({ ok: false, service: 'general-empire-backend', missingEnv, recordsApi: false });
  }
  const { error } = await supabaseAdmin.from('app_records').select('id').limit(1);
  res.json({
    ok: !error,
    service: 'general-empire-backend',
    missingEnv,
    recordsApi: !error,
    recordsError: error ? error.message : null
  });
});

app.post('/api/auth/signup', requireBackend, async (req, res) => {
  try {
    const email = cleanText(req.body.email, 160).toLowerCase();
    const password = String(req.body.password || '');
    const fullName = cleanText(req.body.fullName);
    const username = cleanText(req.body.username, 40);
    if (!email.includes('@')) return res.status(400).json({ error: 'Enter a valid email' });
    if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
    if (!fullName || !username) return res.status(400).json({ error: 'Full name and username are required' });

    const { data, error } = await supabasePublic.auth.signUp({
      email,
      password,
      options: { data: { full_name: fullName, username } }
    });
    if (error) return res.status(400).json({ error: error.message });
    if (!data.user) return res.status(400).json({ error: 'Signup failed' });

    const save = await ensureProfileAndSave(data.user, { fullName, username });
    res.status(201).json({
      user: { id: data.user.id, email: data.user.email, fullName, username },
      session: data.session,
      save,
      message: data.session ? 'Account created' : 'Account created. Confirm your email, then login.'
    });
  } catch (error) {
    res.status(500).json({ error: error.message || 'Signup failed' });
  }
});

app.post('/api/auth/login', requireBackend, async (req, res) => {
  try {
    const email = cleanText(req.body.email, 160).toLowerCase();
    const password = String(req.body.password || '');
    const { data, error } = await supabasePublic.auth.signInWithPassword({ email, password });
    if (error) return res.status(401).json({ error: error.message });
    const save = await ensureProfileAndSave(data.user);
    const { data: profile } = await supabaseAdmin.from('profiles').select('*').eq('id', data.user.id).single();
    res.json({ user: data.user, profile, session: data.session, save });
  } catch (error) {
    res.status(500).json({ error: error.message || 'Login failed' });
  }
});

app.post('/api/auth/forgot-password', requireBackend, async (req, res) => {
  try {
    const email = cleanText(req.body.email, 160).toLowerCase();
    const options = APP_URL ? { redirectTo: APP_URL } : undefined;
    const { error } = await supabasePublic.auth.resetPasswordForEmail(email, options);
    if (error) return res.status(400).json({ error: error.message });
    res.json({ message: 'Password reset email sent if the account exists.' });
  } catch (error) {
    res.status(500).json({ error: error.message || 'Password reset failed' });
  }
});

app.get('/api/me', requireBackend, requireUser, async (req, res) => {
  const { data: profile, error } = await supabaseAdmin.from('profiles').select('*').eq('id', req.user.id).single();
  if (error) return res.status(500).json({ error: error.message });
  res.json({ user: req.user, profile });
});

app.get('/api/game', requireBackend, requireUser, async (req, res) => {
  try {
    const save = await ensureProfileAndSave(req.user);
    res.json({ save });
  } catch (error) {
    res.status(500).json({ error: error.message || 'Could not load game' });
  }
});

app.put('/api/game', requireBackend, requireUser, async (req, res) => {
  try {
    const state = req.body.state;
    const clientVersion = Number(req.body.version);
    if (!state || typeof state !== 'object' || Array.isArray(state)) {
      return res.status(400).json({ error: 'Game state must be an object' });
    }
    if (JSON.stringify(state).length > 1500000) {
      return res.status(413).json({ error: 'Game state is too large' });
    }
    const current = await ensureProfileAndSave(req.user);
    if (Number.isFinite(clientVersion) && clientVersion !== Number(current.version)) {
      return res.status(409).json({ error: 'Newer save exists', save: current });
    }
    const { data, error } = await supabaseAdmin
      .from('game_saves')
      .update({ state, version: Number(current.version) + 1, updated_at: new Date().toISOString() })
      .eq('user_id', req.user.id)
      .eq('version', current.version)
      .select('user_id,state,version,updated_at')
      .single();
    if (error) return res.status(500).json({ error: error.message });
    res.json({ save: data });
  } catch (error) {
    res.status(500).json({ error: error.message || 'Could not save game' });
  }
});

app.post('/api/transactions', requireBackend, requireUser, async (req, res) => {
  const amount = Number(req.body.amount);
  if (!Number.isFinite(amount)) return res.status(400).json({ error: 'Amount must be a valid number' });
  const row = {
    user_id: req.user.id,
    type: cleanText(req.body.type, 60) || 'game',
    amount,
    details: req.body.details && typeof req.body.details === 'object' ? req.body.details : {}
  };
  const { data, error } = await supabaseAdmin.from('transactions').insert(row).select('*').single();
  if (error) return res.status(500).json({ error: error.message });
  res.status(201).json({ transaction: data });
});

app.get('/api/transactions', requireBackend, requireUser, async (req, res) => {
  const { data, error } = await supabaseAdmin
    .from('transactions')
    .select('*')
    .eq('user_id', req.user.id)
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ transactions: data });
});


// ---------------------------------------------------------------------------
// General Empire records adapter
// The existing frontend already saves through POST "actions" with
// records.list / records.create / records.replace / records.delete.
// This adapter stores those exact records in Supabase, so the frontend,
// mechanism, features and design stay exactly the same.
// ---------------------------------------------------------------------------
const RECORD_COLLECTIONS = new Set([
  'general-empire-accounts',
  'general-empire-progress',
  'general-empire-session'
]);
const SINGLETON_COLLECTIONS = new Set([
  'general-empire-progress',
  'general-empire-session'
]);

function recordError(res, status, message) {
  return res.status(status).json({ error: message });
}

function validRecordValue(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

async function listRecords(collection) {
  const { data, error } = await supabaseAdmin
    .from('app_records')
    .select('id,value,created_at,updated_at')
    .eq('collection', collection)
    .order('created_at', { ascending: true })
    .limit(1000);
  if (error) throw error;
  return data || [];
}

async function findRecord(collection, id) {
  const { data, error } = await supabaseAdmin
    .from('app_records')
    .select('id,value,created_at,updated_at')
    .eq('collection', collection)
    .eq('id', String(id))
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function handleRecordsAction(req, res) {
  try {
    const action = cleanText(req.body?.action, 80);
    const args = req.body?.args && typeof req.body.args === 'object' ? req.body.args : {};
    const collection = cleanText(args.collection, 120);

    if (!RECORD_COLLECTIONS.has(collection)) {
      return recordError(res, 400, 'Unknown record collection');
    }

    if (action === 'records.list') {
      const records = await listRecords(collection);
      return res.json({ data: { records: records.map((r) => ({ id: r.id, value: r.value })) } });
    }

    if (action === 'records.get') {
      if (!args.id) return recordError(res, 400, 'Record id is required');
      const record = await findRecord(collection, args.id);
      return res.json({ data: record ? { id: record.id, value: record.value } : null });
    }

    if (action === 'records.create') {
      if (!validRecordValue(args.value)) return recordError(res, 400, 'Record value must be an object');
      if (JSON.stringify(args.value).length > 4000000) return recordError(res, 413, 'Record is too large');

      const idempotencyKey = cleanText(args.idempotency_key, 240) || null;
      if (idempotencyKey) {
        const { data: existing, error } = await supabaseAdmin
          .from('app_records')
          .select('id,value')
          .eq('collection', collection)
          .eq('idempotency_key', idempotencyKey)
          .maybeSingle();
        if (error) throw error;
        if (existing) return res.json({ data: { id: existing.id, value: existing.value } });
      }

      // Progress and session are single shared records in the existing game mechanism.
      if (SINGLETON_COLLECTIONS.has(collection)) {
        const existingRecords = await listRecords(collection);
        if (existingRecords.length > 0) {
          const existing = existingRecords[0];
          if (collection === 'general-empire-session') {
            const { data, error } = await supabaseAdmin
              .from('app_records')
              .update({ value: args.value, updated_at: new Date().toISOString() })
              .eq('collection', collection)
              .eq('id', existing.id)
              .select('id,value')
              .single();
            if (error) throw error;
            return res.json({ data: { id: data.id, value: data.value } });
          }
          return res.json({ data: { id: existing.id, value: existing.value } });
        }
      }

      // Keep the existing account mechanism, but stop duplicate usernames/emails server-side.
      if (collection === 'general-empire-accounts') {
        const username = cleanText(args.value.username, 80).toLowerCase();
        const email = cleanText(args.value.email, 160).toLowerCase();
        if (!username || !email || !(args.value.passwordHash || args.value.password)) {
          return recordError(res, 400, 'Account record is incomplete');
        }
        const accounts = await listRecords(collection);
        if (accounts.some((r) => cleanText(r.value?.username, 80).toLowerCase() === username)) {
          return recordError(res, 409, 'That username is already taken.');
        }
        if (accounts.some((r) => cleanText(r.value?.email, 160).toLowerCase() === email)) {
          return recordError(res, 409, 'That email already has an account.');
        }
      }

      const { data, error } = await supabaseAdmin
        .from('app_records')
        .insert({ collection, value: args.value, idempotency_key: idempotencyKey })
        .select('id,value')
        .single();
      if (error) throw error;
      return res.status(201).json({ data: { id: data.id, value: data.value } });
    }

    if (action === 'records.replace' || action === 'records.put') {
      if (!args.id) return recordError(res, 400, 'Record id is required');
      if (!validRecordValue(args.value)) return recordError(res, 400, 'Record value must be an object');
      if (JSON.stringify(args.value).length > 4000000) return recordError(res, 413, 'Record is too large');

      const id = cleanText(args.id, 240);
      const existing = await findRecord(collection, id);
      if (existing) {
        const { data, error } = await supabaseAdmin
          .from('app_records')
          .update({ value: args.value, updated_at: new Date().toISOString() })
          .eq('collection', collection)
          .eq('id', id)
          .select('id,value')
          .single();
        if (error) throw error;
        return res.json({ data: { id: data.id, value: data.value } });
      }

      const { data, error } = await supabaseAdmin
        .from('app_records')
        .insert({ id, collection, value: args.value })
        .select('id,value')
        .single();
      if (error) throw error;
      return res.json({ data: { id: data.id, value: data.value } });
    }

    if (action === 'records.delete') {
      if (!args.id) return recordError(res, 400, 'Record id is required');
      const { error } = await supabaseAdmin
        .from('app_records')
        .delete()
        .eq('collection', collection)
        .eq('id', String(args.id));
      if (error) throw error;
      return res.json({ data: true });
    }

    return recordError(res, 400, 'Unknown records action');
  } catch (error) {
    const message = error?.message || 'Records request failed';
    const status = /app_records|relation|schema cache/i.test(message) ? 500 : 500;
    return recordError(res, status, message);
  }
}

app.post('/actions', requireBackend, handleRecordsAction);
app.post('/api/actions', requireBackend, handleRecordsAction);

const publicDir = path.join(__dirname, 'public');
app.use(express.static(publicDir));
app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'API route not found' });
  const frontendCandidates = [
    path.join(publicDir, 'index.html'),
    path.join(__dirname, 'index.html'),
    path.join(__dirname, 'publicindex.html')
  ];
  const indexFile = frontendCandidates.find((file) => fs.existsSync(file));
  if (indexFile) return res.sendFile(indexFile);
  res.send('General Empire backend is running. Add public/index.html to GitHub.');
});

app.listen(port, '0.0.0.0', () => {
  console.log(`General Empire backend listening on ${port}`);
});
