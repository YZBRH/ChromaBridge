import { describe, expect, it } from 'vitest';
import {
  MAX_PAUSE_SNAPSHOT_FRAMES,
  buildPauseSnapshot,
  formatCallFrameDetail,
  summarizeRemoteObject,
} from '../../entrypoints/background/tools/browser/debugger/format';
import {
  buildBreakpointAddRequest,
  buildScriptBreakpointParams,
} from '../../entrypoints/background/tools/browser/debugger/breakpoint-mapping';
import {
  ScriptRegistry,
  ScriptSourceCache,
  checkSearchRegexSafety,
  compileScriptSearchRegex,
  searchScripts,
  searchSource,
  utf8Bytes,
} from '../../entrypoints/background/tools/browser/debugger/script-registry';
import { formatJavaScript } from '../../entrypoints/background/tools/browser/debugger/js-format';
import { compactInitiator } from '../../entrypoints/background/tools/browser/network-initiator';
import {
  analyzeWebSocketFrames,
  describeJsonShape,
  normalizeTextPayload,
} from '../../entrypoints/background/tools/browser/network-ws-analysis';

describe('pause snapshot formatting', () => {
  it('summarizes reason, top frame, call frames and hit breakpoints compactly', () => {
    const snapshot = buildPauseSnapshot(
      7,
      {
        reason: 'breakpoint',
        hitBreakpoints: ['1:2:0:https://a.test/app.js', 42],
        data: { huge: 'x'.repeat(2000) },
        callFrames: [
          {
            callFrameId: 'frame-1',
            functionName: 'handleSubmit',
            url: 'https://a.test/app.js',
            location: { scriptId: 's1', lineNumber: 41, columnNumber: 2 },
            scopeChain: [{ type: 'local' }, { type: 'closure' }],
          },
          {
            callFrameId: 'frame-2',
            functionName: '',
            url: 'https://a.test/app.js',
            location: { scriptId: 's1', lineNumber: 10, columnNumber: 0 },
            scopeChain: [],
          },
        ],
      },
      1234,
    );

    expect(snapshot.tabId).toBe(7);
    expect(snapshot.pausedAt).toBe(1234);
    expect(snapshot.reason).toBe('breakpoint');
    expect(snapshot.hitBreakpoints).toEqual(['1:2:0:https://a.test/app.js']);
    expect(snapshot.topFrame).toMatchObject({
      index: 0,
      callFrameId: 'frame-1',
      functionName: 'handleSubmit',
      url: 'https://a.test/app.js',
      location: { scriptId: 's1', lineNumber: 41, columnNumber: 2, line: 42, column: 3 },
      scopeCount: 2,
    });
    expect(snapshot.callFrames).toHaveLength(2);
    expect(snapshot.callFrames[1].functionName).toBe('(anonymous)');
    expect(snapshot.data?.length).toBeLessThan(600);
  });

  it('formats frame details with this and bounded remote objects', () => {
    const detail = formatCallFrameDetail(
      {
        callFrameId: 'f1',
        functionName: 'fn',
        url: 'https://x/y.js',
        location: { scriptId: 's', lineNumber: 0, columnNumber: 0 },
        scopeChain: [
          { type: 'local', object: { type: 'object', className: 'Object', objectId: 'obj-1' } },
        ],
        this: { type: 'undefined' },
      },
      0,
    );
    expect(detail).toMatchObject({
      index: 0,
      functionName: 'fn',
      location: { line: 1, column: 1 },
      this: { type: 'undefined' },
    });
    expect((detail.scopeChain as any[])[0]).toMatchObject({
      scopeIndex: 0,
      type: 'local',
      object: { objectId: 'obj-1' },
    });
  });

  it('bounds snapshot callFrames for deep stacks and reports truncation', () => {
    const frames = Array.from({ length: 120 }, (_, i) => ({
      callFrameId: `f${i}`,
      functionName: `fn${i}`,
      url: 'https://a.test/app.js',
      location: { scriptId: 's', lineNumber: i, columnNumber: 0 },
      scopeChain: [],
    }));
    const snapshot = buildPauseSnapshot(1, { reason: 'other', callFrames: frames }, 100);
    expect(snapshot.callFrames).toHaveLength(MAX_PAUSE_SNAPSHOT_FRAMES);
    expect(snapshot.truncated).toBe(true);
    expect(snapshot.totalCallFrames).toBe(120);
    expect(snapshot.topFrame?.callFrameId).toBe('f0');
    expect(snapshot.callFrames.at(-1)?.callFrameId).toBe(`f${MAX_PAUSE_SNAPSHOT_FRAMES - 1}`);
  });

  it('keeps primitive values and truncates long descriptions', () => {
    const summary = summarizeRemoteObject({
      type: 'string',
      value: 'ok',
      description: 'x'.repeat(5000),
      objectId: 'id',
    });
    expect(summary?.value).toBe('ok');
    expect(summary?.description?.length).toBeLessThan(1100);
    expect(summary?.objectId).toBe('id');
  });
});

describe('breakpoint argument mapping', () => {
  it('maps url, urlRegex and script breakpoints to CDP params', () => {
    const byUrl = buildBreakpointAddRequest({
      type: 'url',
      url: 'https://a.test/app.js',
      lineNumber: 12,
      columnNumber: 4,
      condition: 'x > 1',
    });
    expect(byUrl.cdpMethod).toBe('Debugger.setBreakpointByUrl');
    expect(byUrl.cdpParams).toEqual({
      url: 'https://a.test/app.js',
      lineNumber: 12,
      columnNumber: 4,
      condition: 'x > 1',
    });

    const byRegex = buildBreakpointAddRequest({
      type: 'url',
      urlRegex: 'app\\.js$',
      lineNumber: 0,
    });
    expect(byRegex.cdpParams).toEqual({ urlRegex: 'app\\.js$', lineNumber: 0 });

    const byScript = buildBreakpointAddRequest({
      type: 'script',
      text: 'app.js',
      lineNumber: 3,
    });
    expect(byScript.kind).toBe('script');
    expect(byScript.scriptId).toBeUndefined();
    expect(byScript.text).toBe('app.js');
    expect(buildScriptBreakpointParams('s1', 3, 0, 'cond')).toEqual({
      location: { scriptId: 's1', lineNumber: 3, columnNumber: 0 },
      condition: 'cond',
    });
  });

  it('maps xhr, dom, event, exception and function breakpoints', () => {
    expect(buildBreakpointAddRequest({ type: 'xhr', url: '/api' })).toMatchObject({
      cdpMethod: 'DOMDebugger.setXHRBreakpoint',
      cdpParams: { url: '/api' },
    });
    expect(buildBreakpointAddRequest({ type: 'xhr', url: '' }).xhrUrl).toBe('');
    expect(
      buildBreakpointAddRequest({ type: 'dom', nodeId: 5, mutationType: 'attribute-modified' }),
    ).toMatchObject({
      cdpMethod: 'DOMDebugger.setDOMBreakpoint',
      cdpParams: { nodeId: 5, type: 'attribute-modified' },
    });
    expect(buildBreakpointAddRequest({ type: 'dom', selector: '#app' })).toMatchObject({
      selector: '#app',
      mutationType: 'subtree-modified',
    });
    expect(buildBreakpointAddRequest({ type: 'event', eventName: 'click' })).toMatchObject({
      cdpMethod: 'DOMDebugger.setEventListenerBreakpoint',
      cdpParams: { eventName: 'click' },
    });
    expect(buildBreakpointAddRequest({ type: 'exception' })).toMatchObject({
      exceptionState: 'uncaught',
      cdpParams: { state: 'uncaught' },
    });
    expect(buildBreakpointAddRequest({ type: 'exception', state: 'caught' })).toMatchObject({
      exceptionState: 'all',
      cdpParams: { state: 'all' },
    });
    expect(buildBreakpointAddRequest({ type: 'function', expression: 'window.fn' })).toMatchObject({
      cdpMethod: 'Debugger.setBreakpointOnFunctionCall',
      expression: 'window.fn',
    });
  });

  it('rejects invalid breakpoint arguments', () => {
    expect(() => buildBreakpointAddRequest({ type: 'bogus' })).toThrow(/type must be one of/);
    expect(() => buildBreakpointAddRequest({ type: 'url', lineNumber: 1 })).toThrow(
      /url or urlRegex is required/,
    );
    expect(() =>
      buildBreakpointAddRequest({ type: 'url', url: 'a', urlRegex: 'b', lineNumber: 1 }),
    ).toThrow(/not both/);
    expect(() => buildBreakpointAddRequest({ type: 'url', url: 'a', lineNumber: -1 })).toThrow(
      /lineNumber/,
    );
    expect(() => buildBreakpointAddRequest({ type: 'url', url: 'a', lineNumber: 1 })).not.toThrow();
    expect(() => buildBreakpointAddRequest({ type: 'script', lineNumber: 1 })).toThrow(
      /scriptId or text/,
    );
    expect(() => buildBreakpointAddRequest({ type: 'xhr' })).toThrow(/url is required/);
    expect(() => buildBreakpointAddRequest({ type: 'dom' })).toThrow(/nodeId or selector/);
    expect(() => buildBreakpointAddRequest({ type: 'dom', nodeId: 1, mutationType: 'x' })).toThrow(
      /mutationType/,
    );
    expect(() => buildBreakpointAddRequest({ type: 'event' })).toThrow(/eventName/);
    expect(() => buildBreakpointAddRequest({ type: 'exception', state: 'boom' })).toThrow(/state/);
    expect(() => buildBreakpointAddRequest({ type: 'function' })).toThrow(/expression/);
  });
});

describe('script registry, LRU cache and search', () => {
  it('evicts least-recently-used sources by byte cap and skips oversized entries', () => {
    const cache = new ScriptSourceCache(10, 10);
    expect(cache.set('a', '12345')).toBe(true);
    expect(cache.set('b', '67890')).toBe(true);
    expect(cache.bytes).toBe(10);
    // Touch "a" so "b" becomes the oldest entry.
    expect(cache.get('a')).toBe('12345');
    expect(cache.set('c', 'abcd')).toBe(true);
    expect(cache.has('b')).toBe(false);
    expect(cache.has('a')).toBe(true);
    expect(cache.has('c')).toBe(true);
    expect(cache.bytes).toBe(9);
    // Single oversized source is not cached.
    expect(cache.set('big', 'x'.repeat(11))).toBe(false);
    expect(cache.has('big')).toBe(false);
    cache.clear();
    expect(cache.size).toBe(0);
    expect(utf8Bytes('é')).toBe(2);
  });

  it('tracks script metadata with URL filters and pagination', () => {
    const registry = new ScriptRegistry(3);
    registry.record({ scriptId: '1', url: 'https://a.test/app.js', length: 100 });
    registry.record({ scriptId: '2', url: 'https://b.test/vendor.js', sourceMapURL: 'x.map' });
    registry.record({ scriptId: '3', url: 'https://a.test/other.js' });
    registry.record({ scriptId: '4', url: 'https://c.test/app2.js' });
    // maxTracked=3 evicts script 1.
    expect(registry.get('1')).toBeUndefined();
    expect(registry.size).toBe(3);
    const info = registry.list({ urlContains: 'a\\.test', regex: true, limit: 1 });
    expect(info.total).toBe(1);
    expect(info.scripts.map((s) => s.scriptId)).toEqual(['3']);
    expect(info.hasMore).toBe(false);
    expect(registry.findByUrl('nomatch')).toBeUndefined();
    expect(registry.findByUrl('vendor.js')?.scriptId).toBe('2');
  });

  it('computes 0-based and 1-based match coordinates', () => {
    const source = 'const a = 1;\nfoo(bar(1));\nconst foo = 2;\n';
    const regex = compileScriptSearchRegex('foo', {});
    const result = searchSource(source, regex, { scriptId: 's1', url: 'u' });
    expect(result.matches).toHaveLength(2);
    expect(result.matches[0]).toMatchObject({
      scriptId: 's1',
      lineNumber: 1,
      columnNumber: 0,
      line: 2,
      column: 1,
    });
    expect(result.matches[1]).toMatchObject({
      lineNumber: 2,
      columnNumber: 6,
      line: 3,
      column: 7,
      preview: 'const foo = 2;',
    });
  });

  it('handles CRLF, literal queries, ignoreCase and zero-length regexes', () => {
    const crlf = 'a\r\nmatch here\r\n';
    const literal = compileScriptSearchRegex('match here', { literal: true });
    const res = searchSource(crlf, literal, { scriptId: 's', url: '' });
    expect(res.matches[0]).toMatchObject({ lineNumber: 1, columnNumber: 0, line: 2, column: 1 });

    const caseInsensitive = searchSource(
      'Foo foo',
      compileScriptSearchRegex('foo', { ignoreCase: true }),
      { scriptId: 's', url: '' },
    );
    expect(caseInsensitive.matches).toHaveLength(2);

    const zero = searchSource(
      'ab',
      compileScriptSearchRegex('', {}),
      { scriptId: 's', url: '' },
      {
        maxMatches: 2,
      },
    );
    expect(zero.matches.length).toBeGreaterThan(0);
    expect(zero.matches.length).toBeLessThanOrEqual(2);
    expect(zero.truncated).toBe(true);
  });

  it('searches across scripts with pagination and skip accounting', async () => {
    const registry = new ScriptRegistry();
    registry.record({ scriptId: 'a', url: 'https://a.test/app.js', length: 10 });
    registry.record({ scriptId: 'b', url: 'https://b.test/big.js', length: 20 * 1024 * 1024 });
    registry.record({ scriptId: 'c', url: 'https://c.test/broken.js', length: 10 });
    registry.record({ scriptId: 'd', url: 'https://d.test/util.js', length: 20 });
    const sources: Record<string, string> = {
      a: 'let token = 1;\nlet token2 = 2;',
      d: 'const token = 3;',
    };
    const outcome = await searchScripts(
      registry,
      async (id) => {
        if (id === 'c') throw new Error('gone');
        return sources[id] ?? '';
      },
      { query: 'token', offset: 1, limit: 1 },
    );
    expect(outcome.totalMatches).toBe(3);
    expect(outcome.matches).toHaveLength(1);
    expect(outcome.matches[0].scriptId).toBe('a');
    expect(outcome.hasMore).toBe(true);
    expect(outcome.scannedScripts).toBe(2);
    expect(outcome.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ scriptId: 'b', reason: 'too_large' }),
        expect.objectContaining({ scriptId: 'c', reason: 'fetch_failed' }),
      ]),
    );
  });
});

describe('script search regex safety and budgets', () => {
  it('rejects nested quantifiers and oversized patterns while allowing normal regexes', () => {
    expect(checkSearchRegexSafety('(a+)+')).toMatch(/nested quantifiers/);
    expect(checkSearchRegexSafety('(.*)*')).toMatch(/nested quantifiers/);
    expect(checkSearchRegexSafety('(a|aa)+')).toMatch(/overlapping quantified alternation/);
    expect(checkSearchRegexSafety('a'.repeat(600))).toMatch(/exceeds/);
    expect(checkSearchRegexSafety('foo.*bar')).toBeNull();
    expect(checkSearchRegexSafety('(foo|bar)+')).toBeNull();

    expect(() => compileScriptSearchRegex('(a+)+')).toThrow(/unsafe|nested quantifiers/i);
    expect(() => compileScriptSearchRegex('(.*)*')).toThrow(/unsafe|nested quantifiers/i);
    expect(() => compileScriptSearchRegex('(a|aa)+')).toThrow(/unsafe|overlapping/i);
    expect(() => compileScriptSearchRegex('a'.repeat(600))).toThrow(/pattern length/);
    expect(() => compileScriptSearchRegex('(')).toThrow(/Invalid search regex/);
    expect(compileScriptSearchRegex('foo.*bar').source).toBe('foo.*bar');
    expect(compileScriptSearchRegex('(foo|bar)+').source).toBe('(foo|bar)+');
    expect(() => searchSource('abc', /(a+)+/, { scriptId: 's', url: '' })).toThrow(
      /unsafe|nested quantifiers/i,
    );
  });

  it('truncates searches on total byte, script-count and time budgets', async () => {
    const registry = new ScriptRegistry();
    registry.record({ scriptId: 'a', url: 'https://a.test/a.js', length: 100 });
    registry.record({ scriptId: 'b', url: 'https://b.test/b.js', length: 100 });
    const sources: Record<string, string> = { a: 'x'.repeat(100), b: 'x'.repeat(100) };
    const fetch = async (id: string) => sources[id];

    const byBytes = await searchScripts(registry, fetch, { query: 'x', maxTotalBytes: 150 });
    expect(byBytes.budgetExceeded).toBe('total_bytes');
    expect(byBytes.truncated).toBe(true);
    expect(byBytes.scannedScripts).toBe(1);

    const byScripts = await searchScripts(registry, fetch, { query: 'x', maxScripts: 1 });
    expect(byScripts.budgetExceeded).toBe('script_count');
    expect(byScripts.truncated).toBe(true);
    expect(byScripts.scannedScripts).toBe(1);

    const byTime = await searchScripts(
      registry,
      async (id) => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return sources[id];
      },
      { query: 'x', maxTimeMs: 1 },
    );
    expect(byTime.budgetExceeded).toBe('time');
    expect(byTime.truncated).toBe(true);
  });

  it('rejects unsafe urlContains regexes in list and search filters', () => {
    const registry = new ScriptRegistry();
    registry.record({ scriptId: 'a', url: 'https://a.test/app.js' });
    expect(() => registry.list({ urlContains: '(a+)+', regex: true })).toThrow(/unsafe URL regex/i);
    expect(registry.list({ urlContains: 'a\\.test', regex: true }).total).toBe(1);
    // Normal invalid regex still degrades to substring matching (existing behavior).
    expect(registry.list({ urlContains: '(', regex: true }).total).toBe(0);
  });
});

describe('lightweight JS formatter', () => {
  it('indents blocks and keeps code syntactically valid', () => {
    const minified =
      'function f(a,b){if(a){return{b:b,arr:[1,2,3]};}else{return null;}}const g=(x)=>{for(let i=0;i<3;i++){console.log(`v${i}`,/a\\/b/.test(x));}};';
    const formatted = formatJavaScript(minified);
    expect(formatted).toContain('function f(a, b) {');
    expect(formatted).toContain('  if (a) {');
    expect(formatted).toContain('return {');
    expect(formatted).toContain('  } else {');
    expect(formatted.split('\n').length).toBeGreaterThan(10);
    expect(() => new Function(formatted)).not.toThrow();
    expect(formatted).toContain('`v${i}`');
    expect(formatted).toContain('/a\\/b/');
  });

  it('preserves strings, comments and template literals with nested braces', () => {
    const source =
      'const s="a;b//c";/* block ; */function f(){return `x${ {a:1}.a + `n${2}` }y`;}// tail\nconst z=1;';
    const formatted = formatJavaScript(source);
    expect(formatted).toContain('"a;b//c"');
    expect(formatted).toContain('/* block ; */');
    expect(formatted).toContain('// tail');
    expect(() => new Function(formatted)).not.toThrow();
  });

  it('preserves regex literals after control parens and shebang lines', () => {
    const source = '#!/usr/bin/env node\nif (x) /a b/.test(y);\nfoo()/2;';
    const formatted = formatJavaScript(source);
    expect(formatted.startsWith('#!/usr/bin/env node\n')).toBe(true);
    expect(formatted).toContain('/a b/.test(y)');
    expect(formatted).toContain('foo() / 2');
    // Strip the hashbang (not valid in new Function) and verify the rest parses.
    const body = formatted.replace(/^#!.*\n/, '');
    expect(() => new Function(body)).not.toThrow();
    // A call's closing paren is still division, not a regex start.
    expect(formatJavaScript('const r=foo()/2;')).toContain('foo() / 2');
  });
});

describe('network initiator compaction', () => {
  it('keeps stack frames, urls and lines while truncating parent depth', () => {
    const initiator = compactInitiator(
      {
        type: 'script',
        url: 'https://a.test/app.js',
        lineNumber: 10,
        columnNumber: 2,
        stack: {
          description: 'at x',
          callFrames: Array.from({ length: 20 }, (_, i) => ({
            functionName: `fn${i}`,
            url: `https://a.test/${i}.js`,
            lineNumber: i,
            columnNumber: 1,
          })),
          parent: {
            callFrames: [{ functionName: 'parentFn', url: 'https://p.test/p.js', lineNumber: 5 }],
            parent: {
              callFrames: [{ functionName: 'grand', url: 'https://g.test/g.js', lineNumber: 1 }],
              parent: { callFrames: [{ functionName: 'deep', url: 'https://d.test/d.js' }] },
            },
          },
        },
      },
      { maxFrames: 3, maxParentFrames: 1, maxParentDepth: 2 },
    );
    expect(initiator).toMatchObject({
      type: 'script',
      url: 'https://a.test/app.js',
      lineNumber: 10,
      columnNumber: 2,
    });
    expect(initiator?.stack?.callFrames).toHaveLength(3);
    expect(initiator?.stack?.callFrames[0]).toEqual({
      functionName: 'fn0',
      url: 'https://a.test/0.js',
      lineNumber: 0,
      columnNumber: 1,
    });
    expect(initiator?.stack?.parent?.callFrames).toHaveLength(1);
    expect(initiator?.stack?.parent?.parent?.callFrames[0]).toMatchObject({
      functionName: 'grand',
    });
    // Depth cap stops at 2 parent hops.
    expect(initiator?.stack?.parent?.parent?.parent).toBeUndefined();
  });

  it('returns undefined for empty/non-object initiators', () => {
    expect(compactInitiator(undefined)).toBeUndefined();
    expect(compactInitiator(null)).toBeUndefined();
    expect(compactInitiator({})).toBeUndefined();
  });
});

describe('WebSocket payload analysis', () => {
  const frame = (overrides: Record<string, any> = {}): any => ({
    requestId: 'ws1',
    url: 'wss://a.test/socket',
    direction: 'received',
    opcode: 1,
    payload: 'hello',
    timestamp: 1,
    length: 5,
    frameTruncated: false,
    ...overrides,
  });

  it('groups JSON payloads by shape and aggregates field paths', () => {
    const frames = [
      frame({ payload: JSON.stringify({ type: 'tick', data: { id: 1, name: 'a' }, seq: 10 }) }),
      frame({
        direction: 'sent',
        payload: JSON.stringify({ type: 'tick', data: { id: 2, name: 'b' }, seq: 11 }),
      }),
      frame({ payload: JSON.stringify({ type: 'pong', ok: true }) }),
      frame({ payload: '{"broken":' }),
    ];
    const result = analyzeWebSocketFrames(frames, { limit: 10 });
    expect(result.totalFrames).toBe(4);
    expect(result.analyzedFrames).toBe(4);
    expect(result.parseableJsonFrames).toBe(3);
    expect(result.patternCount).toBe(3);
    const tick = result.groups.find((g) => g.pattern.startsWith('json:'));
    expect(tick).toMatchObject({ kind: 'json', count: 2, received: 1, sent: 1 });
    expect(tick?.sample).toContain('"type":"tick"');
    const fields = Object.fromEntries(result.jsonFields.map((f) => [f.path, f]));
    expect(fields['type']).toMatchObject({ count: 3, types: { string: 3 } });
    expect(fields['data.id']).toMatchObject({ count: 2, types: { number: 2 } });
    expect(fields['ok']).toMatchObject({ count: 1, types: { boolean: 1 } });
    expect(describeJsonShape([{ a: 1 }, { a: 2 }])).toBe('[{a:number}]');
  });

  it('normalizes variable text tokens and respects filters/direction/limits', () => {
    expect(normalizeTextPayload('sub:price:12345')).toBe('text:sub:price:<num>');
    expect(normalizeTextPayload('ping')).toBe('text:ping');
    expect(normalizeTextPayload('550e8400-e29b-41d4-a716-446655440000:123')).toBe(
      'text:<uuid>:<num>',
    );

    const frames = [
      frame({ payload: 'ping' }),
      frame({ payload: 'ping' }),
      frame({ direction: 'sent', payload: 'sub:price:101' }),
      frame({ payload: 'sub:price:202' }),
      frame({ payload: 'ignore-me' }),
      frame({ payload: { binary: true, byteLength: 4 }, length: 4 }),
    ];
    const filtered = analyzeWebSocketFrames(frames, { direction: 'received', limit: 1 });
    expect(filtered.filteredOut).toBe(1); // sent frame
    expect(filtered.groups).toHaveLength(1);
    expect(filtered.groupsTruncated).toBe(true);
    expect(filtered.groups[0]).toMatchObject({ pattern: 'text:ping', count: 2 });
    expect(filtered.binaryFrames).toBe(1);

    const byPayload = analyzeWebSocketFrames(frames, { filter: 'price' });
    expect(byPayload.analyzedFrames).toBe(2);
    expect(byPayload.groups[0]).toMatchObject({ pattern: 'text:sub:price:<num>', count: 2 });

    const byRegex = analyzeWebSocketFrames(frames, { filter: '/^sub:/' });
    expect(byRegex.analyzedFrames).toBe(2);
  });

  it('classifies opcode-2 base64 frames as binary when fullFrames keeps strings', () => {
    const frames = [
      frame({ opcode: 2, payload: 'AAECAw==', length: 4 }),
      frame({ opcode: 1, payload: 'AAECAw==', length: 8 }),
      frame({ opcode: 2, payload: { binary: true, byteLength: 4 }, length: 4 }),
    ];
    const result = analyzeWebSocketFrames(frames, {});
    expect(result.binaryFrames).toBe(2);
    expect(result.textFrames).toBe(1);
    expect(result.parseableJsonFrames).toBe(0);
    expect(result.groups.find((g) => g.kind === 'binary')?.count).toBe(2);
    expect(result.groups.find((g) => g.kind === 'text')?.count).toBe(1);
  });

  it('bounds JSON shape depth, node budget and cyclic arrays', () => {
    expect(describeJsonShape([[[[[1]]]]])).toContain('array');
    const cyclic: any[] = [];
    cyclic.push(cyclic);
    expect(() => describeJsonShape(cyclic)).not.toThrow();
    const big = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`k${i}`, i]));
    const bigShape = describeJsonShape(big);
    expect(bigShape).toContain('…');
    expect(bigShape.length).toBeLessThan(2000);
    const deepObject: any = {};
    let cursor = deepObject;
    for (let i = 0; i < 20; i += 1) {
      cursor.next = {};
      cursor = cursor.next;
    }
    expect(describeJsonShape(deepObject)).toContain('object');
  });
});
