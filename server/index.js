import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import pg from 'pg';
import { Server } from 'socket.io';

const { Pool } = pg;
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: process.env.CLIENT_ORIGIN || true, credentials: true } });
const pool = process.env.DATABASE_URL ? new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false }) : null;
const JWT_SECRET = process.env.JWT_SECRET || 'local-development-secret-change-me';
app.use(cors({ origin: process.env.CLIENT_ORIGIN || true }));
app.use(express.json({ limit: '10mb' }));

async function query(text, params = []) { if (!pool) throw new Error('Database is not configured. Add DATABASE_URL.'); return pool.query(text, params); }
async function initDb() {
  if (!pool) return;
  await query(`CREATE TABLE IF NOT EXISTS users (id SERIAL PRIMARY KEY, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT now());
  CREATE TABLE IF NOT EXISTS conversations (id SERIAL PRIMARY KEY, title TEXT, is_group BOOLEAN DEFAULT false, created_at TIMESTAMPTZ DEFAULT now());
  CREATE TABLE IF NOT EXISTS members (conversation_id INTEGER REFERENCES conversations(id) ON DELETE CASCADE, user_id INTEGER REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY(conversation_id,user_id));
  CREATE TABLE IF NOT EXISTS messages (id BIGSERIAL PRIMARY KEY, conversation_id INTEGER REFERENCES conversations(id) ON DELETE CASCADE, sender_id INTEGER REFERENCES users(id), body TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT now());
  CREATE INDEX IF NOT EXISTS messages_conversation_idx ON messages(conversation_id, id);`);
}
function auth(req, res, next) { const token = (req.headers.authorization || '').replace(/^Bearer /, ''); try { req.user = jwt.verify(token, JWT_SECRET); next(); } catch { res.status(401).json({ error: 'Please sign in again.' }); } }
app.get('/api/health', (_req, res) => res.json({ ok: true, database: Boolean(pool) }));
app.post('/api/auth/register', async (req, res) => { try { const username = String(req.body.username || '').trim().toLowerCase(); const password = String(req.body.password || ''); if (!/^[a-z0-9_]{3,24}$/.test(username) || password.length < 8) return res.status(400).json({ error: 'Use a 3–24 character username and a password of at least 8 characters.' }); const hash = await bcrypt.hash(password, 12); const result = await query('INSERT INTO users(username,password_hash) VALUES($1,$2) RETURNING id,username', [username, hash]); const user = result.rows[0]; res.json({ token: jwt.sign(user, JWT_SECRET, { expiresIn: '14d' }), user }); } catch (e) { res.status(400).json({ error: e.code === '23505' ? 'That username is already taken.' : e.message }); } });
app.post('/api/auth/login', async (req, res) => { try { const username = String(req.body.username || '').trim().toLowerCase(); const result = await query('SELECT * FROM users WHERE username=$1', [username]); const row = result.rows[0]; if (!row || !(await bcrypt.compare(String(req.body.password || ''), row.password_hash))) return res.status(401).json({ error: 'Incorrect username or password.' }); const user = { id: row.id, username: row.username }; res.json({ token: jwt.sign(user, JWT_SECRET, { expiresIn: '14d' }), user }); } catch (e) { res.status(500).json({ error: e.message }); } });
app.get('/api/users', auth, async (req, res) => { const term = String(req.query.q || '').trim().toLowerCase(); if (!term) return res.json([]); const r = await query('SELECT id,username FROM users WHERE username LIKE $1 AND id<>$2 ORDER BY username LIMIT 12', [`%${term}%`, req.user.id]); res.json(r.rows); });
app.get('/api/conversations', auth, async (req, res) => { const r = await query(`SELECT c.id,c.title,c.is_group, (SELECT m.body FROM messages m WHERE m.conversation_id=c.id ORDER BY m.id DESC LIMIT 1) AS last_message, (SELECT u.username FROM members mm JOIN users u ON u.id=mm.user_id WHERE mm.conversation_id=c.id AND mm.user_id<>$1 LIMIT 1) AS other_user, (SELECT mm.user_id FROM members mm WHERE mm.conversation_id=c.id AND mm.user_id<>$1 LIMIT 1) AS other_id FROM conversations c JOIN members mine ON mine.conversation_id=c.id AND mine.user_id=$1 ORDER BY c.id DESC`, [req.user.id]); res.json(r.rows); });
app.post('/api/conversations', auth, async (req, res) => { try { const other = Number(req.body.userId); if (!other || other === req.user.id) return res.status(400).json({ error: 'Choose another user.' }); const found = await query(`SELECT c.id FROM conversations c JOIN members a ON a.conversation_id=c.id AND a.user_id=$1 JOIN members b ON b.conversation_id=c.id AND b.user_id=$2 WHERE c.is_group=false LIMIT 1`, [req.user.id, other]); if (found.rows[0]) return res.json({ id: found.rows[0].id }); const u = await query('SELECT id FROM users WHERE id=$1', [other]); if (!u.rows[0]) return res.status(404).json({ error: 'User not found.' }); const c = await query('INSERT INTO conversations DEFAULT VALUES RETURNING id'); await query('INSERT INTO members(conversation_id,user_id) VALUES($1,$2),($1,$3)', [c.rows[0].id, req.user.id, other]); res.json({ id: c.rows[0].id }); } catch (e) { res.status(500).json({ error: e.message }); } });
app.get('/api/conversations/:id/messages', auth, async (req, res) => { const id = Number(req.params.id); const member = await query('SELECT 1 FROM members WHERE conversation_id=$1 AND user_id=$2', [id, req.user.id]); if (!member.rows[0]) return res.sendStatus(403); const r = await query('SELECT m.id,m.body,m.created_at,u.id AS sender_id,u.username FROM messages m JOIN users u ON u.id=m.sender_id WHERE m.conversation_id=$1 ORDER BY m.id DESC LIMIT 100', [id]); res.json(r.rows.reverse()); });
const online = new Map();
io.use((socket, next) => { try { socket.user = jwt.verify(socket.handshake.auth?.token, JWT_SECRET); next(); } catch { next(new Error('unauthorized')); } });
io.on('connection', socket => { const uid = socket.user.id; online.set(uid, socket.id); io.emit('presence', { userId: uid, online: true }); socket.on('join', async conversationId => { const m = await query('SELECT 1 FROM members WHERE conversation_id=$1 AND user_id=$2', [Number(conversationId), uid]); if (m.rows[0]) socket.join(`conversation:${conversationId}`); }); socket.on('message', async ({ conversationId, body }) => { const text = String(body || '').trim().slice(0, 5000); if (!text) return; const id = Number(conversationId); const m = await query('SELECT 1 FROM members WHERE conversation_id=$1 AND user_id=$2', [id, uid]); if (!m.rows[0]) return; const r = await query('INSERT INTO messages(conversation_id,sender_id,body) VALUES($1,$2,$3) RETURNING id,body,created_at', [id, uid, text]); const payload = { ...r.rows[0], sender_id: uid, username: socket.user.username }; io.to(`conversation:${id}`).emit('message', payload); }); socket.on('typing', ({ conversationId, typing }) => socket.to(`conversation:${conversationId}`).emit('typing', { userId: uid, username: socket.user.username, typing: Boolean(typing) })); socket.on('call:signal', ({ to, data }) => { const target = online.get(Number(to)); if (target) io.to(target).emit('call:signal', { from: uid, username: socket.user.username, data }); }); socket.on('disconnect', () => { online.delete(uid); io.emit('presence', { userId: uid, online: false }); }); });
const __dirname = path.dirname(fileURLToPath(import.meta.url));
if (process.env.NODE_ENV === 'production') { app.use(express.static(path.join(__dirname, '../dist'))); app.get('*', (_req, res) => res.sendFile(path.join(__dirname, '../dist/index.html'))); }
const port = process.env.PORT || 10000;
initDb().then(() => server.listen(port, () => console.log(`Teleclone listening on ${port}`))).catch(err => { console.error('Database initialization failed:', err); process.exit(1); });
