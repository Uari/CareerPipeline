// 노트: 트리 CRUD, 이동(순환 거부), 휴지통/복원/영구 삭제, 검색, 이미지, 공유 링크 범위(하위 포함 여부)
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PASSWORD = 'notes test password';
let server, base, tmp, cookie;

const freePort = () => new Promise(res => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); });
});

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-notes-'));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env, PORT: String(port), HOST: '127.0.0.1',
    DB_PATH: path.join(tmp, 'test.db'), UPLOAD_DIR: path.join(tmp, 'uploads'),
    AUTH_USER: 'tester',
    AUTH_PASS_HASH: execFileSync(process.execPath, ['scripts/hash-password.js', PASSWORD], { cwd: ROOT, encoding: 'utf8' }).trim(),
    SESSION_SECRET: 'z'.repeat(48),
  };
  server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'ignore', 'inherit'] });
  for (let i = 0; i < 100 && !cookie; i++) {
    try {
      const r = await fetch(`${base}/api/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'tester', password: PASSWORD }),
      });
      if (r.ok) cookie = r.headers.get('set-cookie').split(';')[0];
    } catch { await new Promise(r => setTimeout(r, 100)); }
  }
  assert.ok(cookie, 'server did not start');
});

after(() => {
  server?.kill();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
});

const api = async (method, p, body) => {
  const r = await fetch(base + p, {
    method, headers: { cookie, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const create = async (title, parent_id, content) => {
  const r = await api('POST', '/api/notes', { title, parent_id, content });
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  return r.body.id;
};
const tree = async () => (await api('GET', '/api/notes')).body;
const kidsOf = async pid => (await tree()).filter(n => n.parent_id === pid).map(n => n.title);
const upload = async (name, category = 'note') => {
  const fd = new FormData();
  fd.append('file', new Blob([Buffer.from('89504e470d0a1a0a', 'hex')]), name);
  fd.append('category', category);
  const r = await fetch(`${base}/api/files/upload`, { method: 'POST', headers: { cookie }, body: fd });
  assert.strictEqual(r.status, 201);
  return (await r.json()).id;
};
const pub = p => fetch(`${base}/api/public/notes/${p}`);
const NOT_FOUND = { error: '링크를 찾을 수 없습니다.' };

test('unauthenticated note endpoints are blocked', async () => {
  for (const p of ['/api/notes', '/api/notes/search?q=a', '/api/notes/trash', '/api/note-share-links',
    `/api/notes/images/${crypto.randomUUID()}`]) assert.strictEqual((await fetch(base + p)).status, 401, p);
  const post = await fetch(`${base}/api/notes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"title":"x"}' });
  assert.strictEqual(post.status, 401);
  assert.strictEqual((await fetch(`${base}/md.js`)).status, 200); // 공개 페이지용 렌더러
  assert.strictEqual((await fetch(`${base}/notes.js`, { redirect: 'manual' })).status, 302);
  assert.strictEqual((await fetch(`${base}/api/public/notes/short`)).status, 401); // 형식이 다르면 허용 목록 밖
});

const ids = {};
test('tree CRUD + validation', async () => {
  ids.a = await create('A', null, '# A\n본문');
  ids.b = await create('B', ids.a);
  ids.c = await create('C', ids.b);
  ids.d = await create('D');
  assert.deepStrictEqual(await kidsOf(null), ['A', 'D']);
  assert.deepStrictEqual(await kidsOf(ids.a), ['B']);
  const list = await tree();
  assert.deepStrictEqual(Object.keys(list[0]).sort(), ['favorite', 'id', 'parent_id', 'sort_order', 'title', 'updated_at']);

  let r = await api('GET', `/api/notes/${ids.a}`);
  assert.strictEqual(r.body.content, '# A\n본문');
  r = await api('PUT', `/api/notes/${ids.a}`, { title: '  A 수정  ', favorite: true });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.title, 'A 수정');
  assert.strictEqual(r.body.favorite, 1);
  assert.strictEqual(r.body.content, undefined);
  assert.strictEqual((await api('GET', `/api/notes/${ids.a}`)).body.content, '# A\n본문'); // 부분 수정

  assert.strictEqual((await api('PUT', `/api/notes/${ids.a}`, { content: 'x'.repeat(200001) })).status, 400);
  assert.strictEqual((await api('PUT', `/api/notes/${ids.a}`, { content: 'x'.repeat(200000) })).status, 200);
  assert.strictEqual((await api('PUT', `/api/notes/${ids.a}`, { content: { evil: 1 } })).status, 400);
  assert.strictEqual((await api('POST', '/api/notes', { title: 'x', parent_id: crypto.randomUUID() })).status, 400);
  assert.strictEqual((await api('GET', `/api/notes/${crypto.randomUUID()}`)).status, 404);
  await api('PUT', `/api/notes/${ids.a}`, { title: 'A', content: '# A\n본문' });
});

test('move: reorder, nest, cycle rejection', async () => {
  assert.strictEqual((await api('POST', `/api/notes/${ids.d}/move`, { parent_id: ids.a, position: 0 })).status, 200);
  assert.deepStrictEqual(await kidsOf(ids.a), ['D', 'B']);
  assert.deepStrictEqual(await kidsOf(null), ['A']);
  assert.strictEqual((await api('POST', `/api/notes/${ids.d}/move`, { parent_id: ids.a, position: 5 })).status, 200);
  assert.deepStrictEqual(await kidsOf(ids.a), ['B', 'D']);

  for (const target of [ids.a, ids.b, ids.c]) {
    const r = await api('POST', `/api/notes/${ids.a}/move`, { parent_id: target });
    assert.strictEqual(r.status, 400, `A into ${target}`);
  }
  assert.strictEqual((await api('POST', `/api/notes/${ids.b}/move`, { parent_id: ids.c })).status, 400);
  assert.deepStrictEqual(await kidsOf(ids.b), ['C']); // 거부 후 변화 없음

  assert.strictEqual((await api('POST', `/api/notes/${ids.d}/move`, { parent_id: null })).status, 200);
  assert.deepStrictEqual(await kidsOf(null), ['A', 'D']);
});

test('search: title + content, LIKE wildcards escaped, deleted excluded', async () => {
  const p = await create('퍼센트', null, '할인율 100% 달성, snake_case 이름');
  const q = await create('일반', null, '100 그리고 snakeXcase');
  let r = (await api('GET', `/api/notes/search?q=${encodeURIComponent('100%')}`)).body;
  assert.deepStrictEqual(r.map(x => x.id), [p]);
  assert.match(r[0].snippet, /100%/);
  r = (await api('GET', `/api/notes/search?q=${encodeURIComponent('snake_case')}`)).body;
  assert.deepStrictEqual(r.map(x => x.id), [p]);
  r = (await api('GET', `/api/notes/search?q=${encodeURIComponent('퍼센')}`)).body;
  assert.deepStrictEqual(r.map(x => x.id), [p]);
  assert.deepStrictEqual((await api('GET', '/api/notes/search?q=')).body, []);
  await api('DELETE', `/api/notes/${p}`);
  assert.deepStrictEqual((await api('GET', `/api/notes/search?q=${encodeURIComponent('100%')}`)).body, []);
  await api('DELETE', `/api/notes/${q}`);
});

test('soft delete / restore / permanent delete of subtrees', async () => {
  // C를 따로 먼저 지우고, 그다음 B를 지움 → 휴지통에 둘 다 따로 보임
  assert.strictEqual((await api('DELETE', `/api/notes/${ids.c}`)).status, 200);
  const e = await create('E', ids.b);
  assert.strictEqual((await api('DELETE', `/api/notes/${ids.b}`)).status, 200);
  assert.deepStrictEqual(await kidsOf(ids.a), []);
  let trash = (await api('GET', '/api/notes/trash')).body.map(t => t.id);
  assert.ok(trash.includes(ids.b) && trash.includes(ids.c) && !trash.includes(e), 'E deleted with B, listed under it');
  assert.ok((await api('GET', `/api/notes/${e}`)).body.deleted_at);
  assert.strictEqual((await api('PUT', `/api/notes/${e}`, { title: 'x' })).status, 404);
  assert.strictEqual((await api('POST', '/api/notes', { title: 'x', parent_id: ids.b })).status, 400);

  // B 복원 → 같이 지워진 E만 돌아오고, 먼저 지운 C는 휴지통에 남음
  assert.strictEqual((await api('POST', `/api/notes/${ids.b}/restore`)).status, 200);
  assert.deepStrictEqual(await kidsOf(ids.b), ['E']);
  assert.deepStrictEqual(await kidsOf(ids.a), ['B']);
  assert.strictEqual((await api('POST', `/api/notes/${ids.b}/restore`)).status, 404);

  // 부모가 삭제된 채로 자식만 복원 → 최상위로
  assert.strictEqual((await api('POST', `/api/notes/${ids.c}/restore`)).status, 200);
  assert.deepStrictEqual(await kidsOf(ids.b), ['C', 'E']); // 부모 B가 살아 있으면 원래 자리
  await api('DELETE', `/api/notes/${ids.c}`);
  await api('DELETE', `/api/notes/${ids.b}`);
  await api('POST', `/api/notes/${ids.c}/restore`);
  assert.strictEqual((await tree()).find(n => n.id === ids.c).parent_id, null, 'parent deleted → restored to root');
  await api('POST', `/api/notes/${ids.b}/restore`);
  await api('POST', `/api/notes/${ids.c}/move`, { parent_id: ids.b });

  // 영구 삭제: 휴지통에 있는 것만
  assert.strictEqual((await api('DELETE', `/api/notes/${e}/permanent`)).status, 404);
  await api('DELETE', `/api/notes/${e}`);
  assert.strictEqual((await api('DELETE', `/api/notes/${e}/permanent`)).status, 200);
  assert.strictEqual((await api('GET', `/api/notes/${e}`)).status, 404);
  assert.deepStrictEqual(await kidsOf(ids.b), ['C']);
});

let img = {};
test('note images: owner endpoint only serves note images of allowed types', async () => {
  img.used = await upload('shot.png');
  img.unused = await upload('other.png');
  img.outside = await upload('outside.webp');
  img.html = await upload('evil.html');
  img.general = await upload('general.png', 'general');
  const ok = await fetch(`${base}/api/notes/images/${img.used}`, { headers: { cookie } });
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(ok.headers.get('content-type'), 'image/png');
  assert.strictEqual(ok.headers.get('x-content-type-options'), 'nosniff');
  assert.match(ok.headers.get('content-security-policy'), /^sandbox/);
  for (const id of [img.html, img.general, crypto.randomUUID(), 'not-a-uuid'])
    assert.strictEqual((await fetch(`${base}/api/notes/images/${id}`, { headers: { cookie } })).status, 404, id);
  const files = (await api('GET', '/api/files')).body.files;
  assert.strictEqual(files.find(f => f.id === img.used).category, 'note');
});

test('share links: single note vs include_children scope, images, logging', async () => {
  // 트리: A > B > C, A > D(D를 다시 A 아래로), 최상위 S(형제)
  await api('POST', `/api/notes/${ids.d}/move`, { parent_id: ids.a });
  ids.s = await create('S', null, `![](/api/notes/images/${img.outside})`);
  await api('PUT', `/api/notes/${ids.b}`, { content: `B 본문 ![](/api/notes/images/${img.used}) [[C]]` });
  ids.gone = await create('삭제된 하위', ids.b, '비밀');
  await api('DELETE', `/api/notes/${ids.gone}`);

  assert.strictEqual((await api('POST', '/api/note-share-links', { note_id: crypto.randomUUID() })).status, 400);
  const single = (await api('POST', '/api/note-share-links', { note_id: ids.b, label: '단일', days: 7 })).body;
  const sub = (await api('POST', '/api/note-share-links', { note_id: ids.b, label: '하위 포함', include_children: true })).body;
  assert.strictEqual(single.status, 'active');
  assert.strictEqual(single.include_children, 0);
  assert.strictEqual(sub.include_children, 1);
  assert.strictEqual(sub.url, `${base}/n/${sub.token}`);
  assert.strictEqual(sub.expires_at, null);

  const page = await fetch(`${base}/n/${sub.token}`);
  assert.strictEqual(page.status, 200);
  assert.match(await page.text(), /noindex,nofollow/);

  // 단일: B만, 트리 없음, 하위 C는 404
  let r = await pub(single.token);
  assert.strictEqual(r.status, 200);
  let v = await r.json();
  assert.deepStrictEqual(Object.keys(v).sort(), ['note', 'root']);
  assert.deepStrictEqual(Object.keys(v.note).sort(), ['content', 'id', 'title', 'updated_at']);
  assert.strictEqual(v.note.id, ids.b);
  assert.ok(v.note.content.includes(`/api/public/notes/${single.token}/images/${img.used}`));
  assert.ok(!v.note.content.includes(`(/api/notes/images/`), 'owner image URL rewritten');
  assert.strictEqual((await pub(`${single.token}/${ids.c}`)).status, 404);

  // 하위 포함: B, C 허용 / 부모 A, 형제 S, D, 삭제된 하위, 없는 id → 404
  r = await pub(sub.token);
  const text = await r.text();
  v = JSON.parse(text);
  assert.deepStrictEqual(v.tree.map(n => n.id).sort(), [ids.b, ids.c].sort());
  assert.strictEqual(v.tree.find(n => n.id === ids.b).parent_id, null);
  assert.deepStrictEqual(Object.keys(v.tree[0]).sort(), ['id', 'parent_id', 'title']);
  assert.ok(!text.includes('비밀') && !text.includes(ids.a) && !text.includes('favorite') && !text.includes('deleted_at'));
  r = await pub(`${sub.token}/${ids.c}`);
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await r.json()).note.title, 'C');
  for (const id of [ids.a, ids.s, ids.d, ids.gone, crypto.randomUUID()]) {
    const x = await pub(`${sub.token}/${id}`);
    assert.deepStrictEqual({ status: x.status, body: await x.json() }, { status: 404, body: NOT_FOUND }, id);
  }

  // 공개 이미지: 범위 안 본문이 참조하는 노트 이미지만
  const im = await pub(`${sub.token}/images/${img.used}`);
  assert.strictEqual(im.status, 200);
  assert.strictEqual(im.headers.get('content-type'), 'image/png');
  assert.strictEqual(im.headers.get('x-content-type-options'), 'nosniff');
  assert.match(im.headers.get('content-security-policy'), /^sandbox/);
  assert.strictEqual((await pub(`${single.token}/images/${img.used}`)).status, 200);
  for (const id of [img.unused, img.outside, img.html, img.general])
    assert.strictEqual((await pub(`${sub.token}/images/${id}`)).status, 404, id);

  // 열람 기록: JSON 조회마다 1건 (이미지·HTML 제외)
  const links = (await api('GET', `/api/note-share-links?note_id=${ids.b}`)).body;
  assert.deepStrictEqual(links.map(l => l.label).sort(), ['단일', '하위 포함']);
  const subRow = links.find(l => l.id === sub.id);
  assert.strictEqual(subRow.view_count, 2);
  assert.ok(subRow.last_viewed_at);
  assert.strictEqual((await api('GET', `/api/note-share-links/${sub.id}/views`)).body.length, 2);
  assert.deepStrictEqual((await api('GET', '/api/share-links')).body, [], 'note links not mixed into resume links');

  // 공유한 노트를 휴지통으로 → 같은 404, 복원하면 다시 열림
  await api('DELETE', `/api/notes/${ids.b}`);
  r = await pub(sub.token);
  assert.deepStrictEqual({ status: r.status, body: await r.json() }, { status: 404, body: NOT_FOUND });
  await api('POST', `/api/notes/${ids.b}/restore`);
  assert.strictEqual((await pub(sub.token)).status, 200);
  ids.subLink = sub;
});

test('revoked / expired / random note links give identical 404', async () => {
  const ref = { status: 404, body: NOT_FOUND };
  const rnd = await pub(crypto.randomBytes(32).toString('base64url'));
  assert.deepStrictEqual({ status: rnd.status, body: await rnd.json() }, ref);

  const revoked = ids.subLink;
  assert.strictEqual((await api('POST', `/api/note-share-links/${revoked.id}/revoke`)).body.status, 'revoked');
  const expired = (await api('POST', '/api/note-share-links', { note_id: ids.b, include_children: true, expires_at: '2000-01-01' })).body;
  assert.strictEqual(expired.status, 'expired');
  for (const t of [revoked.token, expired.token]) {
    for (const p of [t, `${t}/${ids.c}`, `${t}/images/${img.used}`]) {
      const r = await pub(p);
      assert.deepStrictEqual({ status: r.status, body: await r.json() }, ref, p);
    }
    assert.strictEqual((await fetch(`${base}/n/${t}`)).status, 404);
  }
  const before = (await api('GET', `/api/note-share-links/${revoked.id}/views`)).body.length;
  await pub(revoked.token);
  assert.strictEqual((await api('GET', `/api/note-share-links/${revoked.id}/views`)).body.length, before, 'revoked views not logged');

  // 삭제: 링크 + 열람 기록, 영구 삭제 시 노트 링크도 정리
  assert.strictEqual((await api('DELETE', `/api/note-share-links/${expired.id}`)).status, 200);
  assert.strictEqual((await api('DELETE', `/api/note-share-links/${expired.id}`)).status, 404);
  await api('DELETE', `/api/notes/${ids.b}`);
  await api('DELETE', `/api/notes/${ids.b}/permanent`);
  assert.deepStrictEqual((await api('GET', `/api/note-share-links?note_id=${ids.b}`)).body, []);
  assert.deepStrictEqual((await api('GET', `/api/note-share-links/${revoked.id}/views`)).body, []);
  assert.deepStrictEqual(await kidsOf(ids.a), ['D']);
});
