import { describe, expect, it } from 'vitest';
import {
  MAX_HIGHLIGHT_LENGTH,
  detectHighlightLanguage,
  escapeHtml,
  highlightBody,
  highlightHeaders,
  highlightHttpMessage,
  highlightMessage,
} from '@/common/toolkit/syntax-highlight';

function withoutHighlightSpans(html: string): string {
  return html.replace(/<span class="hl-[a-z-]+">/g, '').replace(/<\/span>/g, '');
}

function decodeHighlightedText(html: string): string {
  return withoutHighlightSpans(html)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

function expectSafeTokenMarkup(html: string): void {
  const tags = html.match(/<[^>]*>/g) ?? [];
  for (const tag of tags) {
    expect(tag).toMatch(/^<\/?span(?: class="hl-[a-z-]+")?>$/);
  }
  expect(withoutHighlightSpans(html)).not.toMatch(/[<>]/);
}

describe('content-type detection', () => {
  it('maps MIME types case-insensitively and ignores parameters/suffixes', () => {
    expect(detectHighlightLanguage('application/json; charset=utf-8')).toBe('json');
    expect(detectHighlightLanguage('application/problem+json')).toBe('json');
    expect(detectHighlightLanguage('TEXT/HTML')).toBe('html');
    expect(detectHighlightLanguage('application/xhtml+xml')).toBe('html');
    expect(detectHighlightLanguage('application/atom+xml')).toBe('xml');
    expect(detectHighlightLanguage('image/svg+xml')).toBe('xml');
    expect(detectHighlightLanguage('text/css')).toBe('css');
    expect(detectHighlightLanguage('text/javascript')).toBe('javascript');
    expect(detectHighlightLanguage('application/javascript')).toBe('javascript');
    expect(detectHighlightLanguage('application/x-www-form-urlencoded; charset=UTF-8')).toBe(
      'form',
    );
    expect(detectHighlightLanguage('text/plain', '{"a":1}')).toBe('plain');
    expect(detectHighlightLanguage('', 'plain text')).toBe('plain');
  });

  it('sniffs well-known body shapes when the content type is absent or generic', () => {
    expect(detectHighlightLanguage('', ' \n {"a":1}')).toBe('json');
    expect(detectHighlightLanguage('', '<!doctype html><div>x</div>')).toBe('html');
    expect(detectHighlightLanguage('', '<?xml version="1.0"?><root/>')).toBe('xml');
    expect(detectHighlightLanguage('', '.card { color: red; }')).toBe('css');
    expect(detectHighlightLanguage('', 'a=1&b=two')).toBe('form');
    expect(detectHighlightLanguage('application/octet-stream', '{"a":1}')).toBe('json');
  });
});

describe('JSON highlighting', () => {
  it('highlights keys, strings, numbers, literals and punctuation', () => {
    const html = highlightBody(
      '{"id": 42, "name": "item 7", "ok": true, "none": null, "nested": {"x": -1.5e2}}',
      'application/json',
    );
    expect(html).toContain(
      '<span class="hl-key">&quot;id&quot;</span><span class="hl-punct">:</span> <span class="hl-num">42</span>',
    );
    expect(html).toContain(
      '<span class="hl-key">&quot;name&quot;</span><span class="hl-punct">:</span> <span class="hl-str">&quot;item 7&quot;</span>',
    );
    expect(html).toContain('<span class="hl-bool">true</span>');
    expect(html).toContain('<span class="hl-bool">null</span>');
    expect(html).toContain('<span class="hl-num">-1.5e2</span>');
    expect(html).toContain('<span class="hl-punct">{</span>');
    expectSafeTokenMarkup(html);
  });

  it('does not re-tokenize numbers or keywords inside strings', () => {
    const html = highlightBody('{"text":"42 true null -7.5 <tag>"}', 'application/json');
    expect(html).toContain('<span class="hl-str">&quot;42 true null -7.5 &lt;tag&gt;&quot;</span>');
    expect(html).not.toMatch(/hl-(num|bool|tag)/);
  });
});

describe('HTML and XML highlighting', () => {
  it('highlights tags, attributes, comments and embedded CSS/JS', () => {
    const html = highlightBody(
      '<!doctype html>\n<div class="card" data-n="42"><!-- note --><span>42 true</span><style>.x { color: #fff; }</style><script>const n = 42; // hi\nconst s = "42";</script></div>',
      'text/html',
    );
    expect(html).toContain('<span class="hl-meta">&lt;!doctype html&gt;</span>');
    expect(html).toContain('<span class="hl-tag">div</span>');
    expect(html).toContain(
      '<span class="hl-attr">class</span><span class="hl-punct">=</span><span class="hl-str">&quot;card&quot;</span>',
    );
    expect(html).toContain('<span class="hl-comment">&lt;!-- note --&gt;</span>');
    expect(html).toContain('>42 true<span class="hl-punct">&lt;/');
    expect(html).toContain(
      '<span class="hl-keyword">const</span> n <span class="hl-punct">=</span> <span class="hl-num">42</span>',
    );
    expect(html).toContain('<span class="hl-property">color</span>');
    expect(html).toContain('<span class="hl-num">#fff</span>');
    expect(html).toContain('<span class="hl-str">&quot;42&quot;</span>');
    expectSafeTokenMarkup(html);
  });

  it('does not color numbers inside attribute values', () => {
    const html = highlightBody('<div data-n="42"></div>', 'text/html');
    expect(html).toContain('<span class="hl-str">&quot;42&quot;</span>');
    expect(html).not.toContain('hl-num');
  });

  it('uses JSON highlighting for script blocks with a JSON type', () => {
    const html = highlightBody('<script type="application/json">{"a": 1}</script>', 'text/html');
    expect(html).toContain('<span class="hl-key">&quot;a&quot;</span>');
    expect(html).toContain('<span class="hl-num">1</span>');
  });

  it('highlights XML declarations, self-closing tags and CDATA', () => {
    const html = highlightBody(
      '<?xml version="1.0"?><note id="1"><to>Alice</to><br/><![CDATA[<raw>]]></note>',
      'application/xml',
    );
    expect(html).toContain('<span class="hl-meta">&lt;?xml version=&quot;1.0&quot;?&gt;</span>');
    expect(html).toContain('<span class="hl-tag">note</span>');
    expect(html).toContain(
      '<span class="hl-attr">id</span><span class="hl-punct">=</span><span class="hl-str">&quot;1&quot;</span>',
    );
    expect(html).toContain('<span class="hl-tag">br</span><span class="hl-punct">/&gt;</span>');
    expect(html).toContain('<span class="hl-value">&lt;![CDATA[&lt;raw&gt;]]&gt;</span>');
    expectSafeTokenMarkup(html);
  });
});

describe('CSS highlighting', () => {
  it('highlights selectors, properties, values, comments and at-rules', () => {
    const css = highlightBody(
      '.btn, #main { color: #ff5500; margin: 10px; font-family: "Inter", sans-serif; /* note */ }\n@media (max-width: 600px) { .btn { display: none !important; } }\n@keyframes fade { from { opacity: 0; } to { opacity: 1; } }',
      'text/css',
    );
    expect(css).toContain('<span class="hl-selector">btn</span>');
    expect(css).toContain('<span class="hl-selector">main</span>');
    expect(css).toContain('<span class="hl-property">color</span>');
    expect(css).toContain('<span class="hl-num">#ff5500</span>');
    expect(css).toContain('<span class="hl-num">10px</span>');
    expect(css).toContain('<span class="hl-str">&quot;Inter&quot;</span>');
    expect(css).toContain('<span class="hl-comment">/* note */</span>');
    expect(css).toContain('<span class="hl-keyword">@media</span>');
    expect(css).toContain('<span class="hl-keyword">@keyframes</span>');
    expect(css).toContain('<span class="hl-selector">from</span>');
    expect(css).toContain('<span class="hl-value">none</span>');
    expect(css).toContain('<span class="hl-keyword">!important</span>');
    expectSafeTokenMarkup(css);
  });
});

describe('JavaScript highlighting', () => {
  it('highlights keywords, functions, strings, numbers, regexes and comments without overlap', () => {
    const js = highlightBody(
      '// note\nconst count = 42; const text = "42 true // not a comment"; function greet(name) { return `hi ${name}`; } const re = /ab+c/gi; const ratio = total / 2; /* block */',
      'text/javascript',
    );
    expect(js).toContain('<span class="hl-comment">// note</span>');
    expect(js).toContain('<span class="hl-keyword">const</span>');
    expect(js).toContain('<span class="hl-num">42</span>');
    expect(js).toContain('<span class="hl-str">&quot;42 true // not a comment&quot;</span>');
    expect(js).toContain(
      '<span class="hl-keyword">function</span> <span class="hl-function">greet</span>',
    );
    expect(js).toContain(
      '<span class="hl-keyword">return</span> <span class="hl-str">`hi ${name}`</span>',
    );
    expect(js).toContain('<span class="hl-regex">/ab+c/gi</span>');
    expect(js).toContain('<span class="hl-comment">/* block */</span>');
    expect(js).toContain('total <span class="hl-punct">/</span> <span class="hl-num">2</span>');
    expectSafeTokenMarkup(js);
  });

  it('highlights quoted object keys as keys', () => {
    const js = highlightBody('const cfg = {"count": 42};', 'application/javascript');
    expect(js).toContain('<span class="hl-key">&quot;count&quot;</span>');
    expect(js).not.toContain('<span class="hl-str">&quot;count&quot;</span>');
  });
});

describe('form-urlencoded highlighting', () => {
  it('highlights keys and values without coloring numbers inside values', () => {
    const form = highlightBody(
      'user=alice&count=42&note=true%20value&empty=&flag',
      'application/x-www-form-urlencoded',
    );
    expect(form).toContain(
      '<span class="hl-key">user</span><span class="hl-punct">=</span><span class="hl-str">alice</span><span class="hl-punct">&amp;</span><span class="hl-key">count</span><span class="hl-punct">=</span><span class="hl-str">42</span>',
    );
    expect(form).toContain('<span class="hl-str">true%20value</span>');
    expect(form).toContain('<span class="hl-key">empty</span><span class="hl-punct">=</span>');
    expect(form).not.toContain('hl-num');
    expect(form).not.toContain('hl-bool');
  });
});

describe('HTTP message highlighting', () => {
  it('highlights request start lines, headers and a JSON body selected by Content-Type', () => {
    const request =
      'POST /api/items?q=1 HTTP/1.1\r\nHost: example.com\r\nContent-Type: application/json; charset=utf-8\r\n\r\n{"count": 12, "label": "42"}';
    const html = highlightHttpMessage(request);
    expect(html).toContain(
      '<span class="hl-method">POST</span> <span class="hl-url">/api/items?q=1</span> <span class="hl-proto">HTTP/1.1</span>',
    );
    expect(html).toContain(
      '<span class="hl-name">Host</span><span class="hl-punct">:</span><span class="hl-value"> example.com</span>',
    );
    expect(html).toContain(
      '<span class="hl-name">Content-Type</span><span class="hl-punct">:</span><span class="hl-value"> application/json; charset=utf-8</span>',
    );
    expect(html).toContain('<span class="hl-key">&quot;count&quot;</span>');
    expect(html).toContain('<span class="hl-num">12</span>');
    expect(html).toContain('<span class="hl-str">&quot;42&quot;</span>');
    expect(html).toContain('\r\n\r\n');
    expectSafeTokenMarkup(html);
  });

  it('highlights response status lines and bodies using an uppercase header name', () => {
    const html = highlightHttpMessage(
      'HTTP/1.1 200 OK\nCONTENT-TYPE: text/css\n\n.a { color: red; }',
    );
    expect(html).toContain(
      '<span class="hl-proto">HTTP/1.1</span> <span class="hl-status">200</span> <span class="hl-status-text">OK</span>',
    );
    expect(html).toContain('<span class="hl-property">color</span>');
    expect(html).toContain('<span class="hl-value">red</span>');
  });

  it('highlights an HTML response body', () => {
    const html = highlightHttpMessage(
      'HTTP/1.1 200 OK\nContent-Type: text/html\n\n<!doctype html><div title="42">ok</div>',
    );
    expect(html).toContain('<span class="hl-meta">&lt;!doctype html&gt;</span>');
    expect(html).toContain('<span class="hl-tag">div</span>');
    expect(html).toContain('<span class="hl-attr">title</span>');
  });

  it('lets an explicit contentType prop override the message header', () => {
    const html = highlightHttpMessage(
      'HTTP/1.1 200 OK\nContent-Type: text/plain\n\n{"a":1}',
      'application/json',
    );
    expect(html).toContain('<span class="hl-key">&quot;a&quot;</span>');
  });

  it('highlights header-only editors and preserves start lines', () => {
    const headers = highlightHeaders('GET /x HTTP/1.1\nAccept: application/json');
    expect(headers).toContain(
      '<span class="hl-method">GET</span> <span class="hl-url">/x</span> <span class="hl-proto">HTTP/1.1</span>',
    );
    expect(headers).toContain(
      '<span class="hl-name">Accept</span><span class="hl-punct">:</span><span class="hl-value"> application/json</span>',
    );

    const responseHeaders = highlightHeaders('HTTP/1.1 204 No Content\nX-Id: 7');
    expect(responseHeaders).toContain(
      '<span class="hl-proto">HTTP/1.1</span> <span class="hl-status">204</span> <span class="hl-status-text">No Content</span>',
    );
    expect(responseHeaders).toContain(
      '<span class="hl-name">X-Id</span><span class="hl-punct">:</span><span class="hl-value"> 7</span>',
    );
    expect(responseHeaders).not.toContain('hl-num');
  });

  it('dispatches body, header and HTTP modes through highlightMessage', () => {
    expect(highlightMessage('{"a":1}', 'body', 'application/json')).toContain('hl-key');
    expect(highlightMessage('Accept: */*', 'headers')).toContain('hl-name');
    expect(highlightMessage('GET / HTTP/1.1', 'http')).toContain('hl-method');
  });
});

describe('safe escaping', () => {
  const payload = '<script>alert("x&y")</script><img src=x onerror="alert(1)">\'';

  it('escapes plain text completely', () => {
    const html = highlightBody(payload, 'text/plain');
    expect(html).toBe(escapeHtml(payload));
    expect(html).toContain('&lt;script&gt;alert(&quot;x&amp;y&quot;)&lt;/script&gt;');
    expectSafeTokenMarkup(html);
  });

  it('escapes markup and JSON strings without emitting attacker-controlled tags', () => {
    const json = highlightBody(JSON.stringify({ value: payload }), 'application/json');
    expect(json).not.toContain('<script');
    expect(json).not.toContain('<img');
    expectSafeTokenMarkup(json);

    const html = highlightBody(`<div title="${payload}">${payload}</div>`, 'text/html');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expectSafeTokenMarkup(html);
  });

  it('escapes HTTP headers and bodies selected as HTML', () => {
    const html = highlightHttpMessage(
      `HTTP/1.1 200 OK\nX-Test: ${payload}\nContent-Type: text/html\n\n${payload}`,
    );
    expect(html).not.toMatch(/<script|<img/i);
    expectSafeTokenMarkup(html);
  });

  it('does not throw on malformed or unterminated input', () => {
    expect(() => highlightBody('{"unterminated": "abc', 'application/json')).not.toThrow();
    expect(() => highlightBody('<!-- open', 'text/html')).not.toThrow();
    expect(() => highlightBody('/* open', 'text/css')).not.toThrow();
    expect(() => highlightBody('const s = "open', 'text/javascript')).not.toThrow();
    expect(() => highlightBody('a=1&b', 'application/x-www-form-urlencoded')).not.toThrow();
  });
});

describe('editor overlay alignment', () => {
  it('preserves every source character for body and HTTP messages', () => {
    const samples: Array<[string, string]> = [
      ['{"a": 1,\n "b": "x 42"}', 'application/json'],
      ['<div class = "card" data-n = 42> text &amp; more </div>', 'text/html'],
      ['<?xml version = "1.0"?><root />', 'application/xml'],
      ['.a { width: calc( 100% - 2px ); background: url( "a.png" ); }', 'text/css'],
      ['const x = 1 +  2; // note\nlet s = `a ${x}`;', 'text/javascript'],
      ['a=1 & b = 2', 'application/x-www-form-urlencoded'],
      ['plain <text> & "quotes"', 'text/plain'],
    ];
    for (const [text, type] of samples) {
      const html = highlightBody(text, type);
      expectSafeTokenMarkup(html);
      expect(decodeHighlightedText(html)).toBe(text);
    }

    const http =
      'POST /x?q=1 HTTP/1.1\r\nHost: example.com\r\nContent-Type: text/html\r\n\r\n<div a = "1">x</div>';
    const httpHtml = highlightHttpMessage(http);
    expectSafeTokenMarkup(httpHtml);
    expect(decodeHighlightedText(httpHtml)).toBe(http);
  });
});

describe('large input fallback', () => {
  it('skips token coloring above MAX_HIGHLIGHT_LENGTH and escapes the payload', () => {
    const payload = '{"a":1,"x":"<script>"}';
    const huge = payload + 'x'.repeat(MAX_HIGHLIGHT_LENGTH + 1 - payload.length);

    const body = highlightBody(huge, 'application/json');
    expect(body).toBe(escapeHtml(huge));
    expect(body).not.toContain('<span');
    expect(body).toContain('&lt;script&gt;');

    const hugeHttp = `HTTP/1.1 200 OK\n\n${huge}`;
    expect(highlightHttpMessage(hugeHttp)).toBe(escapeHtml(hugeHttp));
    expect(highlightMessage(hugeHttp, 'http')).toBe(escapeHtml(hugeHttp));
    expect(highlightHeaders(`X-A: ${huge}`)).toBe(escapeHtml(`X-A: ${huge}`));
  });

  it('still highlights text at exactly MAX_HIGHLIGHT_LENGTH', () => {
    const exact = '{"a":1,"x":"<script>"}'.padEnd(MAX_HIGHLIGHT_LENGTH, ' ');
    const html = highlightBody(exact, 'application/json');
    expect(html).toContain('<span class="hl-key">&quot;a&quot;</span>');
    expect(html).toContain('&lt;script&gt;');
  });
});
