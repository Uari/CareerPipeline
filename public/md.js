/* 안전한 마크다운 렌더러 — 소유자 미리보기(notes.js)와 공개 노트(n.html)가 함께 사용. node에서도 require 가능(테스트).
   원칙: 모든 텍스트를 먼저 이스케이프하고, 허용한 태그·속성만 직접 만든다. 원본 HTML은 절대 통과시키지 않는다.
   링크는 http(s)/mailto/#notes/<id>만, 이미지는 이 앱의 노트 이미지 URL만 (그 외 이미지는 링크 또는 대체 텍스트). */
(function () {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  const IMG_RE = new RegExp(`^/api/(?:notes|public/notes/[A-Za-z0-9_-]{43})/images/${UUID}$`, 'i');
  const NOTE_HREF_RE = new RegExp(`^#notes/${UUID}$`, 'i');
  const ID_RE = new RegExp(`^${UUID}$`, 'i');
  const SLOT_RE = /\u0000(\d+)\u0000/g;

  // u는 이미 이스케이프된 문자열이라 따옴표·꺾쇠가 없음 → 속성값에 그대로 넣어도 탈출 불가
  function linkOpen(u) {
    if (/\u0000|&(quot|lt|gt|#39);/.test(u)) return ''; // 따옴표·꺾쇠가 든 URL은 링크로 만들지 않음
    if (/^(https?:\/\/|mailto:)\S+$/i.test(u)) return `<a href="${u}" target="_blank" rel="noopener noreferrer">`;
    if (NOTE_HREF_RE.test(u)) return `<a href="${u}">`;
    return '';
  }

  function inline(text, opt) {
    const slots = [];
    const put = html => `\u0000${slots.push(html) - 1}\u0000`;
    let s = String(text).replace(/\u0000/g, '');
    s = s.replace(/`([^`]+)`/g, (_, c) => put(`<code>${esc(c)}</code>`));
    // [[페이지 제목]] → 같은 제목의 노트 링크 (resolve가 id를 주면)
    s = s.replace(/\[\[([^\[\]\n]+)\]\]/g, (m, t) => {
      const id = opt.resolve && opt.resolve(t.trim());
      return id && ID_RE.test(id) ? put(`<a href="#notes/${id}" class="md-wiki">${esc(t.trim())}</a>`) : m;
    });
    s = esc(s);
    s = s.replace(/!\[([^\]]*)\]\(([^()\s]+)\)/g, (_, alt, url) => {
      const a = alt.replace(SLOT_RE, '');
      if (IMG_RE.test(url)) return put(`<img src="${url}" alt="${a}" loading="lazy">`);
      const open = linkOpen(url);
      return open ? put(open) + (a || url) + put('</a>') : a;
    });
    s = s.replace(/\[([^\]]+)\]\(([^()\s]+)\)/g, (_, label, url) => {
      const open = linkOpen(url);
      return open ? put(open) + label + put('</a>') : label;
    });
    s = s.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
      .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>')
      .replace(/(^|[^*\w])\*(?=\S)([^*]*?\S)\*(?![*\w])/g, '$1<em>$2</em>')
      .replace(/(^|[^_\w])_(?=\S)([^_]*?\S)_(?!\w)/g, '$1<em>$2</em>');
    return s.replace(SLOT_RE, (_, i) => slots[i]);
  }

  const FENCE_RE = /^\s*(`{3,}|~{3,})/;
  const HEAD_RE = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
  const HR_RE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
  const QUOTE_RE = /^\s*>/;
  const LIST_RE = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
  const SEP_RE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
  const isTable = (lines, i) => lines[i].includes('|') && i + 1 < lines.length && lines[i + 1].includes('|') && SEP_RE.test(lines[i + 1]);
  const startsBlock = (lines, i) => FENCE_RE.test(lines[i]) || HEAD_RE.test(lines[i]) || HR_RE.test(lines[i]) ||
    QUOTE_RE.test(lines[i]) || LIST_RE.test(lines[i]) || isTable(lines, i);
  const cells = l => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());

  // 들여쓰기가 부모보다 2칸 이상 깊으면 하위 목록
  function list(items, opt) {
    let html = '', open = null, k = 0;
    while (k < items.length) {
      const it = items[k++];
      const kids = [];
      while (k < items.length && items[k].indent >= it.indent + 2) kids.push(items[k++]);
      const tag = it.ordered ? 'ol' : 'ul';
      if (open !== tag) {
        if (open) html += `</${open}>`;
        html += `<${tag}${it.ordered && it.num !== 1 ? ` start="${it.num}"` : ''}>`;
        open = tag;
      }
      let text = it.text, cls = '';
      const t = /^\[([ xX])\]\s+([\s\S]*)$/.exec(text) || /^\[([ xX])\]$/.exec(text);
      if (t) {
        cls = ' class="md-task"';
        text = t[2] || '';
      }
      const box = t ? `<input type="checkbox" data-line="${it.line}"${t[1] === ' ' ? '' : ' checked'}${opt.tasks ? '' : ' disabled'}> ` : '';
      html += `<li${cls}>${box}${text.split('\n').map(l => inline(l, opt)).join('<br>')}${kids.length ? list(kids, opt) : ''}</li>`;
    }
    return html + `</${open}>`;
  }

  function blocks(lines, base, opt) {
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      let m;
      if (!line.trim()) { i++; continue; }
      if ((m = FENCE_RE.exec(line))) {
        const buf = [];
        for (i++; i < lines.length && !lines[i].trim().startsWith(m[1]); i++) buf.push(lines[i]);
        i++;
        out.push(`<pre><code>${esc(buf.join('\n'))}</code></pre>`);
      } else if ((m = HEAD_RE.exec(line))) {
        const n = Math.min(3, m[1].length);
        out.push(`<h${n}>${inline(m[2], opt)}</h${n}>`);
        i++;
      } else if (HR_RE.test(line)) {
        out.push('<hr>');
        i++;
      } else if (QUOTE_RE.test(line)) {
        const start = i, buf = [];
        while (i < lines.length && QUOTE_RE.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ''));
        out.push(`<blockquote>${blocks(buf, base + start, opt)}</blockquote>`);
      } else if (isTable(lines, i)) {
        const head = cells(line);
        const align = cells(lines[i + 1]).map(c => c.endsWith(':') ? (c.startsWith(':') ? 'center' : 'right') : '');
        const rows = [];
        for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) rows.push(cells(lines[i]));
        const cell = (tag, c, j) => `<${tag}${align[j] ? ` style="text-align:${align[j]}"` : ''}>${inline(c, opt)}</${tag}>`;
        out.push(`<div class="md-table"><table><thead><tr>${head.map((c, j) => cell('th', c, j)).join('')}</tr></thead>` +
          `<tbody>${rows.map(r => `<tr>${head.map((_, j) => cell('td', r[j] ?? '', j)).join('')}</tr>`).join('')}</tbody></table></div>`);
      } else if (LIST_RE.test(line)) {
        const items = [];
        while (i < lines.length) {
          const lm = LIST_RE.exec(lines[i]);
          if (lm && !HR_RE.test(lines[i])) {
            items.push({ indent: lm[1].replace(/\t/g, '  ').length, ordered: /\d/.test(lm[2]), num: parseInt(lm[2], 10), text: lm[3], line: base + i });
          } else if (items.length && /^\s{2,}\S/.test(lines[i]) && !startsBlock(lines, i)) {
            items[items.length - 1].text += '\n' + lines[i].trim(); // 들여쓴 이어지는 줄
          } else break;
          i++;
        }
        out.push(list(items, opt));
      } else {
        const buf = [];
        do buf.push(lines[i++].trim()); while (i < lines.length && lines[i].trim() && !startsBlock(lines, i));
        out.push(`<p>${buf.map(l => inline(l, opt)).join('<br>')}</p>`);
      }
    }
    return out.join('\n');
  }

  // opt.tasks: 체크박스 클릭 가능(소유자), opt.resolve(title) → 노트 id ([[제목]] 링크용)
  function render(src, opt = {}) {
    return blocks(String(src ?? '').replace(/\r\n?/g, '\n').split('\n'), 0, opt);
  }

  // 미리보기 체크박스 → 원문 n번째 줄의 [ ] ↔ [x]
  function toggleTask(src, n) {
    const lines = String(src).split('\n');
    if (lines[n] !== undefined) lines[n] = lines[n].replace(/^(\s*(?:>\s?)*\s*(?:[-*+]|\d{1,9}[.)])\s+)\[([ xX])\]/, (_, p, c) => `${p}[${c === ' ' ? 'x' : ' '}]`);
    return lines.join('\n');
  }

  const api = { render, esc, toggleTask };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.md = api;
})();
