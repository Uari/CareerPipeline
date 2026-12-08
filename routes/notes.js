// 노트(페이지 트리 + 마크다운) 소유자 API — /api/notes 에 마운트 (로그인 필요)
// 공유 링크 · 공개 열람 · 이미지 인라인 보기는 routes/share.js
const express = require('express');
const router = express.Router();
const db = require('../db');
const { v4: uuidv4 } = require('uuid');
const { str, wrap, fail } = require('../resume-schema');

const MAX_CONTENT = 200000;
const LIST_COLS = 'id, parent_id, title, sort_order, favorite, updated_at';

// 하위 트리(자기 포함) id를 내는 서브쿼리. 파라미터 1개(루트 id).
// UNION(중복 제거)이라 혹시 순환이 생겨도 무한 루프 없음. ALIVE는 삭제된 노드에서 더 내려가지 않음
const SUB = `WITH RECURSIVE sub(id) AS (
  SELECT id FROM notes WHERE id = ?
  UNION SELECT n.id FROM notes n JOIN sub ON n.parent_id = sub.id
) SELECT id FROM sub`;
const SUB_ALIVE = `WITH RECURSIVE sub(id) AS (
  SELECT id FROM notes WHERE id = ? AND deleted_at IS NULL
  UNION SELECT n.id FROM notes n JOIN sub ON n.parent_id = sub.id WHERE n.deleted_at IS NULL
) SELECT id FROM sub`;

const getNote = id => db.getAsync('SELECT * FROM notes WHERE id = ?', [String(id)]);
const notFound = res => res.status(404).json({ error: '노트를 찾을 수 없습니다.' });
// 밀리초까지: 같은 초에 따로 지운 묶음도 구분 (복원 단위)
const now = async () => (await db.getAsync(`SELECT strftime('%Y-%m-%d %H:%M:%f', 'now', 'localtime') AS t`)).t;
const nextOrder = async parentId =>
  (await db.getAsync('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM notes WHERE parent_id IS ?', [parentId])).n;

const title = v => str(v, 200);
function content(v) {
  if (typeof v !== 'string') fail('내용 형식이 올바르지 않습니다.');
  if (v.length > MAX_CONTENT) fail(`내용은 ${MAX_CONTENT.toLocaleString()}자를 넘을 수 없습니다.`);
  return v;
}

// 상위 페이지: 없음(null) 또는 삭제되지 않은 기존 노트
async function aliveParent(parentId) {
  if (parentId == null || parentId === '') return null;
  const p = await getNote(parentId);
  if (!p || p.deleted_at) fail('상위 페이지를 찾을 수 없습니다.');
  return p.id;
}

function snippet(text, q) {
  const s = String(text || '');
  const i = s.toLowerCase().indexOf(q.toLowerCase());
  const from = Math.max(0, i - 40);
  const out = s.slice(from, from + 140).replace(/\s+/g, ' ').trim();
  return (from > 0 ? '…' : '') + out + (from + 140 < s.length ? '…' : '');
}

// 트리 목록 (본문 제외)
router.get('/', wrap(async (req, res) => {
  res.json(await db.allAsync(`SELECT ${LIST_COLS} FROM notes WHERE deleted_at IS NULL ORDER BY sort_order, created_at`));
}));

router.get('/search', wrap(async (req, res) => {
  const q = String(req.query.q ?? '').trim().slice(0, 100);
  if (!q) return res.json([]);
  const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
  const rows = await db.allAsync(
    `SELECT id, title, content FROM notes WHERE deleted_at IS NULL
     AND (title LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\') ORDER BY updated_at DESC LIMIT 50`, [like, like]);
  res.json(rows.map(r => ({ id: r.id, title: r.title, snippet: snippet(r.content, q) })));
}));

// 휴지통: 함께 삭제된 묶음의 최상위만 (부모가 살아 있거나 다른 시각에 삭제된 노드)
router.get('/trash', wrap(async (req, res) => {
  res.json(await db.allAsync(
    `SELECT n.id, n.title, n.deleted_at FROM notes n LEFT JOIN notes p ON p.id = n.parent_id
     WHERE n.deleted_at IS NOT NULL AND (p.id IS NULL OR p.deleted_at IS NULL OR p.deleted_at <> n.deleted_at)
     ORDER BY n.deleted_at DESC`));
}));

router.get('/:id', wrap(async (req, res) => {
  const n = await getNote(req.params.id);
  if (!n) return notFound(res);
  res.json(n);
}));

router.post('/', wrap(async (req, res) => {
  const b = req.body || {};
  const parentId = await aliveParent(b.parent_id);
  const id = uuidv4();
  await db.runAsync('INSERT INTO notes (id, parent_id, title, content, sort_order) VALUES (?, ?, ?, ?, ?)',
    [id, parentId, title(b.title), b.content == null ? '' : content(b.content), await nextOrder(parentId)]);
  res.status(201).json(await getNote(id));
}));

// 부분 수정: 요청에 있는 키만. 즐겨찾기만 바꿀 땐 수정 시각 유지
router.put('/:id', wrap(async (req, res) => {
  const n = await getNote(req.params.id);
  if (!n || n.deleted_at) return notFound(res);
  const b = req.body || {};
  const edited = 'title' in b || 'content' in b;
  await db.runAsync(
    `UPDATE notes SET title = ?, content = ?, favorite = ?,
     updated_at = CASE WHEN ? THEN datetime('now','localtime') ELSE updated_at END WHERE id = ?`, [
      'title' in b ? title(b.title) : n.title,
      'content' in b ? content(b.content) : n.content,
      'favorite' in b ? (b.favorite === true || b.favorite === 1 ? 1 : 0) : n.favorite,
      edited ? 1 : 0, n.id]);
  const { content: _, ...meta } = await getNote(n.id);
  res.json(meta);
}));

// 이동: 새 부모 + 형제 사이 위치. 자기 자신/하위로의 이동(순환)은 거부
router.post('/:id/move', wrap(async (req, res) => {
  const n = await getNote(req.params.id);
  if (!n || n.deleted_at) return notFound(res);
  const b = req.body || {};
  const parentId = await aliveParent(b.parent_id);
  if (parentId && (await db.getAsync(`SELECT 1 AS x FROM (${SUB}) WHERE id = ?`, [n.id, parentId])))
    fail('자기 자신이나 하위 페이지 안으로는 옮길 수 없습니다.');
  const ids = (await db.allAsync('SELECT id FROM notes WHERE parent_id IS ? AND deleted_at IS NULL AND id <> ? ORDER BY sort_order, created_at',
    [parentId, n.id])).map(r => r.id);
  const pos = Number.isInteger(b.position) ? Math.max(0, Math.min(ids.length, b.position)) : ids.length;
  ids.splice(pos, 0, n.id);
  await db.runAsync('UPDATE notes SET parent_id = ? WHERE id = ?', [parentId, n.id]);
  for (const [i, id] of ids.entries()) await db.runAsync('UPDATE notes SET sort_order = ? WHERE id = ?', [i, id]);
  res.json({ ok: true });
}));

// 휴지통으로: 하위 트리 전체에 같은 deleted_at (복원 때 이 묶음만 되살림)
router.delete('/:id', wrap(async (req, res) => {
  const n = await getNote(req.params.id);
  if (!n || n.deleted_at) return notFound(res);
  await db.runAsync(`UPDATE notes SET deleted_at = ? WHERE deleted_at IS NULL AND id IN (${SUB})`, [await now(), n.id]);
  res.json({ ok: true });
}));

// 복원: 같이 삭제된 하위 트리 복원. 부모가 삭제됐거나 없으면 최상위로
router.post('/:id/restore', wrap(async (req, res) => {
  const n = await getNote(req.params.id);
  if (!n || !n.deleted_at) return notFound(res);
  const p = n.parent_id && await getNote(n.parent_id);
  if (n.parent_id && (!p || p.deleted_at))
    await db.runAsync('UPDATE notes SET parent_id = NULL, sort_order = ? WHERE id = ?', [await nextOrder(null), n.id]);
  await db.runAsync(`UPDATE notes SET deleted_at = NULL WHERE deleted_at = ? AND id IN (${SUB})`, [n.deleted_at, n.id]);
  res.json({ ok: true });
}));

// 영구 삭제: 휴지통에 있는 노트의 하위 트리 + 그 공유 링크·열람 기록. (업로드한 이미지 파일은 파일 관리에 남음)
router.delete('/:id/permanent', wrap(async (req, res) => {
  const n = await getNote(req.params.id);
  if (!n || !n.deleted_at) return notFound(res);
  await db.runAsync(`DELETE FROM share_views WHERE link_id IN (SELECT id FROM note_share_links WHERE note_id IN (${SUB}))`, [n.id]);
  await db.runAsync(`DELETE FROM note_share_links WHERE note_id IN (${SUB})`, [n.id]);
  await db.runAsync(`DELETE FROM notes WHERE id IN (${SUB})`, [n.id]);
  res.json({ ok: true });
}));

module.exports = router;
module.exports.SUB_ALIVE = SUB_ALIVE;
