/**
 * Pure, dependency-free syntax highlighting for the toolkit editors.
 *
 * Every input slice is HTML-escaped before being emitted; the only markup this
 * module produces is a fixed set of `<span class="hl-*">` tokens. Tokenizers
 * are single-pass scanners (no nested-quantifier regular expressions) and large
 * payloads fall back to plain escaped text to keep typing responsive.
 */

export const MAX_HIGHLIGHT_LENGTH = 200_000;

export type HighlightMode = 'http' | 'headers' | 'body';
export type HighlightLanguage = 'json' | 'html' | 'xml' | 'css' | 'javascript' | 'form' | 'plain';

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch] ?? ch);
}

function span(className: string, raw: string): string {
  return `<span class="${className}">${escapeHtml(raw)}</span>`;
}

function isWhitespace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v';
}

function isDigit(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return code >= 48 && code <= 57;
}

function isLetter(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isHexDigit(ch: string | undefined): boolean {
  if (!ch) return false;
  return isDigit(ch) || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F');
}

function isIdentStart(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return isLetter(ch) || ch === '_' || ch === '$' || code >= 0x80;
}

function isIdentPart(ch: string | undefined): boolean {
  if (!ch) return false;
  return isIdentStart(ch) || isDigit(ch);
}

function nextNonWhitespace(text: string, from: number): number {
  let i = from;
  while (i < text.length && isWhitespace(text[i])) i += 1;
  return i;
}

function stripLeadingWhitespace(text: string): string {
  return text.slice(nextNonWhitespace(text, 0));
}

// --- Content-Type detection -------------------------------------------------

function mimeEssence(contentType: string): string {
  return contentType.split(';', 1)[0].trim().toLowerCase();
}

function languageFromMime(mime: string): HighlightLanguage | null {
  if (!mime) return null;
  if (mime === 'application/x-www-form-urlencoded') return 'form';
  if (mime === 'text/css') return 'css';
  if (
    mime === 'text/javascript' ||
    mime === 'application/javascript' ||
    mime === 'application/x-javascript' ||
    mime === 'text/x-javascript' ||
    mime === 'application/ecmascript' ||
    mime === 'text/ecmascript' ||
    mime === 'application/x-ecmascript'
  ) {
    return 'javascript';
  }
  if (mime === 'text/html' || mime === 'application/xhtml+xml') return 'html';
  if (mime.endsWith('+json') || mime === 'application/json' || mime === 'text/json') return 'json';
  if (mime.endsWith('+xml') || mime === 'application/xml' || mime === 'text/xml') return 'xml';
  return null;
}

const HTML_SNIFF_TAGS = new Set([
  'a',
  'article',
  'aside',
  'body',
  'br',
  'button',
  'div',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'head',
  'header',
  'hr',
  'html',
  'img',
  'input',
  'label',
  'li',
  'link',
  'main',
  'meta',
  'nav',
  'ol',
  'p',
  'script',
  'section',
  'select',
  'span',
  'style',
  'table',
  'tbody',
  'td',
  'template',
  'textarea',
  'th',
  'thead',
  'title',
  'tr',
  'ul',
]);

function looksLikeHtml(probe: string): boolean {
  const lower = probe.slice(0, 256).toLowerCase();
  if (lower.startsWith('<!doctype html') || lower.startsWith('<html') || lower.startsWith('<!--')) {
    return true;
  }
  const match = /^<([a-z][a-z0-9:-]*)/i.exec(probe.slice(0, 64));
  return !!match && HTML_SNIFF_TAGS.has(match[1].toLowerCase());
}

function looksLikeXml(probe: string): boolean {
  if (probe.slice(0, 64).toLowerCase().startsWith('<?xml')) return true;
  return /^<[A-Za-z_][\w:.-]*(?:\s|\/?>)/.test(probe.slice(0, 256));
}

function looksLikeCss(probe: string): boolean {
  const text = probe.slice(0, 4096);
  if (!text || text[0] === '<' || text[0] === '{' || text[0] === '[') return false;
  const brace = text.indexOf('{');
  if (brace <= 0) return false;
  const prelude = text.slice(0, brace);
  if (prelude.includes('=') || prelude.includes('<') || prelude.includes('>')) return false;
  const close = text.indexOf('}', brace + 1);
  if (close < 0) return false;
  const block = text.slice(brace + 1, close);
  const colon = block.indexOf(':');
  if (colon <= 0) return false;
  const property = block.slice(0, colon).trim();
  if (!/^-{0,2}[A-Za-z_][A-Za-z0-9_-]*$/.test(property)) return false;
  return block.slice(colon + 1).trim().length > 0;
}

function looksLikeForm(text: string): boolean {
  if (!text.includes('=')) return false;
  for (let i = 0; i < text.length; i += 1) {
    if (isWhitespace(text[i])) return false;
  }
  const parts = text.split('&');
  for (const part of parts) {
    if (!part) return false;
    const eq = part.indexOf('=');
    if (eq <= 0) return false;
  }
  return true;
}

/**
 * Resolve a MIME type (and, when it is missing/generic, the body shape) to the
 * tokenizer that should render it. An explicit `text/plain` is always honored.
 */
export function detectHighlightLanguage(contentType = '', body = ''): HighlightLanguage {
  const mime = mimeEssence(contentType || '');
  const fromMime = languageFromMime(mime);
  if (fromMime) return fromMime;
  if (mime === 'text/plain') return 'plain';

  const trimmed = stripLeadingWhitespace(body);
  if (!trimmed) return 'plain';
  if (trimmed[0] === '{' || trimmed[0] === '[') return 'json';
  const probe = trimmed.slice(0, 4096);
  if (looksLikeHtml(probe)) return 'html';
  if (looksLikeXml(probe)) return 'xml';
  if (looksLikeCss(probe)) return 'css';
  if (looksLikeForm(trimmed)) return 'form';
  return 'plain';
}

// --- JSON -------------------------------------------------------------------

function scanJsonNumber(text: string, start: number): number {
  const len = text.length;
  let i = start;
  if (text[i] === '-') i += 1;
  while (i < len && isDigit(text[i])) i += 1;
  if (text[i] === '.') {
    i += 1;
    while (i < len && isDigit(text[i])) i += 1;
  }
  if (text[i] === 'e' || text[i] === 'E') {
    const exponentStart = i;
    i += 1;
    if (text[i] === '+' || text[i] === '-') i += 1;
    const digitsStart = i;
    while (i < len && isDigit(text[i])) i += 1;
    if (i === digitsStart) i = exponentStart;
  }
  return i;
}

function matchKeyword(text: string, start: number, words: string[]): string | null {
  for (const word of words) {
    if (!text.startsWith(word, start)) continue;
    const after = text[start + word.length];
    if (after !== undefined && isIdentPart(after)) continue;
    return word;
  }
  return null;
}

function scanQuoted(text: string, start: number, quote: string, allowNewline: boolean): number {
  const len = text.length;
  let i = start + 1;
  while (i < len) {
    const ch = text[i];
    if (ch === '\\') {
      i = Math.min(i + 2, len);
      continue;
    }
    if (ch === quote) return i + 1;
    if (!allowNewline && (ch === '\n' || ch === '\r')) return i;
    i += 1;
  }
  return len;
}

function highlightJson(text: string): string {
  const len = text.length;
  const out: string[] = [];
  let i = 0;
  while (i < len) {
    const ch = text[i];
    if (ch === '"') {
      const start = i;
      i = scanQuoted(text, i, '"', false);
      const next = nextNonWhitespace(text, i);
      out.push(span(text[next] === ':' ? 'hl-key' : 'hl-str', text.slice(start, i)));
      continue;
    }
    if (isDigit(ch) || (ch === '-' && isDigit(text[i + 1]))) {
      const start = i;
      i = scanJsonNumber(text, i);
      out.push(span('hl-num', text.slice(start, i)));
      continue;
    }
    if (ch === '{' || ch === '}' || ch === '[' || ch === ']' || ch === ':' || ch === ',') {
      out.push(span('hl-punct', ch));
      i += 1;
      continue;
    }
    if (ch === 't' || ch === 'f' || ch === 'n') {
      const literal = matchKeyword(text, i, ['true', 'false', 'null']);
      if (literal) {
        out.push(span('hl-bool', literal));
        i += literal.length;
        continue;
      }
    }
    out.push(escapeHtml(ch));
    i += 1;
  }
  return out.join('');
}

// --- HTML / XML -------------------------------------------------------------

function isMarkupNameStart(ch: string | undefined): boolean {
  if (!ch) return false;
  return isLetter(ch) || ch === '_' || ch === ':' || ch.charCodeAt(0) >= 0x80;
}

function isMarkupNamePart(ch: string | undefined): boolean {
  if (!ch) return false;
  return isMarkupNameStart(ch) || isDigit(ch) || ch === '-' || ch === '.';
}

interface MarkupTagScan {
  html: string;
  name: string;
  closing: boolean;
  selfClosing: boolean;
  end: number;
  typeValue?: string;
}

function scanMarkupTag(text: string, start: number): MarkupTagScan | null {
  const len = text.length;
  let i = start + 1;
  let closing = false;
  if (text[i] === '/') {
    closing = true;
    i += 1;
  }
  if (!isMarkupNameStart(text[i])) return null;
  const nameStart = i;
  i += 1;
  while (i < len && isMarkupNamePart(text[i])) i += 1;
  const rawName = text.slice(nameStart, i);
  const lowerName = rawName.toLowerCase();
  const out: string[] = [span('hl-punct', closing ? '</' : '<'), span('hl-tag', rawName)];
  let selfClosing = false;
  let typeValue: string | undefined;

  while (i < len) {
    const ch = text[i];
    if (ch === '>') {
      out.push(span('hl-punct', '>'));
      i += 1;
      break;
    }
    if (ch === '/' && text[i + 1] === '>') {
      selfClosing = true;
      out.push(span('hl-punct', '/>'));
      i += 2;
      break;
    }
    if (isWhitespace(ch)) {
      const startWs = i;
      while (i < len && isWhitespace(text[i])) i += 1;
      out.push(escapeHtml(text.slice(startWs, i)));
      continue;
    }
    const attrStart = i;
    while (
      i < len &&
      !isWhitespace(text[i]) &&
      text[i] !== '=' &&
      text[i] !== '>' &&
      !(text[i] === '/' && text[i + 1] === '>')
    ) {
      i += 1;
    }
    if (i === attrStart) {
      out.push(span('hl-punct', ch));
      i += 1;
      continue;
    }
    const rawAttr = text.slice(attrStart, i);
    const afterAttr = nextNonWhitespace(text, i);
    if (text[afterAttr] !== '=') {
      out.push(span('hl-attr', rawAttr));
      continue;
    }
    out.push(span('hl-attr', rawAttr));
    if (afterAttr > i) out.push(escapeHtml(text.slice(i, afterAttr)));
    out.push(span('hl-punct', '='));
    i = afterAttr + 1;
    const valueSpaceStart = i;
    while (i < len && isWhitespace(text[i])) i += 1;
    if (i > valueSpaceStart) out.push(escapeHtml(text.slice(valueSpaceStart, i)));
    if (i < len && (text[i] === '"' || text[i] === "'")) {
      const quote = text[i];
      const valueStart = i + 1;
      const quoteEnd = text.indexOf(quote, valueStart);
      const end = quoteEnd < 0 ? len : quoteEnd + 1;
      const value = text.slice(valueStart, quoteEnd < 0 ? len : quoteEnd);
      out.push(span('hl-str', text.slice(i, end)));
      if (lowerName === 'script' && rawAttr.toLowerCase() === 'type') typeValue = value;
      i = end;
      continue;
    }
    const valueStart = i;
    while (
      i < len &&
      !isWhitespace(text[i]) &&
      text[i] !== '>' &&
      !(text[i] === '/' && text[i + 1] === '>')
    ) {
      i += 1;
    }
    if (i > valueStart) {
      const value = text.slice(valueStart, i);
      out.push(span('hl-str', value));
      if (lowerName === 'script' && rawAttr.toLowerCase() === 'type') typeValue = value;
    }
  }

  return { html: out.join(''), name: lowerName, closing, selfClosing, end: i, typeValue };
}

function scanDeclarationEnd(text: string, start: number): number {
  const len = text.length;
  let i = start + 2;
  let quote = '';
  let brackets = 0;
  while (i < len) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '[') {
      brackets += 1;
    } else if (ch === ']' && brackets > 0) {
      brackets -= 1;
    } else if (ch === '>' && brackets === 0) {
      return i + 1;
    }
    i += 1;
  }
  return len;
}

function findClosingTag(lower: string, from: number, name: string): number {
  const needle = `</${name}`;
  let index = lower.indexOf(needle, from);
  while (index !== -1) {
    const after = lower[index + needle.length];
    if (after === undefined || after === '>' || after === '/' || isWhitespace(after)) {
      return index;
    }
    index = lower.indexOf(needle, index + 2);
  }
  return -1;
}

function scriptLanguage(type: string | undefined): 'javascript' | 'json' | 'plain' {
  if (type === undefined) return 'javascript';
  const mime = mimeEssence(type);
  if (!mime) return 'javascript';
  if (mime === 'module' || mime === 'importmap' || mime === 'speculationrules') {
    return mime === 'module' ? 'javascript' : 'json';
  }
  const language = languageFromMime(mime);
  if (language === 'javascript') return 'javascript';
  if (language === 'json' || mime.includes('json')) return 'json';
  return 'plain';
}

function highlightMarkup(text: string, xml: boolean): string {
  const len = text.length;
  const lower = xml ? '' : text.toLowerCase();
  const out: string[] = [];
  let i = 0;
  while (i < len) {
    const lt = text.indexOf('<', i);
    if (lt < 0) {
      out.push(escapeHtml(text.slice(i)));
      break;
    }
    if (lt > i) out.push(escapeHtml(text.slice(i, lt)));

    if (text.startsWith('<!--', lt)) {
      const close = text.indexOf('-->', lt + 4);
      const end = close < 0 ? len : close + 3;
      out.push(span('hl-comment', text.slice(lt, end)));
      i = end;
      continue;
    }
    if (text.startsWith('<![CDATA[', lt)) {
      const close = text.indexOf(']]>', lt + 9);
      const end = close < 0 ? len : close + 3;
      out.push(span('hl-value', text.slice(lt, end)));
      i = end;
      continue;
    }
    if (text.startsWith('<!', lt)) {
      const end = scanDeclarationEnd(text, lt);
      out.push(span('hl-meta', text.slice(lt, end)));
      i = end;
      continue;
    }
    if (text.startsWith('<?', lt)) {
      const close = text.indexOf('?>', lt + 2);
      let end: number;
      if (close >= 0) {
        end = close + 2;
      } else {
        const gt = text.indexOf('>', lt + 2);
        end = gt < 0 ? len : gt + 1;
      }
      out.push(span('hl-meta', text.slice(lt, end)));
      i = end;
      continue;
    }

    const tag = scanMarkupTag(text, lt);
    if (!tag) {
      out.push(escapeHtml('<'));
      i = lt + 1;
      continue;
    }
    out.push(tag.html);
    i = tag.end;

    if (
      !xml &&
      !tag.closing &&
      !tag.selfClosing &&
      (tag.name === 'script' || tag.name === 'style')
    ) {
      const closeIndex = findClosingTag(lower, i, tag.name);
      const innerEnd = closeIndex < 0 ? len : closeIndex;
      const inner = text.slice(i, innerEnd);
      if (inner) {
        if (tag.name === 'style') {
          out.push(highlightCss(inner));
        } else {
          const language = scriptLanguage(tag.typeValue);
          out.push(
            language === 'json'
              ? highlightJson(inner)
              : language === 'javascript'
                ? highlightJavaScript(inner)
                : escapeHtml(inner),
          );
        }
      }
      i = innerEnd;
    }
  }
  return out.join('');
}

// --- CSS --------------------------------------------------------------------

const CSS_GROUP_AT_RULES = new Set([
  'container',
  'document',
  'layer',
  'media',
  'scope',
  'starting-style',
  'supports',
]);

type CssContext =
  { kind: 'selector' } | { kind: 'keyframes' } | { kind: 'declarations'; expectProperty: boolean };

function isCssIdentStart(ch: string | undefined): boolean {
  if (!ch) return false;
  return isLetter(ch) || ch === '_' || ch === '-' || ch.charCodeAt(0) >= 0x80;
}

function isCssIdentPart(ch: string | undefined): boolean {
  if (!ch) return false;
  return isCssIdentStart(ch) || isDigit(ch);
}

function readCssIdent(text: string, start: number): number {
  const len = text.length;
  let i = start;
  while (i < len && isCssIdentPart(text[i])) i += 1;
  return i;
}

function scanCssNumber(text: string, start: number): number {
  const len = text.length;
  let i = start;
  if (text[i] === '-' || text[i] === '+') i += 1;
  while (i < len && isDigit(text[i])) i += 1;
  if (text[i] === '.') {
    i += 1;
    while (i < len && isDigit(text[i])) i += 1;
  }
  if (text[i] === 'e' || text[i] === 'E') {
    const exp = i;
    i += 1;
    if (text[i] === '+' || text[i] === '-') i += 1;
    const digits = i;
    while (i < len && isDigit(text[i])) i += 1;
    if (i === digits) i = exp;
  }
  if (text[i] === '%') {
    i += 1;
  } else {
    while (i < len && (isLetter(text[i]) || text[i] === '_')) i += 1;
  }
  return i;
}

function highlightCss(text: string): string {
  const len = text.length;
  const out: string[] = [];
  const stack: CssContext[] = [{ kind: 'selector' }];
  let pendingAtRule = '';
  let i = 0;

  while (i < len) {
    const ctx = stack[stack.length - 1];
    const ch = text[i];

    if (isWhitespace(ch)) {
      const start = i;
      while (i < len && isWhitespace(text[i])) i += 1;
      out.push(escapeHtml(text.slice(start, i)));
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      const end = close < 0 ? len : close + 2;
      out.push(span('hl-comment', text.slice(i, end)));
      i = end;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const end = scanQuoted(text, i, ch, false);
      out.push(span('hl-str', text.slice(i, end)));
      i = end;
      continue;
    }

    if (ctx.kind === 'declarations') {
      if (ctx.expectProperty) {
        if (ch === '}') {
          out.push(span('hl-punct', '}'));
          i += 1;
          if (stack.length > 1) stack.pop();
          pendingAtRule = '';
          continue;
        }
        if (ch === ';') {
          out.push(span('hl-punct', ';'));
          i += 1;
          continue;
        }
        if (ch === '@') {
          const start = i;
          i += 1;
          i = readCssIdent(text, i);
          pendingAtRule = text.slice(start + 1, i).toLowerCase();
          out.push(span('hl-keyword', text.slice(start, i)));
          continue;
        }
        if (isCssIdentStart(ch)) {
          const start = i;
          i = readCssIdent(text, i);
          out.push(span('hl-property', text.slice(start, i)));
          ctx.expectProperty = false;
          continue;
        }
        if (ch === '{') {
          out.push(span('hl-punct', '{'));
          i += 1;
          stack.push({ kind: 'selector' });
          pendingAtRule = '';
          continue;
        }
        out.push(isWhitespace(ch) ? escapeHtml(ch) : span('hl-punct', ch));
        i += 1;
        continue;
      }

      if (ch === ':') {
        out.push(span('hl-punct', ':'));
        i += 1;
        continue;
      }
      if (ch === ';') {
        out.push(span('hl-punct', ';'));
        i += 1;
        ctx.expectProperty = true;
        continue;
      }
      if (ch === '}') {
        out.push(span('hl-punct', '}'));
        i += 1;
        if (stack.length > 1) stack.pop();
        pendingAtRule = '';
        continue;
      }
      if (ch === '{') {
        out.push(span('hl-punct', '{'));
        i += 1;
        stack.push({ kind: 'selector' });
        continue;
      }
      if (ch === '!') {
        const start = i;
        let j = i + 1;
        while (j < len && isWhitespace(text[j])) j += 1;
        const wordStart = j;
        j = readCssIdent(text, j);
        if (text.slice(wordStart, j).toLowerCase() === 'important') {
          out.push(span('hl-keyword', text.slice(start, j)));
          i = j;
          continue;
        }
        out.push(span('hl-punct', '!'));
        i += 1;
        continue;
      }
      if (ch === '#') {
        const start = i;
        i += 1;
        while (
          i < len &&
          (isHexDigit(text[i]) || isLetter(text[i]) || text[i] === '_' || text[i] === '-')
        ) {
          i += 1;
        }
        out.push(span('hl-num', text.slice(start, i)));
        continue;
      }
      if (
        isDigit(ch) ||
        (ch === '.' && isDigit(text[i + 1])) ||
        ((ch === '-' || ch === '+') &&
          (isDigit(text[i + 1]) || (text[i + 1] === '.' && isDigit(text[i + 2]))))
      ) {
        const start = i;
        i = scanCssNumber(text, i);
        out.push(span('hl-num', text.slice(start, i)));
        continue;
      }
      if (isCssIdentStart(ch)) {
        const start = i;
        i = readCssIdent(text, i);
        const word = text.slice(start, i);
        const lower = word.toLowerCase();
        const after = nextNonWhitespace(text, i);
        if (text[after] === '(') {
          out.push(span('hl-function', word));
          if (after > i) out.push(escapeHtml(text.slice(i, after)));
          out.push(span('hl-punct', '('));
          let valueStart = nextNonWhitespace(text, after + 1);
          if (valueStart > after + 1) {
            out.push(escapeHtml(text.slice(after + 1, valueStart)));
          }
          if (
            lower === 'url' &&
            valueStart < len &&
            text[valueStart] !== '"' &&
            text[valueStart] !== "'" &&
            text[valueStart] !== ')'
          ) {
            let end = valueStart;
            while (end < len && text[end] !== ')') end += 1;
            out.push(span('hl-str', text.slice(valueStart, end)));
            valueStart = end;
          }
          i = valueStart;
          continue;
        }
        out.push(span('hl-value', word));
        continue;
      }
      if (ch === '(' || ch === ')' || ch === ',' || ch === '/' || ch === ':' || ch === '=') {
        out.push(span('hl-punct', ch));
        i += 1;
        continue;
      }
      out.push(isWhitespace(ch) ? escapeHtml(ch) : span('hl-punct', ch));
      i += 1;
      continue;
    }

    // Selector / keyframes context.
    if (ch === '}') {
      out.push(span('hl-punct', '}'));
      i += 1;
      if (stack.length > 1) stack.pop();
      pendingAtRule = '';
      continue;
    }
    if (ch === '{') {
      out.push(span('hl-punct', '{'));
      i += 1;
      if (pendingAtRule === 'keyframes' || pendingAtRule.endsWith('-keyframes')) {
        stack.push({ kind: 'keyframes' });
      } else if (CSS_GROUP_AT_RULES.has(pendingAtRule)) {
        stack.push({ kind: 'selector' });
      } else {
        stack.push({ kind: 'declarations', expectProperty: true });
      }
      pendingAtRule = '';
      continue;
    }
    if (ch === ';') {
      out.push(span('hl-punct', ';'));
      i += 1;
      pendingAtRule = '';
      continue;
    }
    if (ch === '@') {
      const start = i;
      i += 1;
      i = readCssIdent(text, i);
      pendingAtRule = text.slice(start + 1, i).toLowerCase();
      out.push(span('hl-keyword', text.slice(start, i)));
      continue;
    }
    if (
      isDigit(ch) ||
      (ch === '.' && isDigit(text[i + 1])) ||
      ((ch === '-' || ch === '+') &&
        (isDigit(text[i + 1]) || (text[i + 1] === '.' && isDigit(text[i + 2]))))
    ) {
      const start = i;
      i = scanCssNumber(text, i);
      out.push(span('hl-num', text.slice(start, i)));
      continue;
    }
    if (isCssIdentStart(ch)) {
      const start = i;
      i = readCssIdent(text, i);
      out.push(span('hl-selector', text.slice(start, i)));
      continue;
    }
    if (ch === '(' || ch === ')' || ch === ',' || ch === ':' || ch === '[' || ch === ']') {
      out.push(span('hl-punct', ch));
      i += 1;
      continue;
    }
    out.push(isCssIdentStart(ch) || isDigit(ch) ? span('hl-selector', ch) : span('hl-punct', ch));
    i += 1;
  }
  return out.join('');
}

// --- JavaScript -------------------------------------------------------------

const JS_LITERALS = new Set(['true', 'false', 'null', 'undefined', 'NaN', 'Infinity']);

const JS_KEYWORDS = new Set([
  'as',
  'async',
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'export',
  'extends',
  'finally',
  'for',
  'from',
  'function',
  'get',
  'if',
  'import',
  'in',
  'instanceof',
  'let',
  'new',
  'of',
  'return',
  'set',
  'static',
  'super',
  'switch',
  'this',
  'throw',
  'try',
  'typeof',
  'var',
  'void',
  'while',
  'with',
  'yield',
]);

const JS_PREFIX_KEYWORDS = new Set([
  'await',
  'case',
  'default',
  'delete',
  'do',
  'else',
  'in',
  'instanceof',
  'new',
  'of',
  'return',
  'throw',
  'typeof',
  'void',
  'yield',
]);

const JS_OPERATOR_CHARS = '+-*/%=&|^!~<>?:;,.()[]{}';

function scanJsNumber(text: string, start: number): number {
  const len = text.length;
  let i = start;
  if (text[i] === '0' && (text[i + 1] === 'x' || text[i + 1] === 'X')) {
    i += 2;
    while (i < len && (isHexDigit(text[i]) || text[i] === '_')) i += 1;
    return i;
  }
  if (text[i] === '0' && (text[i + 1] === 'b' || text[i + 1] === 'B')) {
    i += 2;
    while (i < len && (text[i] === '0' || text[i] === '1' || text[i] === '_')) i += 1;
    return i;
  }
  if (text[i] === '0' && (text[i + 1] === 'o' || text[i + 1] === 'O')) {
    i += 2;
    while (i < len && ((text[i] >= '0' && text[i] <= '7') || text[i] === '_')) i += 1;
    return i;
  }
  while (i < len && (isDigit(text[i]) || text[i] === '_')) i += 1;
  if (text[i] === '.') {
    i += 1;
    while (i < len && (isDigit(text[i]) || text[i] === '_')) i += 1;
  }
  if (text[i] === 'e' || text[i] === 'E') {
    const exp = i;
    i += 1;
    if (text[i] === '+' || text[i] === '-') i += 1;
    const digits = i;
    while (i < len && (isDigit(text[i]) || text[i] === '_')) i += 1;
    if (i === digits) i = exp;
  }
  if (text[i] === 'n') i += 1;
  return i;
}

function scanRegexLiteral(text: string, start: number): number {
  const len = text.length;
  let i = start + 1;
  let inClass = false;
  while (i < len) {
    const ch = text[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '\n' || ch === '\r') return -1;
    if (ch === '[') {
      inClass = true;
    } else if (ch === ']') {
      inClass = false;
    } else if (ch === '/' && !inClass) {
      i += 1;
      while (i < len && isIdentPart(text[i])) i += 1;
      return i;
    }
    i += 1;
  }
  return -1;
}

function highlightJavaScript(text: string): string {
  const len = text.length;
  const out: string[] = [];
  let i = 0;
  let regexAllowed = true;

  while (i < len) {
    const ch = text[i];

    if (isWhitespace(ch)) {
      const start = i;
      while (i < len && isWhitespace(text[i])) i += 1;
      out.push(escapeHtml(text.slice(start, i)));
      continue;
    }
    if (i === 0 && ch === '#' && text[i + 1] === '!') {
      const nl = text.indexOf('\n', i + 2);
      const end = nl < 0 ? len : nl;
      out.push(span('hl-comment', text.slice(i, end)));
      i = end;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      const nl = text.indexOf('\n', i + 2);
      const end = nl < 0 ? len : nl;
      out.push(span('hl-comment', text.slice(i, end)));
      i = end;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      const end = close < 0 ? len : close + 2;
      out.push(span('hl-comment', text.slice(i, end)));
      i = end;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const start = i;
      i = scanQuoted(text, i, ch, false);
      const next = nextNonWhitespace(text, i);
      const isKey = text[next] === ':';
      out.push(span(isKey ? 'hl-key' : 'hl-str', text.slice(start, i)));
      regexAllowed = false;
      continue;
    }
    if (ch === '`') {
      const start = i;
      i = scanQuoted(text, i, '`', true);
      out.push(span('hl-str', text.slice(start, i)));
      regexAllowed = false;
      continue;
    }
    if (ch === '/' && regexAllowed) {
      const end = scanRegexLiteral(text, i);
      if (end > 0) {
        out.push(span('hl-regex', text.slice(i, end)));
        i = end;
        regexAllowed = false;
        continue;
      }
    }
    if (isDigit(ch) || (ch === '.' && isDigit(text[i + 1]))) {
      const start = i;
      i = scanJsNumber(text, i);
      out.push(span('hl-num', text.slice(start, i)));
      regexAllowed = false;
      continue;
    }
    if (isIdentStart(ch)) {
      const start = i;
      i += 1;
      while (i < len && isIdentPart(text[i])) i += 1;
      const word = text.slice(start, i);
      if (JS_LITERALS.has(word)) {
        out.push(span('hl-bool', word));
        regexAllowed = false;
      } else if (JS_KEYWORDS.has(word)) {
        out.push(span('hl-keyword', word));
        regexAllowed = JS_PREFIX_KEYWORDS.has(word);
      } else {
        const next = nextNonWhitespace(text, i);
        if (text[next] === '(') {
          out.push(span('hl-function', word));
        } else {
          out.push(escapeHtml(word));
        }
        regexAllowed = false;
      }
      continue;
    }
    if (JS_OPERATOR_CHARS.includes(ch)) {
      out.push(span('hl-punct', ch));
      i += 1;
      regexAllowed = ch !== ')' && ch !== ']' && ch !== '}' && ch !== '.';
      continue;
    }
    out.push(escapeHtml(ch));
    i += 1;
    regexAllowed = true;
  }
  return out.join('');
}

// --- application/x-www-form-urlencoded --------------------------------------

function highlightForm(text: string): string {
  const len = text.length;
  const out: string[] = [];
  let i = 0;
  while (i < len) {
    const amp = text.indexOf('&', i);
    const end = amp < 0 ? len : amp;
    const segment = text.slice(i, end);
    const eq = segment.indexOf('=');
    if (eq > 0) {
      out.push(span('hl-key', segment.slice(0, eq)));
      out.push(span('hl-punct', '='));
      out.push(span('hl-str', segment.slice(eq + 1)));
    } else if (eq === 0) {
      out.push(span('hl-punct', '='));
      out.push(span('hl-str', segment.slice(1)));
    } else {
      out.push(escapeHtml(segment));
    }
    if (amp < 0) {
      i = len;
    } else {
      out.push(span('hl-punct', '&'));
      i = amp + 1;
    }
  }
  return out.join('');
}

// --- HTTP messages ----------------------------------------------------------

const BARE_REQUEST_METHODS = new Set([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
  'CONNECT',
  'TRACE',
  'PROPFIND',
]);

function isHttpMethod(token: string): boolean {
  if (token.length < 2 || token.length > 20) return false;
  if (!isLetter(token[0]) || token[0] !== token[0].toUpperCase()) return false;
  for (let i = 0; i < token.length; i += 1) {
    const ch = token[i];
    if (!(isLetter(ch) || isDigit(ch) || ch === '-') || ch !== ch.toUpperCase()) return false;
  }
  return true;
}

function isHttpProtocol(token: string): boolean {
  return /^HTTP\/\d+(?:\.\d+)?$/.test(token);
}

function highlightStartLine(line: string): string | null {
  const len = line.length;
  if (!line) return null;

  if (line.startsWith('HTTP/')) {
    let i = 0;
    while (i < len && !isWhitespace(line[i])) i += 1;
    const proto = line.slice(0, i);
    if (!isHttpProtocol(proto)) return null;
    const wsStart = i;
    while (i < len && isWhitespace(line[i])) i += 1;
    if (i === wsStart) return null;
    const statusStart = i;
    while (i < len && isDigit(line[i])) i += 1;
    const status = line.slice(statusStart, i);
    if (status.length !== 3) return null;
    const restStart = i;
    while (i < len && isWhitespace(line[i])) i += 1;
    let out =
      span('hl-proto', proto) +
      escapeHtml(line.slice(wsStart, statusStart)) +
      span('hl-status', status);
    if (i > restStart) out += escapeHtml(line.slice(restStart, i));
    out += span('hl-status-text', line.slice(i));
    return out;
  }

  let i = 0;
  while (i < len && !isWhitespace(line[i])) i += 1;
  const method = line.slice(0, i);
  if (!isHttpMethod(method)) return null;
  const wsStart = i;
  while (i < len && isWhitespace(line[i])) i += 1;
  if (i === wsStart || i >= len) return null;
  const targetStart = i;
  while (i < len && !isWhitespace(line[i])) i += 1;
  const targetEnd = i;
  const target = line.slice(targetStart, targetEnd);
  if (!target) return null;
  const wsAfterTarget = i;
  while (i < len && isWhitespace(line[i])) i += 1;
  if (i < len) {
    const proto = line.slice(i);
    if (!isHttpProtocol(proto)) return null;
    return (
      span('hl-method', method) +
      escapeHtml(line.slice(wsStart, targetStart)) +
      span('hl-url', target) +
      escapeHtml(line.slice(wsAfterTarget, i)) +
      span('hl-proto', proto)
    );
  }
  if (!BARE_REQUEST_METHODS.has(method)) return null;
  return (
    span('hl-method', method) +
    escapeHtml(line.slice(wsStart, targetStart)) +
    span('hl-url', target) +
    escapeHtml(line.slice(targetEnd))
  );
}

function highlightHeaderLine(line: string): string {
  if (!line) return '';
  if (isWhitespace(line[0])) return span('hl-value', line);
  const colon = line.indexOf(':');
  if (colon > 0) {
    const name = line.slice(0, colon);
    if (name.trim() === name) {
      return (
        span('hl-name', name) + span('hl-punct', ':') + span('hl-value', line.slice(colon + 1))
      );
    }
  }
  return escapeHtml(line);
}

interface LineSlice {
  content: string;
  ending: string;
}

function splitLines(text: string): LineSlice[] {
  const lines: LineSlice[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) !== 10) continue;
    let contentEnd = i;
    let ending = '\n';
    if (contentEnd > start && text.charCodeAt(contentEnd - 1) === 13) {
      contentEnd -= 1;
      ending = '\r\n';
    }
    lines.push({ content: text.slice(start, contentEnd), ending });
    start = i + 1;
  }
  lines.push({ content: text.slice(start), ending: '' });
  return lines;
}

function contentTypeFromHeaderLines(lines: string[]): string {
  let found = '';
  for (const line of lines) {
    if (!line || isWhitespace(line[0])) continue;
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    if (line.slice(0, colon).trim().toLowerCase() === 'content-type') {
      found = line.slice(colon + 1).trim();
    }
  }
  return found;
}

function highlightBodyUnchecked(text: string, contentType: string): string {
  if (!text) return '';
  switch (detectHighlightLanguage(contentType, text)) {
    case 'json':
      return highlightJson(text);
    case 'html':
      return highlightMarkup(text, false);
    case 'xml':
      return highlightMarkup(text, true);
    case 'css':
      return highlightCss(text);
    case 'javascript':
      return highlightJavaScript(text);
    case 'form':
      return highlightForm(text);
    default:
      return escapeHtml(text);
  }
}

export function highlightBody(text: string, contentType = ''): string {
  if (!text) return '';
  if (text.length > MAX_HIGHLIGHT_LENGTH) return escapeHtml(text);
  return highlightBodyUnchecked(text, contentType);
}

export function highlightHeaders(text: string, _contentType = ''): string {
  if (!text) return '';
  if (text.length > MAX_HIGHLIGHT_LENGTH) return escapeHtml(text);
  const lines = splitLines(text);
  const out: string[] = [];
  for (const line of lines) {
    out.push(highlightStartLine(line.content) ?? highlightHeaderLine(line.content));
    out.push(escapeHtml(line.ending));
  }
  return out.join('');
}

export function highlightHttpMessage(text: string, contentType = ''): string {
  if (!text) return '';
  if (text.length > MAX_HIGHLIGHT_LENGTH) return escapeHtml(text);
  const lines = splitLines(text);
  const out: string[] = [];
  out.push(highlightStartLine(lines[0].content) ?? highlightHeaderLine(lines[0].content));
  out.push(escapeHtml(lines[0].ending));

  let blankIndex = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (!lines[i].content.trim()) {
      blankIndex = i;
      break;
    }
  }
  const headerEnd = blankIndex < 0 ? lines.length : blankIndex;
  const headerLines: string[] = [];
  for (let i = 1; i < headerEnd; i += 1) {
    headerLines.push(lines[i].content);
    out.push(highlightHeaderLine(lines[i].content));
    out.push(escapeHtml(lines[i].ending));
  }
  if (blankIndex >= 0) {
    out.push(escapeHtml(lines[blankIndex].content));
    out.push(escapeHtml(lines[blankIndex].ending));
    const body = lines
      .slice(blankIndex + 1)
      .map((line) => line.content + line.ending)
      .join('');
    if (body) {
      const effectiveType = contentType || contentTypeFromHeaderLines(headerLines);
      out.push(highlightBodyUnchecked(body, effectiveType));
    }
  }
  return out.join('');
}

export function highlightMessage(
  text: string,
  mode: HighlightMode = 'http',
  contentType = '',
): string {
  if (!text) return '';
  if (text.length > MAX_HIGHLIGHT_LENGTH) return escapeHtml(text);
  if (mode === 'body') return highlightBody(text, contentType);
  if (mode === 'headers') return highlightHeaders(text, contentType);
  return highlightHttpMessage(text, contentType);
}
