// 마크다운 렌더러: 지원 문법 + XSS (허용한 태그·속성·URL만 나오는지 구조적으로 검사)
const { test } = require('node:test');
const assert = require('node:assert');
const md = require('../public/md.js');

const IMG = '/api/notes/images/123e4567-e89b-42d3-a456-426614174000';
const TAGS = new Set(['h1', 'h2', 'h3', 'p', 'br', 'strong', 'em', 'del', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'input', 'hr', 'div', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'a', 'img']);
const ATTRS = new Set(['href', 'target', 'rel', 'class', 'src', 'alt', 'loading', 'type', 'data-line', 'checked', 'disabled', 'start', 'style']);

// 모든 '<'는 허용 태그의 시작이어야 하고, 속성은 화이트리스트·URL은 허용 스킴만
function assertSafe(html) {
  const tagRe = /<\/?([a-z0-9]+)((?:\s+[a-z-]+(?:="[^"<>]*")?)*)\s*>/g;
  const stripped = html.replace(tagRe, (m, name, attrs) => {
    assert.ok(TAGS.has(name), `tag ${name} in ${html}`);
    for (const [, k, v = ''] of attrs.matchAll(/\s+([a-z-]+)(?:="([^"]*)")?/g)) {
      assert.ok(ATTRS.has(k), `attr ${k} in ${html}`);
      if (k === 'href') assert.match(v, /^(https?:\/\/|mailto:|#notes\/)/i, `href ${v}`);
      if (k === 'src') assert.match(v, /^\/api\/(notes|public\/notes\/[A-Za-z0-9_-]{43})\/images\/[0-9a-f-]{36}$/, `src ${v}`);
      if (k === 'style') assert.match(v, /^text-align:(left|right|center)$/);
    }
    return '';
  });
  assert.ok(!/[<>"]/.test(stripped), `raw markup left: ${stripped}`);
}

test('renders supported syntax', () => {
  const html = md.render([
    '# 제목', '## 둘', '### 셋', '문단 **굵게** *기울임* ~~취소~~ `코드`', '다음 줄',
    '', '- a', '  - b', '- [ ] 할 일', '- [x] 완료', '1. 하나', '2. 둘',
    '> 인용', '```', '<b>그대로</b>', '```', '---',
    '| A | B |', '| --- | --: |', '| 1 | 2 |',
    '[링크](https://example.com/a?b=1&c=2) [메일](mailto:a@b.c) [노트](#notes/123e4567-e89b-42d3-a456-426614174000)',
    `![그림](${IMG})`, '[[다른 페이지]]',
  ].join('\n'), { resolve: t => t === '다른 페이지' ? '123e4567-e89b-42d3-a456-426614174000' : null });
  assertSafe(html);
  for (const s of ['<h1>제목</h1>', '<h2>둘</h2>', '<h3>셋</h3>', '<strong>굵게</strong>', '<em>기울임</em>', '<del>취소</del>', '<code>코드</code>',
    '<br>다음 줄', '<ul><li>a<ul><li>b</li></ul></li>', '<input type="checkbox" data-line="8" disabled>', 'data-line="9" checked disabled',
    '<ol><li>하나</li>', '<blockquote><p>인용</p></blockquote>', '<pre><code>&lt;b&gt;그대로&lt;/b&gt;</code></pre>', '<hr>',
    '<th style="text-align:right">B</th>', 'href="https://example.com/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer"',
    'href="mailto:a@b.c"', 'href="#notes/123e4567-e89b-42d3-a456-426614174000">노트</a>', `<img src="${IMG}" alt="그림"`,
    'class="md-wiki">다른 페이지</a>']) assert.ok(html.includes(s), `missing ${s}\n${html}`);
  assert.ok(!md.render('- [ ] x', { tasks: true }).includes('disabled'));
});

test('XSS: raw html, javascript: urls, attribute injection, foreign images', () => {
  const cases = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '"><svg onload=alert(1)>',
    '[click](javascript:alert(1))',
    '[click](javascript:alert`1`)',
    '[click](JaVaScRiPt:alert)',
    '[click](data:text/html;base64,PHNjcmlwdD4=)',
    '[x" onmouseover="alert(1)](https://a.com)',
    '[x](https://a.com/"onmouseover="alert)',
    "[x](https://a.com/'onmouseover='alert)",
    '[x](https://a.com/<script>)',
    '![a](javascript:alert(1))',
    '![a" onerror="alert(1)](/api/notes/images/123e4567-e89b-42d3-a456-426614174000)',
    '![a](https://evil.example/x.png)',
    '![a](/api/notes/images/../../files/download/x)',
    '`<script>` **<b>bold</b>** _<i>x</i>_',
    '# <img src=x onerror=alert(1)>',
    '- [ ] <script>x</script>',
    '| <b>a</b> | b |\n| - | - |\n| <i>1</i> | [x](javascript:1) |',
    '> <iframe src=//evil>',
    '[[<script>]]',
    '&lt;script&gt; &#106;avascript:',
    '\u0000<script>\u00000\u0000',
    '[a](\u00000\u0000)',
  ];
  for (const c of cases) {
    const html = md.render(c, { tasks: true, resolve: () => '123e4567-e89b-42d3-a456-426614174000' });
    assertSafe(html);
    assert.ok(!/<(script|iframe|svg|b|i)\b/i.test(html), `${c} → ${html}`); // 원본 태그는 이스케이프된 텍스트로만
    assert.ok(!/href="[^"]*javascript:|href="data:/i.test(html), `${c} → ${html}`);
  }
  assert.ok(!md.render('[[x]]', { resolve: () => '"><script>' }).includes('<a'), 'resolve result must be a uuid');
  assert.strictEqual(md.render('![a](https://evil.example/x.png)'), '<p><a href="https://evil.example/x.png" target="_blank" rel="noopener noreferrer">a</a></p>');
});

test('toggleTask flips only the checkbox on that line', () => {
  const src = '# t\n- [ ] a\n  - [x] b\n> - [ ] c\n- [ ]not task';
  assert.strictEqual(md.toggleTask(src, 1), '# t\n- [x] a\n  - [x] b\n> - [ ] c\n- [ ]not task');
  assert.strictEqual(md.toggleTask(src, 2), '# t\n- [ ] a\n  - [ ] b\n> - [ ] c\n- [ ]not task');
  assert.strictEqual(md.toggleTask(src, 3), '# t\n- [ ] a\n  - [x] b\n> - [x] c\n- [ ]not task');
  assert.strictEqual(md.toggleTask(src, 0), src);
});
