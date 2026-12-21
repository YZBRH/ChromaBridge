/**
 * Static regression guard for functions serialized into a page.
 *
 * `chrome.scripting.executeScript({ func })` stringifies the function with
 * `Function.prototype.toString`; the serialized function runs in the page with
 * no access to the extension's module scope. Any free identifier that resolves
 * to a module-scope binding, an import, or an outer `this` therefore becomes an
 * undefined reference in the page after bundling/minification. Unit tests that
 * mock `executeScript` cannot catch this class of bug.
 *
 * This test parses the extension sources with the TypeScript compiler API,
 * finds every `func:` injection site (direct calls plus the project's
 * `runInTab`-style wrappers that pass a parameter into `func`), and checks
 * each function's free identifiers against an explicit allowlist of page/ES
 * globals. It never executes extension or page code.
 *
 * To add a newly used browser global, add it to ALLOWED_PAGE_GLOBALS with a
 * comment. Do not add project symbols/imports: those are exactly what this
 * guard exists to reject.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const EXTENSION_ROOT = path.resolve(TEST_DIR, '..');
const SCAN_ROOTS = ['entrypoints', 'common'];
const MIN_INJECTION_SITES = 25;

/**
 * Page/JavaScript globals that are expected to exist where injected functions
 * run. This is deliberately permissive: it only needs to cover what serialized
 * functions actually use. Member/property names (`arr.indexOf`) are not
 * identifiers and are never collected.
 */
const ALLOWED_PAGE_GLOBALS: ReadonlySet<string> = new Set([
  // Language / global values
  'undefined',
  'NaN',
  'Infinity',
  'globalThis',
  'eval',
  'isFinite',
  'isNaN',
  'parseFloat',
  'parseInt',
  'decodeURI',
  'decodeURIComponent',
  'encodeURI',
  'encodeURIComponent',
  'escape',
  'unescape',
  // Standard built-ins
  'Object',
  'Function',
  'Boolean',
  'Symbol',
  'Error',
  'AggregateError',
  'EvalError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'TypeError',
  'URIError',
  'Number',
  'BigInt',
  'Math',
  'Date',
  'String',
  'RegExp',
  'Array',
  'Int8Array',
  'Uint8Array',
  'Uint8ClampedArray',
  'Int16Array',
  'Uint16Array',
  'Int32Array',
  'Uint32Array',
  'Float32Array',
  'Float64Array',
  'BigInt64Array',
  'BigUint64Array',
  'ArrayBuffer',
  'SharedArrayBuffer',
  'DataView',
  'Atomics',
  'JSON',
  'Promise',
  'Reflect',
  'Proxy',
  'Map',
  'Set',
  'WeakMap',
  'WeakSet',
  'WeakRef',
  'FinalizationRegistry',
  'Intl',
  'WebAssembly',
  // Timers / scheduling / encoding / misc globals
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'requestIdleCallback',
  'cancelIdleCallback',
  'queueMicrotask',
  'structuredClone',
  'atob',
  'btoa',
  'fetch',
  'console',
  'chrome',
  'browser',
  'TextEncoder',
  'TextDecoder',
  'URL',
  'URLSearchParams',
  'URLPattern',
  'Blob',
  'File',
  'FileList',
  'FileReader',
  'FormData',
  'Headers',
  'Request',
  'Response',
  'AbortController',
  'AbortSignal',
  'crypto',
  'performance',
  'localStorage',
  'sessionStorage',
  'indexedDB',
  'caches',
  'IDBKeyRange',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'Worker',
  'SharedWorker',
  'ServiceWorker',
  'MessageChannel',
  'MessagePort',
  'BroadcastChannel',
  // Window / document / CSSOM
  'window',
  'self',
  'top',
  'parent',
  'frames',
  'opener',
  'document',
  'location',
  'history',
  'navigator',
  'screen',
  'customElements',
  'getComputedStyle',
  'matchMedia',
  'getSelection',
  'scroll',
  'scrollTo',
  'scrollBy',
  'alert',
  'confirm',
  'prompt',
  'open',
  'close',
  'focus',
  'blur',
  'print',
  'postMessage',
  'addEventListener',
  'removeEventListener',
  'dispatchEvent',
  'CSS',
  'CSSStyleDeclaration',
  'CSSRule',
  'CSSStyleSheet',
  'StyleSheet',
  'DOMParser',
  'XMLSerializer',
  'MutationObserver',
  'ResizeObserver',
  'IntersectionObserver',
  'PerformanceObserver',
  // DOM nodes / events / XPath
  'Node',
  'Element',
  'HTMLElement',
  'HTMLAnchorElement',
  'HTMLAudioElement',
  'HTMLButtonElement',
  'HTMLCanvasElement',
  'HTMLDialogElement',
  'HTMLDivElement',
  'HTMLFormElement',
  'HTMLIFrameElement',
  'HTMLImageElement',
  'HTMLInputElement',
  'HTMLLabelElement',
  'HTMLScriptElement',
  'HTMLSelectElement',
  'HTMLSpanElement',
  'HTMLStyleElement',
  'HTMLTableElement',
  'HTMLTemplateElement',
  'HTMLTextAreaElement',
  'HTMLVideoElement',
  'SVGElement',
  'SVGSVGElement',
  'Document',
  'DocumentFragment',
  'DocumentType',
  'XMLDocument',
  'ShadowRoot',
  'Text',
  'Comment',
  'CharacterData',
  'CDATASection',
  'ProcessingInstruction',
  'Attr',
  'NamedNodeMap',
  'NodeList',
  'HTMLCollection',
  'DOMTokenList',
  'DOMRect',
  'DOMRectReadOnly',
  'DOMPoint',
  'DOMMatrix',
  'DOMException',
  'Range',
  'Selection',
  'StaticRange',
  'NodeFilter',
  'NodeIterator',
  'TreeWalker',
  'XPathResult',
  'XPathEvaluator',
  'Event',
  'EventTarget',
  'CustomEvent',
  'DragEvent',
  'DataTransfer',
  'DataTransferItem',
  'DataTransferItemList',
  'KeyboardEvent',
  'MouseEvent',
  'PointerEvent',
  'TouchEvent',
  'WheelEvent',
  'FocusEvent',
  'InputEvent',
  'UIEvent',
  'CompositionEvent',
  'ClipboardEvent',
  'StorageEvent',
  'ErrorEvent',
  'PromiseRejectionEvent',
  'MessageEvent',
  'ProgressEvent',
]);

interface Scope {
  kind: 'function' | 'block';
  parent: Scope | null;
  names: Set<string>;
}

interface WrapperInfo {
  /** Argument index of the function that the wrapper passes to `func`. */
  paramIndex: number;
}

interface WrapperRegistry {
  byName: Map<string, WrapperInfo[]>;
  nodes: Set<ts.Node>;
}

interface PendingSite {
  fn: FunctionWithBody;
  call: ts.Node;
  label: string;
  viaWrapper: boolean;
}

interface InjectionSite {
  file: string;
  line: number;
  label: string;
  viaWrapper: boolean;
}

interface Violation {
  file: string;
  line: number;
  label: string;
  identifiers: string[];
}

interface ScanResult {
  sites: InjectionSite[];
  violations: Violation[];
}

interface SourceChunk {
  text: string;
  /** Zero-based lines before the chunk inside the original file. */
  lineOffset: number;
  scriptKind: ts.ScriptKind;
}

/** One parsed source unit plus the metadata needed to scan it. */
interface ParsedChunk {
  file: string;
  sf: ts.SourceFile;
  lineOffset: number;
  moduleNames: Set<string>;
  /** Wrappers defined in this chunk (bodies forwarding a parameter into func). */
  wrappers: WrapperRegistry;
}

/** Input for the two-phase project scan (used by tests on synthetic files). */
interface ProjectChunk {
  file: string;
  text: string;
  lineOffset?: number;
  scriptKind?: ts.ScriptKind;
}

type FuncPropertyValue =
  | { kind: 'expression'; expression: ts.Expression }
  | { kind: 'shorthand'; identifier: ts.Identifier };

/** Function-like nodes that can contain executable statements. */
type FunctionWithBody =
  | ts.FunctionDeclaration
  | ts.MethodDeclaration
  | ts.ConstructorDeclaration
  | ts.GetAccessorDeclaration
  | ts.SetAccessorDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction;

function isFunctionWithBody(node: ts.Node): node is FunctionWithBody {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node)
  );
}

/** Arrow functions have no `name` property; every other form does. */
function functionNameNode(fn: FunctionWithBody): ts.Node | undefined {
  return (fn as { name?: ts.Node }).name;
}

function unwrapExpression(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function isInlineFunction(node: ts.Node): node is ts.FunctionExpression | ts.ArrowFunction {
  return ts.isFunctionExpression(node) || ts.isArrowFunction(node);
}

function collectBindingNames(name: ts.BindingName, target: Set<string>): void {
  if (ts.isIdentifier(name)) {
    target.add(name.text);
    return;
  }
  for (const element of name.elements) {
    if (ts.isBindingElement(element)) {
      collectBindingNames(element.name, target);
    }
  }
}

function addLexicalDeclarations(statement: ts.Statement, target: Set<string>): void {
  if (ts.isVariableStatement(statement)) {
    const list = statement.declarationList;
    if ((list.flags & ts.NodeFlags.BlockScoped) !== 0) {
      for (const declaration of list.declarations) {
        collectBindingNames(declaration.name, target);
      }
    }
    return;
  }
  if (
    ts.isFunctionDeclaration(statement) ||
    ts.isClassDeclaration(statement) ||
    ts.isEnumDeclaration(statement)
  ) {
    if (statement.name) target.add(statement.name.text);
  }
}

/** Collect `var` and function-scoped declarations without crossing functions. */
function hoistVarDeclarations(node: ts.Node, functionScope: Scope): void {
  if (isFunctionWithBody(node)) return;
  if (ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.BlockScoped) === 0) {
    for (const declaration of node.declarations) {
      collectBindingNames(declaration.name, functionScope.names);
    }
  }
  ts.forEachChild(node, (child) => hoistVarDeclarations(child, functionScope));
}

function isReferenceIdentifier(node: ts.Identifier, parent: ts.Node | undefined): boolean {
  if (!parent) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  if (ts.isQualifiedName(parent) && parent.right === node) return false;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return false;
  if (ts.isBindingElement(parent) && (parent.propertyName === node || parent.name === node)) {
    return false;
  }
  if (
    (ts.isMethodDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isMethodSignature(parent)) &&
    parent.name === node
  ) {
    return false;
  }
  if (ts.isEnumMember(parent) && parent.name === node) return false;
  if (
    (ts.isImportSpecifier(parent) ||
      ts.isImportClause(parent) ||
      ts.isNamespaceImport(parent) ||
      ts.isExportSpecifier(parent)) &&
    parent.name === node
  ) {
    return false;
  }
  if (
    (ts.isLabeledStatement(parent) && parent.label === node) ||
    ((ts.isBreakStatement(parent) || ts.isContinueStatement(parent)) && parent.label === node)
  ) {
    return false;
  }
  if (ts.isVariableDeclaration(parent) && parent.name === node) return false;
  if (ts.isParameter(parent) && parent.name === node) return false;
  if (ts.isFunctionDeclaration(parent) && parent.name === node) return false;
  if (ts.isFunctionExpression(parent) && parent.name === node) return false;
  if ((ts.isClassDeclaration(parent) || ts.isClassExpression(parent)) && parent.name === node) {
    return false;
  }
  return true;
}

function isBound(scope: Scope | null, name: string): boolean {
  for (let current = scope; current; current = current.parent) {
    if (current.names.has(name)) return true;
  }
  return false;
}

/**
 * Compute identifiers that are free relative to the serialized function.
 * Nested scopes are respected, so locals/params/nested declarations are bound
 * while a capture of an outer scope still surfaces.
 */
function collectFreeReferences(fn: FunctionWithBody): {
  free: Set<string>;
  captures: Set<string>;
} {
  const free = new Set<string>();
  const captures = new Set<string>();
  const root: Scope = { kind: 'function', parent: null, names: new Set() };

  const rootName = functionNameNode(fn);
  if (rootName && ts.isIdentifier(rootName)) root.names.add(rootName.text);
  for (const parameter of fn.parameters) {
    collectBindingNames(parameter.name, root.names);
  }
  // Arrow functions do not bind `arguments`; a reference would be an outer
  // (module) binding that disappears after serialization.
  if (!ts.isArrowFunction(fn)) root.names.add('arguments');
  if (fn.body) hoistVarDeclarations(fn.body, root);

  const walk = (
    node: ts.Node,
    scope: Scope,
    parent: ts.Node | undefined,
    rootThis: boolean,
  ): void => {
    if (
      ts.isTypeNode(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeParameterDeclaration(node)
    ) {
      return;
    }
    if (ts.isExpressionWithTypeArguments(node)) return;

    if (ts.isIdentifier(node)) {
      if (isReferenceIdentifier(node, parent) && !isBound(scope, node.text)) {
        free.add(node.text);
      }
      return;
    }
    if (node.kind === ts.SyntaxKind.ThisKeyword) {
      // `this` in the serialized function or an enclosing arrow chain refers to
      // the lost module/class context. Self-contained classes and nested normal
      // functions rebind `this`, so those are not captures.
      if (rootThis) captures.add('this');
      return;
    }
    if (node.kind === ts.SyntaxKind.SuperKeyword) {
      if (rootThis) captures.add('super');
      return;
    }

    if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
      const classScope: Scope = { kind: 'block', parent: scope, names: new Set() };
      if (ts.isClassExpression(node) && node.name) {
        classScope.names.add(node.name.text);
      }
      for (const clause of node.heritageClauses ?? []) {
        if (clause.token === ts.SyntaxKind.ExtendsKeyword) {
          for (const type of clause.types) {
            walk(type.expression, classScope, type, false);
          }
        }
      }
      for (const member of node.members) {
        walk(member, classScope, node, false);
      }
      return;
    }

    if (isFunctionWithBody(node) && node !== fn) {
      const functionScope: Scope = {
        kind: 'function',
        parent: scope,
        names: new Set(),
      };
      const nestedName = functionNameNode(node);
      if (nestedName && ts.isIdentifier(nestedName)) {
        functionScope.names.add(nestedName.text);
      }
      for (const parameter of node.parameters) {
        collectBindingNames(parameter.name, functionScope.names);
      }
      if (!ts.isArrowFunction(node)) functionScope.names.add('arguments');
      if (node.body) hoistVarDeclarations(node.body, functionScope);
      const nestedRootThis = ts.isArrowFunction(node) ? rootThis : false;
      for (const parameter of node.parameters) {
        walk(parameter, functionScope, node, nestedRootThis);
      }
      if (node.body) walk(node.body, functionScope, node, nestedRootThis);
      return;
    }

    if (ts.isBlock(node) || ts.isModuleBlock(node)) {
      const blockScope: Scope = { kind: 'block', parent: scope, names: new Set() };
      for (const statement of node.statements) {
        addLexicalDeclarations(statement, blockScope.names);
      }
      for (const statement of node.statements) {
        walk(statement, blockScope, node, rootThis);
      }
      return;
    }

    if (ts.isCaseBlock(node)) {
      const blockScope: Scope = { kind: 'block', parent: scope, names: new Set() };
      for (const clause of node.clauses) {
        for (const statement of clause.statements) {
          addLexicalDeclarations(statement, blockScope.names);
        }
      }
      for (const clause of node.clauses) {
        walk(clause, blockScope, node, rootThis);
      }
      return;
    }

    if (ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node)) {
      const loopScope: Scope = { kind: 'block', parent: scope, names: new Set() };
      const initializer = node.initializer;
      if (
        initializer &&
        ts.isVariableDeclarationList(initializer) &&
        (initializer.flags & ts.NodeFlags.BlockScoped) !== 0
      ) {
        for (const declaration of initializer.declarations) {
          collectBindingNames(declaration.name, loopScope.names);
        }
      }
      ts.forEachChild(node, (child) => walk(child, loopScope, node, rootThis));
      return;
    }

    if (ts.isCatchClause(node)) {
      const catchScope: Scope = { kind: 'block', parent: scope, names: new Set() };
      if (node.variableDeclaration) {
        collectBindingNames(node.variableDeclaration.name, catchScope.names);
      }
      ts.forEachChild(node, (child) => walk(child, catchScope, node, rootThis));
      return;
    }

    ts.forEachChild(node, (child) => walk(child, scope, node, rootThis));
  };

  for (const parameter of fn.parameters) {
    walk(parameter, root, fn, true);
  }
  if (fn.body) walk(fn.body, root, fn, true);

  return { free, captures };
}

function collectModuleScopeNames(sf: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  for (const statement of sf.statements) {
    if (ts.isImportDeclaration(statement) && statement.importClause) {
      const clause = statement.importClause;
      if (clause.name) names.add(clause.name.text);
      const bindings = clause.namedBindings;
      if (bindings) {
        if (ts.isNamespaceImport(bindings)) {
          names.add(bindings.name.text);
        } else {
          for (const element of bindings.elements) {
            names.add(element.name.text);
          }
        }
      }
      continue;
    }
    const declaration: ts.Node = statement;
    if (
      ts.isFunctionDeclaration(declaration) ||
      ts.isClassDeclaration(declaration) ||
      ts.isEnumDeclaration(declaration)
    ) {
      if (declaration.name) names.add(declaration.name.text);
      continue;
    }
    if (ts.isVariableStatement(declaration)) {
      for (const variable of declaration.declarationList.declarations) {
        collectBindingNames(variable.name, names);
      }
    }
  }
  return names;
}

/**
 * Per-file index of function declarations and inline-function initializers.
 * Built once: resolving each identifier site by re-walking the whole AST made
 * the minified-bundle scan quadratic.
 */
const declarationIndexCache = new WeakMap<ts.SourceFile, Map<string, FunctionWithBody[]>>();

function getDeclarationIndex(sf: ts.SourceFile): Map<string, FunctionWithBody[]> {
  const cached = declarationIndexCache.get(sf);
  if (cached) return cached;
  const index = new Map<string, FunctionWithBody[]>();
  const add = (name: string, fn: FunctionWithBody): void => {
    const existing = index.get(name);
    if (existing) existing.push(fn);
    else index.set(name, [fn]);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name) {
      add(node.name.text, node);
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const initializer = unwrapExpression(node.initializer);
      if (isInlineFunction(initializer)) add(node.name.text, initializer);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  declarationIndexCache.set(sf, index);
  return index;
}

function resolveFunctionDeclarations(sf: ts.SourceFile, name: string): FunctionWithBody[] {
  return getDeclarationIndex(sf).get(name) ?? [];
}

function getStaticPropertyName(name: ts.PropertyName): string | null {
  if (
    ts.isIdentifier(name) ||
    ts.isStringLiteral(name) ||
    ts.isNoSubstitutionTemplateLiteral(name)
  ) {
    return name.text;
  }
  return null;
}

function getFuncPropertyValue(objectLiteral: ts.ObjectLiteralExpression): FuncPropertyValue | null {
  for (const property of objectLiteral.properties) {
    if (ts.isPropertyAssignment(property)) {
      if (getStaticPropertyName(property.name) === 'func') {
        return {
          kind: 'expression',
          expression: unwrapExpression(property.initializer),
        };
      }
    } else if (ts.isShorthandPropertyAssignment(property) && property.name.text === 'func') {
      return { kind: 'shorthand', identifier: property.name };
    }
  }
  return null;
}

/** True for `chrome.scripting.executeScript(...)` and `scripting.executeScript(...)`. */
function isScriptingExecuteScriptCall(call: ts.CallExpression, sf: ts.SourceFile): boolean {
  const callee = call.expression;
  let receiver: ts.Expression;
  if (ts.isPropertyAccessExpression(callee)) {
    if (callee.name.text !== 'executeScript') return false;
    receiver = callee.expression;
  } else if (ts.isElementAccessExpression(callee)) {
    const argument = callee.argumentExpression;
    if (!argument || !ts.isStringLiteral(argument) || argument.text !== 'executeScript') {
      return false;
    }
    receiver = callee.expression;
  } else {
    return false;
  }
  return /(?:^|\.)scripting\s*!?$/.test(receiver.getText(sf));
}

/**
 * Find the parameter index a function forwards into a serialized call.
 *
 * Direct `executeScript({ func: param })` forwarding counts. So does forwarding
 * a parameter into a call to an already-known wrapper (project-wide), which is
 * what makes cross-file/transitive wrappers visible. Scoped to `fn`'s own body.
 */
function findFuncParameterIndex(
  fn: FunctionWithBody,
  sf: ts.SourceFile,
  registry: WrapperRegistry = EMPTY_WRAPPER_REGISTRY,
): number | null {
  const parameterIndexes = new Map<string, number>();
  fn.parameters.forEach((parameter, index) => {
    if (ts.isIdentifier(parameter.name)) {
      parameterIndexes.set(parameter.name.text, index);
    }
  });

  let result: number | null = null;
  const scan = (node: ts.Node): void => {
    if (result !== null) return;
    if (node !== fn && isFunctionWithBody(node)) return;
    if (ts.isCallExpression(node)) {
      if (isScriptingExecuteScriptCall(node, sf)) {
        const first = node.arguments[0];
        const target = first ? unwrapExpression(first) : undefined;
        if (target && ts.isObjectLiteralExpression(target)) {
          const funcValue = getFuncPropertyValue(target);
          if (funcValue?.kind === 'shorthand') {
            const index = parameterIndexes.get(funcValue.identifier.text);
            if (index !== undefined) result = index;
          } else if (funcValue?.kind === 'expression' && ts.isIdentifier(funcValue.expression)) {
            const index = parameterIndexes.get(funcValue.expression.text);
            if (index !== undefined) result = index;
          }
        }
      } else {
        for (const info of getWrapperCallInfos(node, registry)) {
          const argument = node.arguments[info.paramIndex];
          if (!argument) continue;
          const value = unwrapExpression(argument);
          if (ts.isIdentifier(value)) {
            const index = parameterIndexes.get(value.text);
            if (index !== undefined) result = index;
          }
        }
      }
    }
    ts.forEachChild(node, scan);
  };
  if (fn.body) scan(fn.body);
  return result;
}

/** Visit every named function-like declaration/initializer in a source file. */
function forEachNamedFunction(
  sf: ts.SourceFile,
  callback: (fn: FunctionWithBody, name: string) => void,
): void {
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) {
      if (node.name && ts.isIdentifier(node.name)) callback(node, node.name.text);
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const initializer = node.initializer ? unwrapExpression(node.initializer) : undefined;
      if (initializer && isInlineFunction(initializer)) callback(initializer, node.name.text);
    } else if (
      (ts.isPropertyDeclaration(node) || ts.isPropertyAssignment(node)) &&
      ts.isIdentifier(node.name)
    ) {
      const initializer = node.initializer ? unwrapExpression(node.initializer) : undefined;
      if (initializer && isInlineFunction(initializer)) callback(initializer, node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

function findWrappers(sf: ts.SourceFile): WrapperRegistry {
  const byName = new Map<string, WrapperInfo[]>();
  const nodes = new Set<ts.Node>();

  forEachNamedFunction(sf, (fn, name) => {
    if (!fn.body) return;
    const paramIndex = findFuncParameterIndex(fn, sf);
    if (paramIndex === null) return;
    const existing = byName.get(name) ?? [];
    existing.push({ paramIndex });
    byName.set(name, existing);
    nodes.add(fn);
  });

  return { byName, nodes };
}

const EMPTY_WRAPPER_REGISTRY: WrapperRegistry = { byName: new Map(), nodes: new Set() };

/**
 * Merge per-chunk wrapper registries into one project-wide registry and close
 * it transitively: a function that forwards a parameter into any known wrapper
 * is itself a wrapper. This is what lets a call site in file B see a wrapper
 * defined and exported from file A.
 */
function buildProjectWrapperRegistry(parsedChunks: ParsedChunk[]): WrapperRegistry {
  const byName = new Map<string, WrapperInfo[]>();
  const nodes = new Set<ts.Node>();

  const register = (name: string, info: WrapperInfo): boolean => {
    const existing = byName.get(name);
    if (existing?.some((entry) => entry.paramIndex === info.paramIndex)) return false;
    if (existing) existing.push(info);
    else byName.set(name, [info]);
    return true;
  };

  // Seed with wrappers found per chunk (direct executeScript forwarding).
  for (const parsed of parsedChunks) {
    for (const [name, infos] of parsed.wrappers.byName) {
      for (const info of infos) register(name, info);
    }
    for (const node of parsed.wrappers.nodes) nodes.add(node);
  }

  const candidates: Array<{
    fn: FunctionWithBody;
    name: string;
    sf: ts.SourceFile;
    calls: Set<string>;
  }> = [];
  const seen = new Set<ts.Node>();
  for (const parsed of parsedChunks) {
    forEachNamedFunction(parsed.sf, (fn, name) => {
      if (!fn.body || seen.has(fn)) return;
      seen.add(fn);
      candidates.push({ fn, name, sf: parsed.sf, calls: collectCalleeNames(fn) });
    });
  }

  // Bounded transitive closure: wrapper -> wrapper forwarding. Only candidates
  // that call a known wrapper name can join the registry.
  for (let pass = 0; pass < 4; pass += 1) {
    let changed = false;
    for (const candidate of candidates) {
      if (nodes.has(candidate.fn)) continue;
      let callsKnownWrapper = false;
      for (const callee of candidate.calls) {
        if (byName.has(callee)) {
          callsKnownWrapper = true;
          break;
        }
      }
      if (!callsKnownWrapper) continue;
      const paramIndex = findFuncParameterIndex(candidate.fn, candidate.sf, { byName, nodes });
      if (paramIndex !== null) {
        if (register(candidate.name, { paramIndex })) {
          nodes.add(candidate.fn);
          changed = true;
        }
      }
    }
    if (!changed) break;
  }

  return { byName, nodes };
}

/** Callee names used anywhere inside a function body (nested scopes included). */
function collectCalleeNames(fn: FunctionWithBody): Set<string> {
  const names = new Set<string>();
  const scan = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isIdentifier(callee)) {
        names.add(callee.text);
      } else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.name)) {
        names.add(callee.name.text);
      }
    }
    ts.forEachChild(node, scan);
  };
  if (fn.body) scan(fn.body);
  return names;
}

function getWrapperCallInfos(call: ts.CallExpression, wrappers: WrapperRegistry): WrapperInfo[] {
  const callee = call.expression;
  let name: string | null = null;
  if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.name)) {
    name = callee.name.text;
  } else if (ts.isIdentifier(callee)) {
    name = callee.text;
  }
  return name ? (wrappers.byName.get(name) ?? []) : [];
}

function parseSourceChunk(
  file: string,
  sourceText: string,
  lineOffset = 0,
  scriptKind: ts.ScriptKind = ts.ScriptKind.TS,
): ParsedChunk {
  const sf = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true, scriptKind);
  return {
    file,
    sf,
    lineOffset,
    moduleNames: collectModuleScopeNames(sf),
    wrappers: findWrappers(sf),
  };
}

/**
 * Scan one parsed chunk. The wrapper registry may be merged across the whole
 * project (phase two), so a wrapper defined in another file is honoured here.
 */
function scanParsedChunk(
  parsed: ParsedChunk,
  wrappers: WrapperRegistry = parsed.wrappers,
): ScanResult {
  const { file, sf, lineOffset, moduleNames } = parsed;
  const pending: PendingSite[] = [];
  const violations: Violation[] = [];
  const reported = new Set<string>();

  const lineOf = (node: ts.Node): number =>
    sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 + lineOffset;

  const addViolation = (node: ts.Node, label: string, identifiers: string[]): void => {
    const line = lineOf(node);
    const unique = [...new Set(identifiers)].sort();
    const key = `${file}:${line}:${label}:${unique.join(',')}`;
    if (reported.has(key)) return;
    reported.add(key);
    violations.push({ file, line, label, identifiers: unique });
  };

  const addFunctionSite = (
    fn: FunctionWithBody,
    label: string,
    call: ts.Node,
    viaWrapper: boolean,
  ): void => {
    pending.push({ fn, call, label, viaWrapper });
  };

  const addIdentifierSite = (
    identifier: ts.Identifier,
    call: ts.Node,
    viaWrapper: boolean,
  ): void => {
    const declarations = resolveFunctionDeclarations(sf, identifier.text);
    if (declarations.length === 0) {
      addViolation(call, identifier.text, [
        `${identifier.text} (imported or unresolved function reference; cannot be serialized)`,
      ]);
      return;
    }
    for (const declaration of declarations) {
      addFunctionSite(declaration, identifier.text, call, viaWrapper);
    }
  };

  const visit = (node: ts.Node): void => {
    // Wrapper bodies only forward a parameter into executeScript; their call
    // sites are what determine the serialized function.
    if (wrappers.nodes.has(node)) return;

    if (ts.isCallExpression(node)) {
      if (isScriptingExecuteScriptCall(node, sf)) {
        const first = node.arguments[0];
        const target = first ? unwrapExpression(first) : undefined;
        if (target && ts.isObjectLiteralExpression(target)) {
          const funcValue = getFuncPropertyValue(target);
          if (funcValue?.kind === 'expression') {
            if (isInlineFunction(funcValue.expression)) {
              addFunctionSite(funcValue.expression, '<inline func>', node, false);
            } else if (ts.isIdentifier(funcValue.expression)) {
              addIdentifierSite(funcValue.expression, node, false);
            } else {
              addViolation(node, '<inline func>', [
                `unsupported func expression (${ts.SyntaxKind[funcValue.expression.kind]}); cannot be statically verified`,
              ]);
            }
          } else if (funcValue?.kind === 'shorthand') {
            addIdentifierSite(funcValue.identifier, node, false);
          }
        }
      } else {
        for (const info of getWrapperCallInfos(node, wrappers)) {
          const argument = node.arguments[info.paramIndex];
          if (!argument) continue;
          const value = unwrapExpression(argument);
          if (isInlineFunction(value)) {
            addFunctionSite(value, '<inline wrapper func>', node, true);
          } else if (ts.isIdentifier(value)) {
            addIdentifierSite(value, node, true);
          } else {
            addViolation(node, '<wrapper func>', [
              `unsupported func argument (${ts.SyntaxKind[value.kind]}); cannot be statically verified`,
            ]);
          }
        }
      }
    }

    ts.forEachChild(node, visit);
  };
  visit(sf);

  const sites: InjectionSite[] = pending.map((site) => ({
    file,
    line: lineOf(site.call),
    label: site.label,
    viaWrapper: site.viaWrapper,
  }));

  for (const site of pending) {
    const { free, captures } = collectFreeReferences(site.fn);
    const offenders: string[] = [];
    for (const identifier of free) {
      if (moduleNames.has(identifier)) {
        offenders.push(`${identifier} (module-scope declaration or import)`);
      } else if (!ALLOWED_PAGE_GLOBALS.has(identifier)) {
        offenders.push(`${identifier} (not an allowed page/ES global)`);
      }
    }
    for (const capture of captures) {
      offenders.push(`${capture} (outer this/super capture)`);
    }
    if (offenders.length > 0) {
      addViolation(site.call, site.label, offenders);
    }
  }

  return { sites, violations };
}

/** Single-chunk scan (kept for focused unit tests). */
function scanSource(
  file: string,
  sourceText: string,
  lineOffset = 0,
  scriptKind: ts.ScriptKind = ts.ScriptKind.TS,
): ScanResult {
  const parsed = parseSourceChunk(file, sourceText, lineOffset, scriptKind);
  return scanParsedChunk(parsed);
}

/**
 * Two-phase scan across a set of files: parse everything once, build the
 * merged wrapper registry, then scan call sites with it. No substring-based
 * file skipping, so a wrapper imported from another file is still resolved.
 */
function scanProject(chunks: ProjectChunk[]): ScanResult {
  const parsedChunks = chunks.map((chunk) =>
    parseSourceChunk(chunk.file, chunk.text, chunk.lineOffset ?? 0, chunk.scriptKind),
  );
  const wrappers = buildProjectWrapperRegistry(parsedChunks);
  const sites: InjectionSite[] = [];
  const violations: Violation[] = [];
  for (const parsed of parsedChunks) {
    const result = scanParsedChunk(parsed, wrappers);
    sites.push(...result.sites);
    violations.push(...result.violations);
  }
  return { sites, violations };
}

function collectSourceFiles(root: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const absolute = path.join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectSourceFiles(absolute));
      continue;
    }
    if (entry.name.endsWith('.d.ts')) continue;
    const extension = path.extname(entry.name);
    if (extension === '.ts' || extension === '.tsx' || extension === '.vue') {
      files.push(absolute);
    }
  }
  return files;
}

const VUE_SCRIPT_RE = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;

function readSourceChunks(absolutePath: string): SourceChunk[] {
  const text = readFileSync(absolutePath, 'utf8');
  if (path.extname(absolutePath) !== '.vue') {
    return [
      {
        text,
        lineOffset: 0,
        scriptKind: absolutePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      },
    ];
  }

  const chunks: SourceChunk[] = [];
  VUE_SCRIPT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = VUE_SCRIPT_RE.exec(text)) !== null) {
    const contentStart = match.index + match[0].indexOf('>') + 1;
    chunks.push({
      text: match[2],
      lineOffset: text.slice(0, contentStart).split('\n').length - 1,
      scriptKind: ts.ScriptKind.TS,
    });
  }
  return chunks;
}

describe('injected page functions', () => {
  it("are self-contained and never capture the extension's module scope", () => {
    const started = Date.now();
    const files = SCAN_ROOTS.flatMap((root) => collectSourceFiles(path.join(EXTENSION_ROOT, root)));
    const chunks: ProjectChunk[] = [];
    for (const file of files) {
      for (const chunk of readSourceChunks(file)) {
        chunks.push({
          file,
          text: chunk.text,
          lineOffset: chunk.lineOffset,
          scriptKind: chunk.scriptKind,
        });
      }
    }

    // Two-phase scan: parse every file once (no substring file skipping), then
    // use the project-wide wrapper registry to resolve cross-file call sites.
    const { sites, violations } = scanProject(chunks);

    const labels = new Set(sites.map((site) => site.label));
    const formatted = violations.map(
      (violation) =>
        `${path.relative(EXTENSION_ROOT, violation.file)}:${violation.line} ` +
        `[${violation.label}] ${violation.identifiers.join(', ')}`,
    );

    // Sanity checks so this guard cannot silently pass after a refactor or
    // rename that stops finding injection sites.
    expect(sites.length).toBeGreaterThanOrEqual(MIN_INJECTION_SITES);
    expect(sites.some((site) => site.viaWrapper)).toBe(true);
    expect(labels.has('pageFocusAudit')).toBe(true);
    // Two-phase parsing must stay cheap enough for the default test run. The
    // bound is deliberately generous: this is a guard against a pathological
    // O(sites x AST) regression (tens of seconds), and wall-clock time is
    // load-sensitive when the whole vitest suite runs in parallel.
    expect(Date.now() - started).toBeLessThan(20000);

    expect(formatted).toEqual([]);
  });

  it('detects module-scope, nested-arrow and wrapper captures', () => {
    const source = `
const MODULE_LIMIT = 3;
function captured(): number { return MODULE_LIMIT + document.title.length; }
function nestedArrow(): number { return [1].map(() => MODULE_LIMIT)[0]; }
function localOnly(limit: number): number {
  const next = limit + 1;
  return document.title.length + next;
}
function selfContainedClass(): number {
  class Counter {
    value = 0;
    increment(): number {
      this.value += 1;
      return this.value;
    }
  }
  return new Counter().increment();
}
async function runInTab(fn: () => number) {
  return chrome.scripting.executeScript({ target: { tabId: 1 }, func: fn });
}
chrome.scripting.executeScript({ target: { tabId: 1 }, func: captured });
chrome.scripting.executeScript({ target: { tabId: 1 }, func: nestedArrow });
chrome.scripting.executeScript({ target: { tabId: 1 }, func: localOnly });
chrome.scripting.executeScript({ target: { tabId: 1 }, func: selfContainedClass });
runInTab(captured);
`;
    const result = scanSource('synthetic.ts', source);
    const offenders = new Set(
      result.violations.flatMap((violation) =>
        violation.identifiers.map((identifier) => identifier.split(' ')[0]),
      ),
    );

    expect(offenders.has('MODULE_LIMIT')).toBe(true);
    expect(offenders.has('document')).toBe(false);
    expect(offenders.has('limit')).toBe(false);
    expect(offenders.has('this')).toBe(false);
    expect(result.sites.some((site) => site.viaWrapper)).toBe(true);
    expect(result.sites.length).toBeGreaterThanOrEqual(5);
  });

  it('catches a violation passed through a cross-file wrapper (and a wrapper chain)', () => {
    const wrapperFile = `
export async function runInTab(fn: () => unknown) {
  return chrome.scripting.executeScript({ target: { tabId: 1 }, func: fn });
}`;
    const bridgeFile = `
import { runInTab } from './wrapper';
export function inject(fn: () => unknown) {
  return runInTab(fn);
}`;
    const callerFile = `
import { inject } from './bridge';
const MODULE_LIMIT = 3;
function captured(): number {
  return MODULE_LIMIT + document.title.length;
}
export function go() {
  return inject(captured);
}`;

    const result = scanProject([
      { file: 'wrapper.ts', text: wrapperFile },
      { file: 'bridge.ts', text: bridgeFile },
      { file: 'caller.ts', text: callerFile },
    ]);
    const offenders = new Set(
      result.violations.flatMap((violation) =>
        violation.identifiers.map((identifier) => identifier.split(' ')[0]),
      ),
    );

    expect(offenders.has('MODULE_LIMIT')).toBe(true);
    expect(offenders.has('document')).toBe(false);
    expect(result.sites.some((site) => site.viaWrapper && site.file === 'caller.ts')).toBe(true);
  });
});

const BUILT_BUNDLE_PATH = path.join(EXTENSION_ROOT, '.output', 'chrome-mv3', 'background.js');
const HAS_BUILT_BUNDLE = existsSync(BUILT_BUNDLE_PATH);

describe('built background bundle', () => {
  if (!HAS_BUILT_BUNDLE) {
    it('artifact check skipped: .output/chrome-mv3/background.js is not built', () => {
      console.info(
        '[injected-functions] skipping built-bundle check: ' +
          'build the extension (.output/chrome-mv3/background.js) to enable it',
      );
    });
    return;
  }

  it('serialized functions in the built bundle capture no module aliases', () => {
    const text = readFileSync(BUILT_BUNDLE_PATH, 'utf8');
    // Reuse the source scanner on the minified bundle: it finds inline `func:`
    // values and calls to `runInTab`-style wrappers, then checks free
    // identifiers against page globals.
    const result = scanSource(BUILT_BUNDLE_PATH, text, 0, ts.ScriptKind.JS);
    const formatted = result.violations.map(
      (violation) =>
        `${path.basename(violation.file)}:${violation.line} ` +
        `[${violation.label}] ${violation.identifiers.join(', ')}`,
    );

    // A zero/low site count means the bundle layout changed and this check
    // silently stopped inspecting serialized functions.
    expect(result.sites.length).toBeGreaterThanOrEqual(10);
    expect(formatted).toEqual([]);
  });
});
