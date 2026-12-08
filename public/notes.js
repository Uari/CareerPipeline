/* =============================================
   Notes — 페이지 트리 + 마크다운 편집기
   app.js의 esc/jsArg/icon/api/toast/openModal/copyText/shareStatus와 md.js(md.render)를 재사용
   ============================================= */
Object.assign(ICONS, {
  star:  '<path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.12 2.12 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.12 2.12 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.12 2.12 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.12 2.12 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.12 2.12 0 0 0 1.597-1.16z"/>',
  more:  '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  chev:  '<path d="m9 18 6-6-6-6"/>',
  page:  '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
  move:  '<path d="M15 10l5 5-5 5"/><path d="M4 4v7a4 4 0 0 0 4 4h12"/>',
  undo:  '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
  panel: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/>',
  image: '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
});

let notesTree = [];        // {id, parent_id, title, sort_order, favorite, updated_at} (본문 없음)
let noteCur = null;        // 열린 노트 (본문 포함)
let noteDirty = false;
let noteSaveTimer = null;
let noteSaving = null;     // 진행 중 저장 Promise
let noteLinks = [];
let noteMenuId = null;
let noteMoveId = null;
let slash = null;          // { start, end, q, sel, items }
let slashOff = -1;         // Esc로 닫은 줄 시작 위치 (같은 줄에서는 다시 안 엶)
let noteDragId = null;
const noteExpanded = new Set(JSON.parse(localStorage.getItem('notes.expanded') || '[]'));
let noteMode = localStorage.getItem('notes.mode') || 'split';
const NOTE_ID_RE = /^#notes\/([0-9a-f-]{36})$/i;
const IMG_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

const noteById = id => notesTree.find(n => n.id === id);
const noteTitle = n => (n && n.title) || '제목 없음';
const parentOf = n => (n.parent_id && noteById(n.parent_id) ? n.parent_id : null);
const noteKids = pid => notesTree.filter(n => parentOf(n) === pid);
const isNarrow = () => matchMedia('(max-width: 768px)').matches;
const saveExpanded = () => localStorage.setItem('notes.expanded', JSON.stringify([...noteExpanded]));
const noteRender = src => md.render(src, { tasks: true, resolve: t => notesTree.find(n => n.title === t)?.id });
function inSubtree(id, rootId) {
  for (let n = noteById(id); n; n = noteById(parentOf(n))) if (n.id === rootId) return true;
  return false;
}

// ── 목록 ──
async function loadNotes(openId) {
  try { notesTree = await api('GET', '/api/notes'); } catch (e) { return toast(e.message, 'error'); }
  if (noteCur && !noteById(noteCur.id)) noteCur = null; // 다른 곳에서 삭제됨
  renderNoteTree();
  const id = openId || (location.hash.match(NOTE_ID_RE) || [])[1] || noteCur?.id || localStorage.getItem('notes.last');
  if (id && noteById(id)) { if (id !== noteCur?.id) await openNote(id); else renderNoteEditor(); }
  else if (!noteCur) renderNoteEmpty();
}

function renderNoteEmpty() {
  noteCur = null;
  document.getElementById('notes-layout').classList.add('show-tree');
  document.getElementById('notes-main').innerHTML = `<div class="note-empty">
    <div class="dropzone-icon">${icon('page')}</div>
    <p>${notesTree.length ? '왼쪽에서 페이지를 선택하세요.' : '아직 노트가 없습니다.'}</p>
    <button class="btn btn-primary btn-sm mt-4" onclick="createNote(null)">${icon('plus')}새 페이지</button></div>`;
}

function treeRow(n, depth, fav) {
  const kids = fav ? [] : noteKids(n.id);
  const open = noteExpanded.has(n.id);
  const caret = kids.length
    ? `<button class="tree-caret" onclick="toggleNoteExpand(${jsArg(n.id)})" tabindex="-1" aria-label="${open ? '접기' : '펼치기'}">${icon('chev')}</button>`
    : `<span class="tree-caret leaf">${icon(fav ? 'star' : 'page')}</span>`;
  return `<div class="tree-row${n.id === noteCur?.id ? ' active' : ''}" role="treeitem" aria-level="${depth + 1}"${kids.length ? ` aria-expanded="${open}"` : ''}
      ${fav ? '' : `draggable="true" data-id="${esc(n.id)}"`} style="padding-left:${4 + depth * 16}px">
      ${caret}<a class="tree-label" href="#notes/${esc(n.id)}"${n.id === noteCur?.id ? ' aria-current="page"' : ''}>${esc(noteTitle(n))}</a>
      <span class="tree-actions">
        ${fav ? '' : `<button class="tree-btn" onclick="createNote(${jsArg(n.id)})" title="하위 페이지 추가" aria-label="하위 페이지 추가">${icon('plus')}</button>`}
        <button class="tree-btn" onclick="openNoteMenu(event, ${jsArg(n.id)})" title="더보기" aria-label="더보기">${icon('more')}</button>
      </span>
    </div>${open ? kids.map(c => treeRow(c, depth + 1)).join('') : ''}`;
}

function renderNoteTree() {
  if (document.getElementById('notes-search').value.trim()) return; // 검색 결과 표시 중
  const favs = notesTree.filter(n => n.favorite);
  const roots = noteKids(null);
  document.getElementById('notes-tree').innerHTML =
    (favs.length ? `<div class="tree-sec">즐겨찾기</div>${favs.map(n => treeRow(n, 0, true)).join('')}` : '') +
    `<div class="tree-sec">페이지</div>` +
    (roots.length ? roots.map(n => treeRow(n, 0)).join('') : '<p class="empty" style="padding:6px 10px">페이지가 없습니다.</p>');
}

function toggleNoteExpand(id) {
  noteExpanded.has(id) ? noteExpanded.delete(id) : noteExpanded.add(id);
  saveExpanded();
  renderNoteTree();
}

function toggleNoteTree() { document.getElementById('notes-layout').classList.toggle('show-tree'); }

// ── 검색 ──
let noteSearchTimer = null;
function onNoteSearch(v) {
  clearTimeout(noteSearchTimer);
  const q = v.trim();
  if (!q) return renderNoteTree();
  noteSearchTimer = setTimeout(async () => {
    let hits;
    try { hits = await api('GET', `/api/notes/search?q=${encodeURIComponent(q)}`); } catch (e) { return toast(e.message, 'error'); }
    // 원문을 검색어 기준으로 나눠 각각 이스케이프 → <mark>로 감쌈 (엔티티 안을 건드리지 않음)
    const mark = s => String(s).split(new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'i'))
      .map((p, i) => i % 2 ? `<mark>${esc(p)}</mark>` : esc(p)).join('');
    document.getElementById('notes-tree').innerHTML = `<div class="tree-sec">검색 결과 ${hits.length}</div>` + (hits.length
      ? hits.map(h => `<a class="search-hit" href="#notes/${esc(h.id)}"><span class="search-title">${mark(noteTitle(h))}</span>
          ${h.snippet ? `<span class="search-snip">${mark(h.snippet)}</span>` : ''}</a>`).join('')
      : '<p class="empty" style="padding:6px 10px">일치하는 노트가 없습니다.</p>');
  }, 250);
}

// ── 열기 / 저장 ──
async function openNote(id) {
  await flushNote();
  if (noteDirty && !confirm('저장하지 못한 변경 사항이 있습니다. 그래도 이동할까요?')) return;
  let n;
  try { n = await api('GET', `/api/notes/${encodeURIComponent(id)}`); } catch (e) { return toast(e.message, 'error'); }
  if (n.deleted_at) return toast('휴지통에 있는 페이지입니다.', 'error');
  noteCur = n;
  noteDirty = false;
  localStorage.setItem('notes.last', id);
  if (location.hash !== `#notes/${id}`) history.replaceState(null, '', `#notes/${id}`);
  for (let p = parentOf(noteById(id) || {}); p; p = parentOf(noteById(p))) noteExpanded.add(p);
  saveExpanded();
  renderNoteTree();
  renderNoteEditor();
  document.getElementById('notes-layout').classList.remove('show-tree');
}

function effectiveMode() { return isNarrow() && noteMode === 'split' ? 'edit' : noteMode; }

function renderNoteEditor() {
  const n = noteCur;
  const crumbs = [];
  for (let p = noteById(parentOf(noteById(n.id) || n)); p; p = noteById(parentOf(p))) crumbs.unshift(p);
  const kids = noteKids(n.id);
  const mode = effectiveMode();
  document.getElementById('notes-main').innerHTML = `
    <div class="note-top">
      <button class="btn btn-ghost btn-sm btn-icon note-tree-btn" onclick="toggleNoteTree()" title="페이지 목록" aria-label="페이지 목록">${icon('panel')}</button>
      <nav class="note-crumbs" aria-label="경로">${crumbs.map(c => `<a href="#notes/${esc(c.id)}">${esc(noteTitle(c))}</a><span class="sep" aria-hidden="true">/</span>`).join('')}<span class="cur" id="note-crumb-cur">${esc(noteTitle(n))}</span></nav>
      <span class="note-status" id="note-status" role="status" aria-live="polite"></span>
      <div class="tabs note-modes" aria-label="보기 모드">${[['edit', '편집'], ['preview', '미리보기'], ['split', '나란히']].map(([k, l]) =>
        `<button class="btn btn-sm${k === mode ? ' active-filter' : ''}" data-mode="${k}" onclick="setNoteMode('${k}')" aria-pressed="${k === mode}">${l}</button>`).join('')}</div>
      <button class="btn btn-secondary btn-sm" onclick="openNoteShare()">${icon('share')}<span>공유</span></button>
      <button class="btn btn-ghost btn-sm btn-icon" onclick="openNoteMenu(event, ${jsArg(n.id)})" title="더보기" aria-label="더보기">${icon('more')}</button>
    </div>
    <div class="note-doc" data-mode="${mode}" id="note-doc">
      <input class="note-title" id="note-title" maxlength="200" placeholder="제목 없음" aria-label="제목" />
      <div class="note-body">
        <div class="note-edit">
          <textarea id="note-text" class="note-text" spellcheck="false" placeholder="내용을 입력하세요. '/'로 블록 삽입, 이미지는 붙여넣기·끌어놓기" aria-label="본문 (마크다운)"></textarea>
          <div class="slash-menu hidden" id="slash-menu" role="listbox" aria-label="블록 삽입"></div>
        </div>
        <div class="note-preview md" id="note-preview"></div>
      </div>
      <div class="note-children">
        <div class="note-children-head"><span>하위 페이지${kids.length ? ` <span class="num">${kids.length}</span>` : ''}</span>
          <button class="btn btn-ghost btn-sm" onclick="createNote(${jsArg(n.id)})">${icon('plus')}하위 페이지</button></div>
        ${kids.map(c => `<a class="note-child" href="#notes/${esc(c.id)}">${icon('page')}<span>${esc(noteTitle(c))}</span></a>`).join('')}
      </div>
    </div>`;
  const title = document.getElementById('note-title');
  const ta = document.getElementById('note-text');
  title.value = n.title;
  ta.value = n.content; // value로 넣어야 맨 앞 줄바꿈이 보존됨
  title.addEventListener('input', () => {
    n.title = title.value;
    document.getElementById('note-crumb-cur').textContent = noteTitle(n);
    markNoteDirty();
  });
  title.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); ta.focus(); ta.setSelectionRange(0, 0); } });
  title.addEventListener('blur', () => saveNote());
  ta.addEventListener('input', onNoteInput);
  ta.addEventListener('keydown', onNoteKey);
  ta.addEventListener('click', checkSlash);
  ta.addEventListener('blur', () => { setTimeout(closeSlash, 150); saveNote(); });
  ta.addEventListener('paste', e => {
    const files = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith('image/'));
    if (files.length) { e.preventDefault(); uploadNoteImages(files); }
  });
  ta.addEventListener('dragover', e => { if ([...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
  ta.addEventListener('drop', e => {
    const files = [...(e.dataTransfer?.files || [])].filter(f => f.type.startsWith('image/'));
    if (files.length) { e.preventDefault(); ta.focus(); uploadNoteImages(files); }
  });
  document.getElementById('note-preview').addEventListener('change', e => {
    if (!e.target.matches('input[type=checkbox][data-line]')) return;
    ta.value = md.toggleTask(ta.value, Number(e.target.dataset.line));
    onNoteInput();
  });
  setNoteStatus(noteDirty ? 'saving' : 'saved');
  renderNotePreview();
  growNoteText();
  if (!n.title && !n.content) title.focus();
}

function setNoteMode(m) {
  noteMode = m;
  localStorage.setItem('notes.mode', m);
  const mode = effectiveMode();
  document.getElementById('note-doc').dataset.mode = mode;
  document.querySelectorAll('.note-modes .btn').forEach(b => {
    b.classList.toggle('active-filter', b.dataset.mode === mode);
    b.setAttribute('aria-pressed', b.dataset.mode === mode);
  });
  renderNotePreview();
  growNoteText();
}

function renderNotePreview() {
  const el = document.getElementById('note-preview');
  if (el && effectiveMode() !== 'edit') el.innerHTML = noteRender(noteCur.content) || '<p class="text-muted">내용이 없습니다.</p>';
}

// 텍스트 영역을 내용 높이에 맞춤 (페이지 전체가 스크롤)
function growNoteText() {
  const ta = document.getElementById('note-text');
  if (!ta) return;
  const y = window.scrollY;
  ta.style.height = 'auto';
  ta.style.height = `${ta.scrollHeight + 2}px`;
  window.scrollTo(0, y);
}

let notePreviewFrame = 0;
function onNoteInput() {
  const ta = document.getElementById('note-text');
  noteCur.content = ta.value;
  markNoteDirty();
  growNoteText();
  cancelAnimationFrame(notePreviewFrame);
  notePreviewFrame = requestAnimationFrame(renderNotePreview);
  checkSlash();
}

function setNoteStatus(s, msg) {
  const el = document.getElementById('note-status');
  if (!el) return;
  el.className = `note-status ${s}`;
  el.textContent = { saving: '저장 중…', saved: '저장됨', error: '오류' }[s];
  el.title = msg || '';
}

function markNoteDirty() {
  noteDirty = true;
  setNoteStatus('saving');
  clearTimeout(noteSaveTimer);
  noteSaveTimer = setTimeout(saveNote, 800);
}

async function saveNote() {
  clearTimeout(noteSaveTimer);
  if (noteSaving) { await noteSaving; return noteDirty ? saveNote() : undefined; }
  if (!noteCur || !noteDirty) return;
  const n = noteCur;
  noteDirty = false;
  noteSaving = api('PUT', `/api/notes/${encodeURIComponent(n.id)}`, { title: n.title, content: n.content }).then(meta => {
    const t = noteById(n.id);
    if (t) {
      const renamed = t.title !== meta.title;
      Object.assign(t, meta);
      if (renamed) renderNoteTree();
    }
    if (noteCur === n) setNoteStatus(noteDirty ? 'saving' : 'saved');
  }, e => {
    if (noteCur === n) noteDirty = true;
    setNoteStatus('error', e.message);
    toast(`저장 실패: ${e.message}`, 'error');
  }).finally(() => { noteSaving = null; });
  return noteSaving;
}
const flushNote = () => saveNote();

// 창을 닫을 때: 남은 변경을 keepalive 요청으로 전송 (64KB 넘으면 브라우저 경고로 막음)
window.addEventListener('beforeunload', e => {
  if (!noteCur || !noteDirty) return;
  const body = JSON.stringify({ title: noteCur.title, content: noteCur.content });
  if (body.length < 60000) {
    fetch(`/api/notes/${encodeURIComponent(noteCur.id)}`, { method: 'PUT', keepalive: true, headers: { 'Content-Type': 'application/json' }, body });
  } else { e.preventDefault(); e.returnValue = ''; }
});
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveNote(); });

window.addEventListener('hashchange', () => {
  const m = location.hash.match(NOTE_ID_RE);
  if (!m) return;
  if (document.getElementById('page-notes').classList.contains('hidden')) navigate('notes');
  else if (m[1] !== noteCur?.id) openNote(m[1]);
});

// ── 편집 키 처리 ──
const LIST_LINE_RE = /^(\s*)([-*+]|\d{1,9}[.)])\s+(\[[ xX]\]\s+)?/;
function lineAt(v, pos) {
  const start = v.lastIndexOf('\n', pos - 1) + 1;
  const e = v.indexOf('\n', pos);
  return { start, end: e < 0 ? v.length : e };
}

// 실행 취소 기록이 남도록 execCommand 우선, 안 되면 setRangeText
function taReplace(ta, start, end, text, caret) {
  if (!text && start === end) return;
  ta.focus();
  ta.setSelectionRange(start, end);
  if (!document.execCommand(text ? 'insertText' : 'delete', false, text)) {
    ta.setRangeText(text, start, end, 'end');
    onNoteInput();
  }
  if (caret != null) ta.setSelectionRange(caret, caret);
}

function onNoteKey(e) {
  const ta = e.target;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveNote(); return; }
  if (slash) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      slash.sel = (slash.sel + (e.key === 'ArrowDown' ? 1 : -1) + slash.items.length) % slash.items.length;
      return renderSlash();
    }
    if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); return applySlash(slash.items[slash.sel]); }
    if (e.key === 'Escape') { e.preventDefault(); slashOff = slash.start; return closeSlash(); }
  }
  const v = ta.value, s = ta.selectionStart;
  const { start, end } = lineAt(v, s);
  const line = v.slice(start, end);
  const lm = LIST_LINE_RE.exec(line);
  if (e.key === 'Tab' && lm && ta.selectionStart === ta.selectionEnd) {
    e.preventDefault();
    if (!e.shiftKey) return taReplace(ta, start, start, '  ', s + 2);
    const n = /^ {1,2}|^\t/.exec(line)?.[0].length || 0;
    if (n) taReplace(ta, start, start + n, '', Math.max(start, s - n));
    return;
  }
  // 목록에서 Enter: 다음 항목 표시 자동 입력, 빈 항목이면 목록 끝내기
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && lm && s === end && ta.selectionStart === ta.selectionEnd) {
    e.preventDefault();
    if (line.length === lm[0].length) return taReplace(ta, start, end, '', start);
    const num = /^\d+/.exec(lm[2]);
    const marker = num ? `${Number(num[0]) + 1}${lm[2].slice(num[0].length)}` : lm[2];
    const next = `\n${lm[1]}${marker} ${lm[3] ? '[ ] ' : ''}`;
    return taReplace(ta, s, s, next, s + next.length);
  }
}

// ── / 메뉴 ──
const SLASH_ITEMS = [
  { key: 'h1', label: '제목1', glyph: 'H1', kw: 'h1 heading title', text: '# ' },
  { key: 'h2', label: '제목2', glyph: 'H2', kw: 'h2 heading', text: '## ' },
  { key: 'h3', label: '제목3', glyph: 'H3', kw: 'h3 heading', text: '### ' },
  { key: 'ul', label: '글머리 목록', glyph: '•', kw: 'bullet list ul', text: '- ' },
  { key: 'ol', label: '번호 목록', glyph: '1.', kw: 'number list ol', text: '1. ' },
  { key: 'todo', label: '체크리스트', glyph: '[ ]', kw: 'todo check task', text: '- [ ] ' },
  { key: 'quote', label: '인용', glyph: '"', kw: 'quote', text: '> ' },
  { key: 'code', label: '코드 블록', glyph: '{ }', kw: 'code', text: '```\n', after: '\n```' },
  { key: 'hr', label: '구분선', glyph: '—', kw: 'divider hr line', text: '---\n' },
  { key: 'table', label: '표', glyph: '⊞', kw: 'table', text: '| 항목 | 내용 |\n| --- | --- |\n|  |  |' },
  { key: 'image', label: '이미지 업로드', icon: 'image', kw: 'image img upload' },
  { key: 'page', label: '하위 페이지', icon: 'page', kw: 'page sub' },
];

function checkSlash() {
  const ta = document.getElementById('note-text');
  if (!ta || ta.selectionStart !== ta.selectionEnd) return closeSlash();
  const v = ta.value, pos = ta.selectionStart;
  const { start, end } = lineAt(v, pos);
  const m = /^\/([^\s/]{0,12})$/.exec(v.slice(start, pos));
  if (!m || v.slice(pos, end).trim() || start === slashOff) return closeSlash();
  const q = m[1].toLowerCase();
  const items = SLASH_ITEMS.filter(it => !q || it.label.includes(q) || it.kw.includes(q));
  if (!items.length) return closeSlash();
  slash = { start, end: pos, q, sel: slash && slash.q === q ? Math.min(slash.sel, items.length - 1) : 0, items };
  renderSlash();
}

function closeSlash() {
  slash = null;
  document.getElementById('slash-menu')?.classList.add('hidden');
}

function renderSlash() {
  const el = document.getElementById('slash-menu');
  const ta = document.getElementById('note-text');
  el.innerHTML = slash.items.map((it, i) => `<div class="slash-item${i === slash.sel ? ' sel' : ''}" role="option" aria-selected="${i === slash.sel}" data-i="${i}">
    <span class="slash-glyph">${it.icon ? icon(it.icon) : esc(it.glyph)}</span><span>${esc(it.label)}</span></div>`).join('');
  el.querySelectorAll('.slash-item').forEach(x => x.addEventListener('mousedown', e => { e.preventDefault(); applySlash(slash.items[x.dataset.i]); }));
  const c = caretXY(ta, slash.start);
  el.style.top = `${ta.offsetTop + c.top + c.h + 4}px`;
  el.style.left = `${Math.min(ta.offsetLeft + c.left, ta.offsetLeft + ta.clientWidth - 220)}px`;
  el.classList.remove('hidden');
  el.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
}

// 캐럿 좌표: 같은 스타일의 숨은 div에 앞부분 텍스트를 넣어 측정
function caretXY(ta, pos) {
  const cs = getComputedStyle(ta);
  const d = document.createElement('div');
  for (const p of ['boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderLeftWidth',
    'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'tabSize']) d.style[p] = cs[p];
  Object.assign(d.style, { position: 'absolute', visibility: 'hidden', whiteSpace: 'pre-wrap', overflowWrap: 'break-word', top: '0', left: '-9999px' });
  d.textContent = ta.value.slice(0, pos);
  const span = document.createElement('span');
  span.textContent = '​';
  d.appendChild(span);
  document.body.appendChild(d);
  const r = { top: span.offsetTop - ta.scrollTop, left: span.offsetLeft, h: parseFloat(cs.lineHeight) || 20 };
  d.remove();
  return r;
}

async function applySlash(it) {
  const ta = document.getElementById('note-text');
  const { start, end } = slash;
  closeSlash();
  if (it.key === 'image') {
    taReplace(ta, start, end, '', start);
    return document.getElementById('note-image-input').click();
  }
  if (it.key === 'page') {
    taReplace(ta, start, end, '', start);
    const title = prompt('하위 페이지 제목', '새 페이지');
    if (title === null) return;
    const parent = noteCur;
    try {
      const child = await api('POST', '/api/notes', { parent_id: parent.id, title: title.trim() || '새 페이지' });
      notesTree.push(child);
      noteExpanded.add(parent.id);
      saveExpanded();
      renderNoteTree();
      if (noteCur === parent) {
        const link = `[${child.title.replace(/[[\]]/g, '')}](#notes/${child.id})`;
        taReplace(ta, ta.selectionStart, ta.selectionStart, link, ta.selectionStart + link.length);
        await saveNote();
        renderNoteEditor();
      }
    } catch (e) { toast(e.message, 'error'); }
    return;
  }
  const text = it.text + (it.after || '');
  taReplace(ta, start, end, text, start + it.text.length);
}

// ── 이미지 붙여넣기 / 끌어놓기 / 업로드 ──
document.getElementById('note-image-input').addEventListener('change', e => {
  const files = [...e.target.files];
  e.target.value = '';
  if (files.length) uploadNoteImages(files);
});

async function uploadNoteImages(files) {
  for (const f of files) {
    const ext = IMG_TYPES[f.type];
    if (!ext) { toast('png · jpg · gif · webp 이미지만 넣을 수 있습니다.', 'error'); continue; }
    const ta = document.getElementById('note-text');
    const n = noteCur;
    const tag = `![업로드 중…](uploading-${Math.random().toString(36).slice(2, 10)})`;
    const s = ta.selectionStart;
    const lead = s > 0 && ta.value[s - 1] !== '\n' ? '\n' : '';
    taReplace(ta, s, ta.selectionEnd, `${lead}${tag}\n`, s + lead.length + tag.length + 1);
    let img = '';
    try {
      const fd = new FormData();
      fd.append('file', f, /\.(png|jpe?g|gif|webp)$/i.test(f.name) ? f.name : `image.${ext}`);
      fd.append('category', 'note');
      const r = await fetch('/api/files/upload', { method: 'POST', body: fd });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || '업로드 실패');
      img = `![](/api/notes/images/${d.id})`;
    } catch (e) { toast(`${f.name || '이미지'}: ${e.message}`, 'error'); }
    if (noteCur === n) {
      const t = document.getElementById('note-text');
      const i = t.value.indexOf(tag);
      if (i >= 0) {
        t.setRangeText(img, i, i + tag.length + (img ? 0 : 1), 'preserve');
        onNoteInput();
      }
    } else {
      // 업로드 중 다른 노트로 이동했으면 저장된 본문에서 자리표시자를 교체
      try {
        const saved = await api('GET', `/api/notes/${encodeURIComponent(n.id)}`);
        await api('PUT', `/api/notes/${encodeURIComponent(n.id)}`, { content: saved.content.replace(tag, img) });
      } catch (e) { toast(e.message, 'error'); }
    }
  }
}

// ── 만들기 / 메뉴 / 이동 / 삭제 ──
async function createNote(parentId) {
  try {
    await flushNote();
    const n = await api('POST', '/api/notes', { parent_id: parentId, title: '' });
    notesTree.push(n);
    if (parentId) { noteExpanded.add(parentId); saveExpanded(); }
    document.getElementById('notes-search').value = '';
    if (!document.getElementById('page-notes').classList.contains('hidden')) return openNote(n.id);
    history.replaceState(null, '', `#notes/${n.id}`);
    navigate('notes');
  } catch (e) { toast(e.message, 'error'); }
}

function openNoteMenu(e, id) {
  e.preventDefault();
  e.stopPropagation();
  const n = noteById(id);
  if (!n) return;
  noteMenuId = id;
  const el = document.getElementById('note-menu');
  el.innerHTML = `
    <button role="menuitem" onclick="toggleNoteFav()">${icon('star')}${n.favorite ? '즐겨찾기 해제' : '즐겨찾기'}</button>
    <button role="menuitem" onclick="createNote(${jsArg(id)})">${icon('plus')}하위 페이지 추가</button>
    <button role="menuitem" onclick="openNoteMove()">${icon('move')}이동</button>
    <button role="menuitem" class="danger" onclick="deleteNote()">${icon('trash')}삭제</button>`;
  const r = e.currentTarget.getBoundingClientRect();
  el.classList.remove('hidden');
  el.style.top = `${Math.min(r.bottom + 4, innerHeight - el.offsetHeight - 8)}px`;
  el.style.left = `${Math.max(8, Math.min(r.left, innerWidth - el.offsetWidth - 8))}px`;
  el.querySelector('button').focus();
}
function closeNoteMenu() { document.getElementById('note-menu').classList.add('hidden'); }
document.addEventListener('click', e => { if (!e.target.closest('#note-menu')) closeNoteMenu(); });
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  closeNoteMenu();
  ['modal-note-share', 'modal-note-move', 'modal-note-trash'].forEach(closeModal);
});

async function toggleNoteFav() {
  closeNoteMenu();
  const n = noteById(noteMenuId);
  try {
    Object.assign(n, await api('PUT', `/api/notes/${encodeURIComponent(n.id)}`, { favorite: !n.favorite }));
    renderNoteTree();
  } catch (e) { toast(e.message, 'error'); }
}

function openNoteMove() {
  closeNoteMenu();
  noteMoveId = noteMenuId;
  const n = noteById(noteMoveId);
  document.getElementById('note-move-title').textContent = `이동 · ${noteTitle(n)}`;
  const opts = ['<option value="">(최상위)</option>'];
  const walk = (pid, depth) => noteKids(pid).forEach(c => {
    if (c.id === noteMoveId) return; // 자기 자신과 하위는 후보에서 제외
    opts.push(`<option value="${esc(c.id)}"${c.id === parentOf(n) ? ' selected' : ''}>${'   '.repeat(depth)}${esc(noteTitle(c))}</option>`);
    walk(c.id, depth + 1);
  });
  walk(null, 0);
  document.getElementById('note-move-parent').innerHTML = opts.join('');
  openModal('modal-note-move');
  document.getElementById('note-move-parent').focus();
}

async function confirmNoteMove() {
  closeModal('modal-note-move');
  await moveNote(noteMoveId, document.getElementById('note-move-parent').value || null);
}

async function moveNote(id, parentId, position) {
  try {
    await api('POST', `/api/notes/${encodeURIComponent(id)}/move`, { parent_id: parentId, position });
    if (parentId) { noteExpanded.add(parentId); saveExpanded(); }
    await loadNotes();
  } catch (e) { toast(e.message, 'error'); }
}

async function deleteNote() {
  closeNoteMenu();
  const n = noteById(noteMenuId);
  const sub = noteKids(n.id).length ? ' 하위 페이지도 함께 이동합니다.' : '';
  if (!confirm(`'${noteTitle(n)}' 페이지를 휴지통으로 옮길까요?${sub}`)) return;
  try {
    if (noteCur && inSubtree(noteCur.id, n.id)) { await flushNote(); noteCur = null; noteDirty = false; history.replaceState(null, '', '#notes'); }
    await api('DELETE', `/api/notes/${encodeURIComponent(n.id)}`);
    toast('휴지통으로 옮겼습니다.');
    await loadNotes();
  } catch (e) { toast(e.message, 'error'); }
}

// ── 휴지통 ──
async function openNoteTrash() {
  let items;
  try { items = await api('GET', '/api/notes/trash'); } catch (e) { return toast(e.message, 'error'); }
  document.getElementById('note-trash-body').innerHTML = items.length
    ? `<div class="flex flex-col">${items.map(t => `<div class="list-row">
        <div style="min-width:0"><div class="list-name">${esc(noteTitle(t))}</div><div class="text-sm text-muted num">삭제 ${esc(t.deleted_at.slice(0, 16))}</div></div>
        <div class="actions">
          <button class="btn btn-secondary btn-sm" onclick="restoreNote(${jsArg(t.id)})">${icon('undo')}복원</button>
          <button class="btn btn-danger btn-sm" onclick="purgeNote(${jsArg(t.id)})">${icon('trash')}영구 삭제</button>
        </div></div>`).join('')}</div>`
    : '<p class="empty">휴지통이 비어 있습니다.</p>';
  openModal('modal-note-trash');
}

async function restoreNote(id) {
  try { await api('POST', `/api/notes/${encodeURIComponent(id)}/restore`); toast('복원했습니다.'); await loadNotes(); openNoteTrash(); }
  catch (e) { toast(e.message, 'error'); }
}

async function purgeNote(id) {
  if (!confirm('영구 삭제하면 되돌릴 수 없습니다. 하위 페이지와 공유 링크도 함께 삭제됩니다.')) return;
  try { await api('DELETE', `/api/notes/${encodeURIComponent(id)}/permanent`); toast('영구 삭제했습니다.'); openNoteTrash(); }
  catch (e) { toast(e.message, 'error'); }
}

// ── 트리 끌어놓기: 행 위/아래 1/4 = 형제 순서, 가운데 = 하위로 넣기 ──
(function () {
  const tree = document.getElementById('notes-tree');
  const zone = (e, row) => {
    const r = row.getBoundingClientRect(), y = e.clientY - r.top;
    return y < r.height * 0.25 ? 'before' : y > r.height * 0.75 ? 'after' : 'inside';
  };
  const clear = () => tree.querySelectorAll('.drop-before, .drop-after, .drop-inside').forEach(x => x.classList.remove('drop-before', 'drop-after', 'drop-inside'));
  tree.addEventListener('dragstart', e => {
    const row = e.target.closest?.('.tree-row[data-id]');
    if (!row) return;
    noteDragId = row.dataset.id;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', noteDragId);
    row.classList.add('dragging');
  });
  tree.addEventListener('dragover', e => {
    const row = e.target.closest('.tree-row[data-id]');
    if (!noteDragId || !row || row.dataset.id === noteDragId || inSubtree(row.dataset.id, noteDragId)) return;
    e.preventDefault();
    clear();
    row.classList.add(`drop-${zone(e, row)}`);
  });
  tree.addEventListener('dragleave', e => { if (!tree.contains(e.relatedTarget)) clear(); });
  tree.addEventListener('drop', e => {
    const row = e.target.closest('.tree-row[data-id]');
    const id = noteDragId;
    clear();
    if (!id || !row || row.dataset.id === id) return;
    e.preventDefault();
    const target = noteById(row.dataset.id), z = zone(e, row);
    if (z === 'inside') return moveNote(id, target.id);
    const pid = parentOf(target);
    const sibs = noteKids(pid).filter(x => x.id !== id);
    moveNote(id, pid, sibs.indexOf(target) + (z === 'after' ? 1 : 0));
  });
  tree.addEventListener('dragend', () => { noteDragId = null; clear(); tree.querySelector('.dragging')?.classList.remove('dragging'); });
})();

// ── 공유 ──
async function openNoteShare() {
  if (!noteCur) return;
  await flushNote();
  document.getElementById('note-share-title').textContent = `노트 공유 · ${noteTitle(noteCur)}`;
  document.getElementById('note-share-label').value = '';
  document.getElementById('note-share-days').value = '30';
  document.getElementById('note-share-children').checked = noteKids(noteCur.id).length > 0;
  document.getElementById('note-links').innerHTML = '';
  openModal('modal-note-share');
  loadNoteLinks();
}

async function loadNoteLinks() {
  try { noteLinks = await api('GET', `/api/note-share-links?note_id=${encodeURIComponent(noteCur.id)}`); }
  catch (e) { return toast(e.message, 'error'); }
  document.getElementById('note-links').innerHTML = noteLinks.length
    ? `<div class="card table-card"><div class="table-wrap"><table id="note-link-table">
      <thead><tr><th>받는 사람</th><th>범위</th><th>상태</th><th>조회</th><th>마지막 조회</th><th>만료</th><th aria-label="작업"></th></tr></thead>
      <tbody>${noteLinks.map(l => `<tr class="${l.status === 'active' ? '' : 'row-muted'}">
        <td><div class="file-name">${esc(l.label || '(이름 없음)')}</div><div class="text-sm text-muted num">생성 ${esc(l.created_at?.slice(0, 10))}</div></td>
        <td class="text-muted" style="white-space:nowrap">${l.include_children ? '하위 포함' : '이 페이지'}</td>
        <td>${shareStatus(l.status)}</td>
        <td class="num">${esc(l.view_count)}</td>
        <td class="num text-muted" style="white-space:nowrap">${esc(l.last_viewed_at?.slice(0, 16) || '-')}</td>
        <td class="num text-muted" style="white-space:nowrap">${esc(l.expires_at?.slice(0, 10) || '무기한')}</td>
        <td><div class="actions">
          ${l.status === 'active' ? `<button class="btn btn-ghost btn-sm btn-icon" onclick="copyText(${jsArg(l.url)}, 'URL이 복사되었습니다.')" title="URL 복사" aria-label="URL 복사">${icon('copy')}</button>` : ''}
          <button class="btn btn-ghost btn-sm btn-icon" onclick="viewShareLog(${jsArg(l.id)}, 'note')" title="열람 기록" aria-label="열람 기록">${icon('log')}</button>
          ${l.status === 'active' ? `<button class="btn btn-ghost btn-sm btn-icon" onclick="revokeShareLink(${jsArg(l.id)}, 'note')" title="폐기" aria-label="폐기">${icon('ban')}</button>` : ''}
          <button class="btn btn-danger btn-sm btn-icon" onclick="deleteShareLink(${jsArg(l.id)}, 'note')" title="삭제" aria-label="삭제">${icon('trash')}</button>
        </div></td></tr>`).join('')}</tbody></table></div></div>`
    : '<p class="empty">이 노트의 공유 링크가 없습니다.</p>';
}

async function createNoteLink() {
  const days = document.getElementById('note-share-days').value;
  try {
    const link = await api('POST', '/api/note-share-links', {
      note_id: noteCur.id,
      label: document.getElementById('note-share-label').value.trim(),
      days: days ? Number(days) : null,
      include_children: document.getElementById('note-share-children').checked,
    });
    document.getElementById('note-share-label').value = '';
    await copyText(link.url, '링크를 만들고 URL을 복사했습니다.');
    loadNoteLinks();
  } catch (e) { toast(e.message, 'error'); }
}

addEventListener('resize', () => {
  const doc = document.getElementById('note-doc');
  if (doc && doc.dataset.mode !== effectiveMode()) setNoteMode(noteMode);
});
