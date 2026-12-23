/**
 * Lightweight JavaScript beautifier for saved scripts.
 *
 * This is intentionally a small, dependency-free formatter (no 1 MB+ prettier
 * bundle). It tokenizes strings/templates/comments/regex literals so whitespace
 * is only changed between tokens, preserves existing line terminators (ASI
 * safety), and adds indentation/newlines at braces and statement ends.
 * It is a convenience for readability, not a full AST pretty-printer.
 */

type TokenType =
  'word' | 'number' | 'string' | 'template' | 'regex' | 'lineComment' | 'comment' | 'punct';

interface Token {
  type: TokenType;
  value: string;
  newlineBefore: boolean;
  /** True for `)` closing a control-statement condition, e.g. `if (x)`. */
  controlParenClose?: boolean;
}

const PUNCTUATORS = [
  '>>>=',
  '===',
  '!==',
  '>>>',
  '**=',
  '<<=',
  '>>=',
  '&&=',
  '||=',
  '??=',
  '...',
  '=>',
  '==',
  '!=',
  '<=',
  '>=',
  '&&',
  '||',
  '??',
  '?.',
  '++',
  '--',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '&=',
  '|=',
  '^=',
  '<<',
  '>>',
  '**',
  '{',
  '}',
  '(',
  ')',
  '[',
  ']',
  ';',
  ',',
  '.',
  ':',
  '?',
  '=',
  '+',
  '-',
  '*',
  '/',
  '%',
  '&',
  '|',
  '^',
  '!',
  '~',
  '<',
  '>',
  '@',
  '#',
];

const KEYWORDS_BEFORE_REGEX = new Set([
  'return',
  'typeof',
  'instanceof',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'throw',
  'case',
  'do',
  'else',
  'yield',
  'await',
]);

const CONTROL_SPACE_BEFORE_PAREN = new Set(['if', 'for', 'while', 'switch', 'catch', 'with']);
const STATEMENT_STARTERS = new Set([
  'const',
  'let',
  'var',
  'function',
  'class',
  'if',
  'for',
  'while',
  'do',
  'switch',
  'try',
  'return',
  'throw',
  'break',
  'continue',
  'import',
  'export',
  'async',
  'debugger',
  'with',
]);
const CONTINUE_AFTER_BRACE = new Set(['else', 'catch', 'finally', 'while']);
const BINARY_OPERATORS = new Set([
  '=',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '**=',
  '&=',
  '|=',
  '^=',
  '<<=',
  '>>=',
  '>>>=',
  '&&=',
  '||=',
  '??=',
  '==',
  '===',
  '!=',
  '!==',
  '<',
  '>',
  '<=',
  '>=',
  '&&',
  '||',
  '??',
  '+',
  '-',
  '*',
  '/',
  '%',
  '**',
  '&',
  '|',
  '^',
  '<<',
  '>>',
  '>>>',
  '=>',
  '?',
]);
const NO_SPACE_AFTER = new Set(['(', '[', '.', '?.', '!', '~', '++', '--', '...', '@', '#']);
const NO_SPACE_BEFORE = new Set([')', ']', '.', '?.', ',', ';', '++', '--']);

function isIdentStart(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 36 ||
    code >= 128
  );
}

function isIdentPart(code: number): boolean {
  return isIdentStart(code) || (code >= 48 && code <= 57);
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function lastSignificant(tokens: Token[]): Token | undefined {
  for (let i = tokens.length - 1; i >= 0; i -= 1) {
    const t = tokens[i];
    if (t.type !== 'comment' && t.type !== 'lineComment') return t;
  }
  return undefined;
}

function canStartRegex(prev: Token | undefined): boolean {
  if (!prev) return true;
  if (prev.type === 'word') return KEYWORDS_BEFORE_REGEX.has(prev.value);
  if (prev.type === 'punct') {
    // A regex literal can follow the condition of if/for/while/with/catch
    // (`if (x) /re/.test(y)`), but not an arbitrary call's closing paren
    // (`foo() / 2`).
    if (prev.value === ')') return prev.controlParenClose === true;
    return ![']', '}', '++', '--'].includes(prev.value);
  }
  if (prev.type === 'number' || prev.type === 'string' || prev.type === 'template') return false;
  if (prev.type === 'regex') return false;
  return true;
}

function scanString(source: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    if (ch === '\n' && quote !== '`') return i; // unterminated; bail out safely
    i += 1;
  }
  return i;
}

function skipQuotedOrComment(source: string, i: number): number {
  const ch = source[i];
  if (ch === '"' || ch === "'") return scanString(source, i, ch);
  if (ch === '`') return scanTemplate(source, i);
  if (ch === '/' && source[i + 1] === '/') {
    let j = i + 2;
    while (j < source.length && source[j] !== '\n' && source[j] !== '\r') j += 1;
    return j;
  }
  if (ch === '/' && source[i + 1] === '*') {
    const end = source.indexOf('*/', i + 2);
    return end === -1 ? source.length : end + 2;
  }
  return i + 1;
}

function scanTemplateExpression(source: string, start: number): number {
  let i = start;
  let depth = 1;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipQuotedOrComment(source, i);
      continue;
    }
    if (ch === '/' && (source[i + 1] === '/' || source[i + 1] === '*')) {
      i = skipQuotedOrComment(source, i);
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
    i += 1;
  }
  return i;
}

function scanTemplate(source: string, start: number): number {
  let i = start + 1;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '`') return i + 1;
    if (ch === '$' && source[i + 1] === '{') {
      i = scanTemplateExpression(source, i + 2);
      continue;
    }
    i += 1;
  }
  return i;
}

function tryScanRegex(source: string, start: number): number | null {
  let i = start + 1;
  let inClass = false;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '\n' || ch === '\r') return null;
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '[') inClass = true;
    else if (ch === ']') inClass = false;
    else if (ch === '/' && !inClass) {
      i += 1;
      while (i < source.length && /[a-z]/i.test(source[i])) i += 1;
      return i;
    }
    i += 1;
  }
  return null;
}

export function tokenizeJavaScript(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let newlineBefore = false;
  const parenStack: boolean[] = [];
  // Preserve a leading hashbang line verbatim (Node/CLI scripts).
  if (source.startsWith('#!')) {
    let end = i + 2;
    while (end < source.length && source[end] !== '\n' && source[end] !== '\r') end += 1;
    tokens.push({ type: 'lineComment', value: source.slice(0, end), newlineBefore: false });
    i = end;
  }
  while (i < source.length) {
    const code = source.charCodeAt(i);
    const ch = source[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f' || ch === '\v') {
      if (ch === '\n' || ch === '\r') newlineBefore = true;
      i += 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      let j = i + 2;
      while (j < source.length && source[j] !== '\n' && source[j] !== '\r') j += 1;
      tokens.push({ type: 'lineComment', value: source.slice(i, j), newlineBefore });
      i = j;
      newlineBefore = false;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      const j = end === -1 ? source.length : end + 2;
      tokens.push({ type: 'comment', value: source.slice(i, j), newlineBefore });
      i = j;
      newlineBefore = false;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const end = scanString(source, i, ch);
      tokens.push({ type: 'string', value: source.slice(i, end), newlineBefore });
      i = end;
      newlineBefore = false;
      continue;
    }
    if (ch === '`') {
      const end = scanTemplate(source, i);
      tokens.push({ type: 'template', value: source.slice(i, end), newlineBefore });
      i = end;
      newlineBefore = false;
      continue;
    }
    if (ch === '/' && canStartRegex(lastSignificant(tokens))) {
      const end = tryScanRegex(source, i);
      if (end !== null) {
        tokens.push({ type: 'regex', value: source.slice(i, end), newlineBefore });
        i = end;
        newlineBefore = false;
        continue;
      }
    }
    if (isIdentStart(code)) {
      let j = i + 1;
      while (j < source.length && isIdentPart(source.charCodeAt(j))) j += 1;
      tokens.push({ type: 'word', value: source.slice(i, j), newlineBefore });
      i = j;
      newlineBefore = false;
      continue;
    }
    if (
      isDigit(code) ||
      (ch === '.' && i + 1 < source.length && isDigit(source.charCodeAt(i + 1)))
    ) {
      let j = i + 1;
      while (j < source.length) {
        const c = source[j];
        const prev = source[j - 1];
        if (isIdentPart(source.charCodeAt(j)) || c === '.') {
          j += 1;
          continue;
        }
        if ((c === '+' || c === '-') && (prev === 'e' || prev === 'E')) {
          j += 1;
          continue;
        }
        break;
      }
      tokens.push({ type: 'number', value: source.slice(i, j), newlineBefore });
      i = j;
      newlineBefore = false;
      continue;
    }
    let matched = '';
    for (const punct of PUNCTUATORS) {
      if (source.startsWith(punct, i)) {
        matched = punct;
        break;
      }
    }
    if (!matched) matched = ch;
    if (matched === '(') {
      const prev = lastSignificant(tokens);
      parenStack.push(prev?.type === 'word' && CONTROL_SPACE_BEFORE_PAREN.has(prev.value) === true);
      tokens.push({ type: 'punct', value: matched, newlineBefore });
    } else if (matched === ')') {
      const controlParenClose = parenStack.pop() === true;
      tokens.push({
        type: 'punct',
        value: matched,
        newlineBefore,
        ...(controlParenClose ? { controlParenClose: true } : {}),
      });
    } else {
      tokens.push({ type: 'punct', value: matched, newlineBefore });
    }
    i += matched.length;
    newlineBefore = false;
  }
  return tokens;
}

function isWordLike(token: Token | undefined): boolean {
  return (
    !!token &&
    (token.type === 'word' ||
      token.type === 'number' ||
      token.type === 'string' ||
      token.type === 'template' ||
      token.type === 'regex')
  );
}

export function formatJavaScript(source: string, indentSize: number = 2): string {
  if (!source) return source;
  const tokens = tokenizeJavaScript(source);
  if (tokens.length === 0) return source;

  const indentUnit = ' '.repeat(Math.max(1, Math.min(8, Math.floor(indentSize || 2))));
  let out = '';
  let indent = 0;
  let lineStart = true;
  let parenDepth = 0;
  let prev: Token | undefined;

  const trimTrailingSpaces = () => {
    out = out.replace(/[ \t]+$/, '');
  };
  const newline = () => {
    trimTrailingSpaces();
    if (!out.endsWith('\n')) out += '\n';
    lineStart = true;
  };
  const space = () => {
    if (!lineStart && out.length > 0 && !out.endsWith(' ') && !out.endsWith('\n')) out += ' ';
  };
  const write = (text: string) => {
    if (lineStart) {
      out += indentUnit.repeat(indent);
      lineStart = false;
    }
    out += text;
  };

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    const next = tokens[index + 1];

    if (token.newlineBefore && !lineStart) newline();

    if (token.type === 'lineComment') {
      if (!lineStart && prev) space();
      write(token.value);
      newline();
      prev = token;
      continue;
    }
    if (token.type === 'comment') {
      if (!lineStart && prev) space();
      write(token.value);
      if (token.value.includes('\n')) {
        lineStart = false;
      }
      prev = token;
      continue;
    }

    if (token.type === 'punct' && token.value === '}') {
      indent = Math.max(0, indent - 1);
      const isEmpty = prev?.type === 'punct' && prev.value === '{';
      if (!isEmpty && !lineStart) newline();
      if (lineStart) {
        lineStart = false;
        out += indentUnit.repeat(indent);
      }
      out += '}';
      prev = token;
      const nextWord = next && next.type === 'word' ? next.value : undefined;
      if (nextWord && CONTINUE_AFTER_BRACE.has(nextWord)) {
        space();
      } else if (
        parenDepth === 0 &&
        nextWord &&
        STATEMENT_STARTERS.has(nextWord) &&
        !next.newlineBefore
      ) {
        newline();
      }
      continue;
    }

    // Figure out whether a separating space is needed before this token.
    if (!lineStart && prev) {
      const prefersSpace = (() => {
        if (prev.type === 'comment' || prev.type === 'lineComment') return true;
        if (token.type === 'punct' && NO_SPACE_BEFORE.has(token.value)) return false;
        if (prev.type === 'punct' && NO_SPACE_AFTER.has(prev.value)) return false;
        if (token.type === 'punct' && token.value === '(') {
          return prev.type === 'word' && CONTROL_SPACE_BEFORE_PAREN.has(prev.value);
        }
        if (
          token.type === 'punct' &&
          (token.value === '[' || token.value === '.' || token.value === '?.')
        ) {
          return false;
        }
        if (prev.type === 'punct' && (prev.value === '(' || prev.value === '[')) return false;
        if (token.type === 'punct' && token.value === '{') {
          return !['(', '[', '{', '.', '?.', ':', ',', '!', '~'].includes(prev.value);
        }
        if (token.type === 'word' && prev.type === 'punct' && prev.value === '}') {
          return CONTINUE_AFTER_BRACE.has(token.value) || STATEMENT_STARTERS.has(token.value);
        }
        if (token.type === 'word' && token.value === 'instanceof') return true;
        if (prev.type === 'word' && prev.value === 'instanceof') return true;
        if (token.type === 'punct' && BINARY_OPERATORS.has(token.value)) {
          return !(prev.type === 'punct' && ['!', '~', '++', '--', '...'].includes(prev.value));
        }
        if (prev.type === 'punct' && BINARY_OPERATORS.has(prev.value)) {
          return !(token.type === 'punct' && NO_SPACE_BEFORE.has(token.value));
        }
        if (prev.type === 'punct' && (prev.value === ',' || prev.value === ':')) return true;
        if (prev.type === 'punct' && prev.value === ';') return parenDepth > 0;
        if (isWordLike(prev) && isWordLike(token)) return true;
        if (
          prev.type === 'punct' &&
          prev.value === ')' &&
          token.type === 'punct' &&
          token.value === '{'
        ) {
          return true;
        }
        if (
          prev.type === 'punct' &&
          prev.value === ')' &&
          prev.controlParenClose === true &&
          isWordLike(token)
        ) {
          return true;
        }
        return false;
      })();
      if (prefersSpace) space();
    }

    if (token.type === 'punct' && token.value === '{') {
      write('{');
      indent += 1;
      const nextIsClose = next && next.type === 'punct' && next.value === '}';
      if (!nextIsClose) newline();
      prev = token;
      continue;
    }

    if (token.type === 'punct' && (token.value === '(' || token.value === '[')) {
      write(token.value);
      parenDepth += 1;
      prev = token;
      continue;
    }
    if (token.type === 'punct' && (token.value === ')' || token.value === ']')) {
      write(token.value);
      parenDepth = Math.max(0, parenDepth - 1);
      prev = token;
      continue;
    }
    if (token.type === 'punct' && token.value === ';') {
      write(';');
      if (parenDepth === 0) newline();
      else space();
      prev = token;
      continue;
    }
    if (token.type === 'punct' && token.value === ',') {
      write(',');
      space();
      prev = token;
      continue;
    }
    if (token.type === 'punct' && token.value === ':') {
      write(':');
      space();
      prev = token;
      continue;
    }

    write(token.value);
    prev = token;
  }

  return `${out.replace(/[ \t]+$/gm, '').trimEnd()}\n`;
}
