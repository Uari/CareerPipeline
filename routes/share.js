// 공유 링크(소유자) + 공개 열람(/r, /n, /api/public) + 소유자 미리보기(/preview) — 루트에 마운트
// /r/<token>, /n/<token>, /api/public/... 중 server.js 인증 게이트 허용 목록(정확한 패턴)에 있는 것만 공개. 나머지는 로그인 필요.
// 이력서 링크(share_links)와 노트 링크(note_share_links)는 토큰·만료·폐기·열람 기록(share_views) 코드를 공유한다.
const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const db = require('../db');
const { v4: uuidv4 } = require('uuid');
const { cleanItem, links, str, parseJSON, wrap, fail } = require('../resume-schema');
const { SUB_ALIVE } = require('./notes');
const feeds = require('../feeds');

const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || './uploads');
const R_HTML = path.join(__dirname, '..', 'public', 'r.html');
const N_HTML = path.join(__dirname, '..', 'public', 'n.html');
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/; // randomBytes(32) base64url
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CATS = { lang: '언어', framework: '프레임워크', devops: 'DevOps', etc: '기타', soft: '소프트스킬' };
// 브라우저에서 바로 볼 수 있게 허용하는 확장자만. 그 외(html/svg 포함)는 전부 다운로드 강제
const INLINE_TYPES = {
  '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp',
};
const inlineType = name => INLINE_TYPES[path.extname(String(name)).toLowerCase()];
const IMAGE_EXT = /\.(png|jpe?g|gif|webp)$/i;
// 노트 본문 속 소유자용 이미지 URL (공개 응답에서는 토큰 범위 URL로 바꿔 씀)
const NOTE_IMG_RE = /\/api\/notes\/images\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;

// ── 공개 뷰 빌더: 명시적 화이트리스트로만 구성 (주소·생년월일은 절대 포함 안 함) ──
// GitHub/블로그는 사용자명·RSS URL이 설정된 경우만, feeds.js가 가공한 필드만 포함. 실패하면 키 자체가 빠짐
async function buildView(resume, showPhone) {
  const p = (await db.getAsync('SELECT name, headline, intro, email, phone, links, github_username, blog_rss_url FROM profile WHERE id = 1')) || {};
  const external = Promise.all([feeds.github(p.github_username), feeds.blog(p.blog_rss_url)]); // 나머지 조회와 병렬 (reject 안 함)
  const inc = parseJSON(resume.include, null);
  const only = inc && Array.isArray(inc.item_ids) ? new Set(inc.item_ids) : null;

  const items = [];
  for (const r of await db.allAsync('SELECT id, type, data FROM resume_items ORDER BY sort_order, created_at')) {
    if (only && !only.has(r.id)) continue;
    try { items.push({ id: r.id, type: r.type, data: cleanItem(r.type, parseJSON(r.data, {})) }); } catch {} // 손상된 행은 생략
  }

  const skills = [];
  for (const s of await db.allAsync('SELECT name, category, level FROM skills ORDER BY level DESC, name')) {
    const category = Object.hasOwn(CATS, s.category) ? s.category : 'etc';
    let g = skills.find(x => x.category === category);
    if (!g) skills.push(g = { category, label: CATS[category], items: [] });
    g.items.push({ name: String(s.name), level: Math.max(1, Math.min(5, parseInt(s.level, 10) || 1)) });
  }
  const catOrder = Object.keys(CATS);
  skills.sort((a, b) => catOrder.indexOf(a.category) - catOrder.indexOf(b.category));

  const files = await db.allAsync('SELECT id, title, original_name, size FROM files WHERE is_public = 1 ORDER BY created_at DESC');
  let profileLinks = [];
  try { profileLinks = links(parseJSON(p.links, [])); } catch {}

  const view = {
    name: str(p.name, 100),
    headline: str(resume.headline || p.headline, 200),
    intro: str(resume.intro || p.intro, 5000),
    email: str(p.email, 200),
    links: profileLinks,
    skills,
    items,
    files: files.map(f => ({
      id: f.id, title: str(f.title, 200), original_name: String(f.original_name),
      mime: inlineType(f.original_name) || 'application/octet-stream', size: f.size,
    })),
  };
  if (showPhone && p.phone) view.phone = str(p.phone, 50);
  const [github, blog] = await external;
  if (github) view.github = github;
  if (blog && blog.posts.length) view.blog = blog;
  return view;
}

function sendPublicFile(res, file, cache = 'private, no-store') {
  const filePath = path.join(UPLOAD_DIR, path.basename(file.stored_name));
  if (!fs.existsSync(filePath)) return notFound(res);
  const type = inlineType(file.original_name);
  res.set({
    'Content-Type': type || 'application/octet-stream', // 저장된 mime은 신뢰하지 않음
    'Content-Disposition': `${type ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.original_name)}`,
    'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'",
    'Cache-Control': cache,
  });
  res.sendFile(filePath);
}

// 노트 이미지: 노트 편집기에서 올린(category='note') 이미지 확장자 파일만
async function noteImage(id) {
  const f = UUID_RE.test(id) && await db.getAsync("SELECT * FROM files WHERE id = ? AND category = 'note'", [id]);
  return f && IMAGE_EXT.test(f.original_name) ? f : null;
}

// 없음/만료/폐기 모두 같은 응답 (존재 여부 오라클 방지)
const notFound = res => res.status(404).json({ error: '링크를 찾을 수 없습니다.' });

// ── 링크 공통 ──
const ACTIVE = `l.revoked_at IS NULL AND (l.expires_at IS NULL OR l.expires_at > datetime('now','localtime'))`;
const STATS = `(SELECT COUNT(*) FROM share_views v WHERE v.link_id = l.id) AS view_count,
  (SELECT MAX(viewed_at) FROM share_views v WHERE v.link_id = l.id) AS last_viewed_at,
  CASE WHEN l.revoked_at IS NOT NULL THEN 'revoked'
       WHEN l.expires_at IS NOT NULL AND l.expires_at <= datetime('now','localtime') THEN 'expired'
       ELSE 'active' END AS status`;
const KINDS = {
  resume: {
    table: 'share_links', path: '/api/share-links', page: '/r/',
    select: `SELECT l.id, l.token, l.resume_id, l.label, l.show_phone, l.expires_at, l.revoked_at, l.created_at,
      r.title AS resume_title, ${STATS} FROM share_links l LEFT JOIN resumes r ON r.id = l.resume_id`,
  },
  note: {
    table: 'note_share_links', path: '/api/note-share-links', page: '/n/',
    select: `SELECT l.id, l.token, l.note_id, l.label, l.include_children, l.expires_at, l.revoked_at, l.created_at,
      n.title AS note_title, ${STATS} FROM note_share_links l LEFT JOIN notes n ON n.id = l.note_id`,
  },
};
const withUrl = (req, k) => l => ({ ...l, url: `${req.protocol}://${req.get('host')}${k.page}${l.token}` });
const getLink = (req, k, id) => db.getAsync(`${k.select} WHERE l.id = ?`, [id]).then(l => l && withUrl(req, k)(l));

// 'YYYY-MM-DD HH:MM:SS' 로컬시각 (DB 기본값과 동일 형식) 또는 null(무기한)
async function expiryFrom({ days, expires_at }) {
  if (days != null && days !== '') {
    const n = Number(days);
    if (!Number.isInteger(n) || n < 1 || n > 3650) fail('만료 기간은 1~3650일이어야 합니다.');
    return (await db.getAsync(`SELECT datetime('now','localtime', ?) AS t`, [`+${n} days`])).t;
  }
  if (expires_at) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(expires_at))) fail('만료일 형식은 YYYY-MM-DD여야 합니다.');
    return `${expires_at} 23:59:59`;
  }
  return null;
}

async function createLink(req, res, k, cols) {
  const row = { id: uuidv4(), token: crypto.randomBytes(32).toString('base64url'), label: str(req.body.label, 100),
    expires_at: await expiryFrom(req.body), ...cols };
  const keys = Object.keys(row);
  await db.runAsync(`INSERT INTO ${k.table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, keys.map(c => row[c]));
  res.status(201).json(await getLink(req, k, row.id));
}

const logView = (req, linkId) => db.runAsync('INSERT INTO share_views (link_id, ip, user_agent) VALUES (?, ?, ?)',
  [linkId, String(req.ip || '').slice(0, 64), String(req.get('user-agent') || '').slice(0, 300)]);

async function activeLink(token) {
  if (!TOKEN_RE.test(token)) return null;
  return db.getAsync(
    `SELECT l.id AS link_id, l.show_phone, r.* FROM share_links l JOIN resumes r ON r.id = l.resume_id
     WHERE l.token = ? AND ${ACTIVE}`,
    [token]
  );
}

// 공유 노트가 휴지통에 있으면 링크도 무효(같은 404)
async function activeNoteLink(token) {
  if (!TOKEN_RE.test(token)) return null;
  return db.getAsync(
    `SELECT l.id AS link_id, l.note_id, l.include_children FROM note_share_links l JOIN notes n ON n.id = l.note_id
     WHERE l.token = ? AND n.deleted_at IS NULL AND ${ACTIVE}`,
    [token]
  );
}

// 링크 범위의 노트: include_children이면 삭제되지 않은 하위 트리, 아니면 공유한 노트 하나
const sharedNotes = (link, cols) => db.allAsync(
  `SELECT ${cols} FROM notes WHERE deleted_at IS NULL AND id IN (${link.include_children ? SUB_ALIVE : 'SELECT ?'})
   ORDER BY sort_order, created_at`, [link.note_id]);

// ── 공개 (로그인 불필요) ──
router.get('/r/:token', wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.status((await activeLink(req.params.token)) ? 200 : 404).sendFile(R_HTML);
}));

router.get('/api/public/:token', wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const link = await activeLink(req.params.token);
  if (!link) return notFound(res);
  const view = await buildView(link, !!link.show_phone);
  await logView(req, link.link_id);
  res.json(view);
}));

router.get('/api/public/:token/files/:fileId', wrap(async (req, res) => {
  const link = await activeLink(req.params.token);
  if (!link || !UUID_RE.test(req.params.fileId)) return notFound(res);
  const file = await db.getAsync('SELECT * FROM files WHERE id = ? AND is_public = 1', [req.params.fileId]);
  if (!file) return notFound(res);
  sendPublicFile(res, file);
}));

router.get('/n/:token', wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.status((await activeNoteLink(req.params.token)) ? 200 : 404).sendFile(N_HTML);
}));

// 공개 노트: 제목·수정 시각·본문만. 하위 포함 링크면 범위 안의 트리(id·부모·제목)도
router.get('/api/public/notes/:token/:noteId?', wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const link = await activeNoteLink(req.params.token);
  if (!link) return notFound(res);
  const scope = await sharedNotes(link, 'id, parent_id, title');
  const id = req.params.noteId || link.note_id;
  if (!scope.some(n => n.id === id)) return notFound(res);
  const note = await db.getAsync('SELECT id, title, content, updated_at FROM notes WHERE id = ?', [id]);
  await logView(req, link.link_id);
  const imgBase = `/api/public/notes/${req.params.token}/images/`;
  const out = {
    root: link.note_id,
    note: { id: note.id, title: note.title, updated_at: note.updated_at,
      content: note.content.replace(NOTE_IMG_RE, (_, f) => imgBase + f.toLowerCase()) },
  };
  if (link.include_children) out.tree = scope.map(n => ({ id: n.id, parent_id: n.id === link.note_id ? null : n.parent_id, title: n.title }));
  res.json(out);
}));

// 공개 노트 이미지: 링크 범위 안 노트 본문이 참조하는 노트 이미지만
router.get('/api/public/notes/:token/images/:fileId', wrap(async (req, res) => {
  const link = await activeNoteLink(req.params.token);
  if (!link || !UUID_RE.test(req.params.fileId)) return notFound(res);
  const ref = `/api/notes/images/${req.params.fileId.toLowerCase()}`;
  const used = (await sharedNotes(link, 'content')).some(n => n.content.toLowerCase().includes(ref));
  const file = used && await noteImage(req.params.fileId);
  if (!file) return notFound(res);
  sendPublicFile(res, file);
}));

// ── 소유자 (로그인 필요: 허용 목록에 없음) ──
router.get('/preview/:id', (req, res) => res.sendFile(R_HTML));

router.get('/api/preview/:id', wrap(async (req, res) => {
  const resume = await db.getAsync('SELECT * FROM resumes WHERE id = ?', [req.params.id]);
  if (!resume) return res.status(404).json({ error: '이력서를 찾을 수 없습니다.' });
  res.json({ ...(await buildView(resume, req.query.phone === '1')), preview: true });
}));

router.get('/api/preview/:id/files/:fileId', wrap(async (req, res) => {
  const file = UUID_RE.test(req.params.fileId) && await db.getAsync('SELECT * FROM files WHERE id = ? AND is_public = 1', [req.params.fileId]);
  if (!file) return res.status(404).json({ error: '파일을 찾을 수 없습니다.' });
  sendPublicFile(res, file);
}));

// 노트 편집기 미리보기용 이미지 (파일 id는 불변이라 캐시 허용)
router.get('/api/notes/images/:fileId', wrap(async (req, res) => {
  const file = await noteImage(req.params.fileId);
  if (!file) return res.status(404).json({ error: '이미지를 찾을 수 없습니다.' });
  sendPublicFile(res, file, 'private, max-age=86400');
}));

// ── 공유 링크 관리 ──
router.get('/api/share-links', wrap(async (req, res) => {
  res.json((await db.allAsync(`${KINDS.resume.select} ORDER BY l.created_at DESC`)).map(withUrl(req, KINDS.resume)));
}));

router.post('/api/share-links', wrap(async (req, res) => {
  const { resume_id, show_phone } = req.body || {};
  if (!(await db.getAsync('SELECT id FROM resumes WHERE id = ?', [String(resume_id ?? '')])))
    return res.status(400).json({ error: '이력서 버전을 선택하세요.' });
  await createLink(req, res, KINDS.resume, { resume_id, show_phone: show_phone === true || show_phone === 1 ? 1 : 0 });
}));

router.get('/api/note-share-links', wrap(async (req, res) => {
  res.json((await db.allAsync(`${KINDS.note.select} WHERE l.note_id = ? ORDER BY l.created_at DESC`, [String(req.query.note_id ?? '')]))
    .map(withUrl(req, KINDS.note)));
}));

router.post('/api/note-share-links', wrap(async (req, res) => {
  const { note_id, include_children } = req.body || {};
  if (!(await db.getAsync('SELECT id FROM notes WHERE id = ? AND deleted_at IS NULL', [String(note_id ?? '')])))
    return res.status(400).json({ error: '공유할 노트를 찾을 수 없습니다.' });
  await createLink(req, res, KINDS.note, { note_id, include_children: include_children === true || include_children === 1 ? 1 : 0 });
}));

for (const k of Object.values(KINDS)) {
  router.post(`${k.path}/:id/revoke`, wrap(async (req, res) => {
    const r = await db.runAsync(`UPDATE ${k.table} SET revoked_at = COALESCE(revoked_at, datetime('now','localtime')) WHERE id = ?`, [req.params.id]);
    if (!r.changes) return res.status(404).json({ error: '링크를 찾을 수 없습니다.' });
    res.json(await getLink(req, k, req.params.id));
  }));

  router.delete(`${k.path}/:id`, wrap(async (req, res) => {
    const r = await db.runAsync(`DELETE FROM ${k.table} WHERE id = ?`, [req.params.id]);
    if (!r.changes) return res.status(404).json({ error: '링크를 찾을 수 없습니다.' });
    await db.runAsync('DELETE FROM share_views WHERE link_id = ?', [req.params.id]);
    res.json({ message: '삭제되었습니다.' });
  }));

  router.get(`${k.path}/:id/views`, wrap(async (req, res) => {
    if (!(await db.getAsync(`SELECT id FROM ${k.table} WHERE id = ?`, [req.params.id]))) return res.json([]);
    res.json(await db.allAsync('SELECT viewed_at, ip, user_agent FROM share_views WHERE link_id = ? ORDER BY id DESC LIMIT 500', [req.params.id]));
  }));
}

module.exports = router;
