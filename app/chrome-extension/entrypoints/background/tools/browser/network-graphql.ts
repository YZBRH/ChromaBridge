/**
 * GraphQL detection for network capture.
 *
 * Capture backends already hold request/response bodies in memory. This module
 * inspects those bodies at stop time (no refetching) and attaches a compact
 * `graphql` descriptor to the matching request record:
 *
 *   graphql: { operationName, operationType, queryPreview, variablesPreview }
 *
 * The query preview is capped at 2 KB and variable previews are capped so the
 * descriptor never becomes the dominant payload.
 */

import { truncateUtf8, utf8ByteLength } from './network-capture-budget';

export type GraphqlOperationType = 'query' | 'mutation' | 'subscription';

export interface GraphqlInfo {
  operationName?: string;
  operationType: GraphqlOperationType;
  queryPreview: string;
  variablesPreview?: string;
}

export const GRAPHQL_QUERY_PREVIEW_BYTES = 2048;
export const GRAPHQL_VARIABLES_PREVIEW_BYTES = 1024;

type HeaderBag = Record<string, unknown> | Array<{ name?: string; value?: string }> | undefined;

function headerValue(headers: HeaderBag, name: string): string | undefined {
  if (!headers) return undefined;
  const lower = name.toLowerCase();
  if (Array.isArray(headers)) {
    const hit = headers.find((h) => String(h?.name || '').toLowerCase() === lower);
    return hit && typeof hit.value === 'string' ? hit.value : undefined;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower && typeof value === 'string') return value;
  }
  return undefined;
}

function isGraphqlContentType(contentType: string): boolean {
  const value = contentType.toLowerCase();
  return value.includes('application/graphql') || value.includes('application/graphql+json');
}

function parseJsonBody(body: string): Record<string, any> | undefined {
  const trimmed = body.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return undefined;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Infer the operation type from a GraphQL document.
 * Shorthand `{ ... }` documents are queries; otherwise the first operation
 * keyword wins, with a fallback search for documents that start with fragments.
 */
export function graphqlOperationType(query: string): GraphqlOperationType {
  if (!query) return 'query';
  const withoutComments = query.replace(/#[^\n\r]*/g, ' ').trimStart();
  const first = withoutComments.match(/^(?:query|mutation|subscription)\b/i);
  if (first) return first[0].toLowerCase() as GraphqlOperationType;
  if (withoutComments.startsWith('{')) return 'query';
  const anywhere = withoutComments.match(/\b(query|mutation|subscription)\b/i);
  return (anywhere?.[1]?.toLowerCase() as GraphqlOperationType) || 'query';
}

/** Extract `query Foo { ... }` style operation names when the body omits one. */
export function graphqlOperationName(query: string): string | undefined {
  if (!query) return undefined;
  const match = query.match(/^\s*(?:query|mutation|subscription)\s+([_A-Za-z][_0-9A-Za-z]*)/);
  return match?.[1];
}

function previewText(value: unknown, maxBytes: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  const text =
    typeof value === 'string'
      ? value
      : (() => {
          try {
            return JSON.stringify(value);
          } catch {
            return String(value);
          }
        })();
  if (!text) return undefined;
  return truncateUtf8(text, maxBytes).text;
}

function buildInfo(input: {
  query?: string;
  operationName?: string;
  variables?: unknown;
  forceGraphql?: boolean;
}): GraphqlInfo | undefined {
  const query = typeof input.query === 'string' ? input.query : '';
  const operationName =
    (typeof input.operationName === 'string' && input.operationName.trim()) ||
    graphqlOperationName(query) ||
    undefined;
  const hasGraphqlShape = !!query || !!operationName || input.forceGraphql === true;
  if (!hasGraphqlShape) return undefined;

  const info: GraphqlInfo = {
    operationType: graphqlOperationType(query),
    queryPreview: query ? truncateUtf8(query, GRAPHQL_QUERY_PREVIEW_BYTES).text : '',
  };
  if (operationName) info.operationName = operationName;
  const variablesPreview = previewText(input.variables, GRAPHQL_VARIABLES_PREVIEW_BYTES);
  if (variablesPreview !== undefined) info.variablesPreview = variablesPreview;
  return info;
}

/**
 * Detect GraphQL metadata on the request side.
 *
 * Handles:
 * - JSON bodies: { query, operationName, variables }
 * - persisted queries: { operationName, extensions.persistedQuery } with no query
 * - `application/graphql` bodies where the raw request body is the document
 */
export function detectGraphqlRequest(request: Record<string, any>): GraphqlInfo | undefined {
  if (!request || typeof request !== 'object') return undefined;
  const body = request.requestBody;
  if (typeof body !== 'string' || !body) return undefined;

  const contentType = headerValue(request.requestHeaders, 'content-type') || '';
  const parsed = parseJsonBody(body);

  if (parsed) {
    const query = typeof parsed.query === 'string' ? parsed.query : undefined;
    const operationName =
      typeof parsed.operationName === 'string' ? parsed.operationName : undefined;
    const variables = parsed.variables;
    const persisted =
      parsed.extensions &&
      typeof parsed.extensions === 'object' &&
      (parsed.extensions.persistedQuery || parsed.extensions.persistedQuerySha256);
    const info = buildInfo({
      query,
      operationName,
      variables,
      forceGraphql: isGraphqlContentType(contentType) || !!persisted,
    });
    return info;
  }

  if (isGraphqlContentType(contentType)) {
    // application/graphql bodies are the document itself (not JSON).
    return buildInfo({ query: body, forceGraphql: true });
  }

  return undefined;
}

/**
 * Detect explicit GraphQL metadata on the response side. Most servers do not
 * echo the operation, so this only reacts to bodies that actually carry
 * `query`/`operationName`; it does not guess from generic `data`/`errors`.
 */
export function detectGraphqlResponse(request: Record<string, any>): GraphqlInfo | undefined {
  if (!request || typeof request !== 'object') return undefined;
  const body = request.responseBody;
  if (typeof body !== 'string' || !body || request.base64Encoded === true) return undefined;
  const parsed = parseJsonBody(body);
  if (!parsed) return undefined;
  const query = typeof parsed.query === 'string' ? parsed.query : undefined;
  const operationName = typeof parsed.operationName === 'string' ? parsed.operationName : undefined;
  if (!query && !operationName) return undefined;
  return buildInfo({ query, operationName, variables: parsed.variables });
}

function mergeInfo(request: GraphqlInfo, response: GraphqlInfo | undefined): GraphqlInfo {
  if (!response) return request;
  return {
    operationName: request.operationName || response.operationName,
    operationType: request.queryPreview ? request.operationType : response.operationType,
    queryPreview: request.queryPreview || response.queryPreview,
    variablesPreview: request.variablesPreview || response.variablesPreview,
  };
}

/**
 * Attach `graphql` descriptors to matching requests in place.
 * Returns the number of requests that received a descriptor.
 */
export function applyGraphqlDetection(requests: Array<Record<string, any>>): number {
  let matched = 0;
  for (const request of requests) {
    if (!request || typeof request !== 'object') continue;
    const fromRequest = detectGraphqlRequest(request);
    const fromResponse = detectGraphqlResponse(request);
    if (!fromRequest && !fromResponse) continue;
    const info = mergeInfo(
      fromRequest || {
        operationType: fromResponse!.operationType,
        queryPreview: fromResponse!.queryPreview,
        operationName: fromResponse!.operationName,
        variablesPreview: fromResponse!.variablesPreview,
      },
      fromResponse,
    );
    request.graphql = info;
    matched += 1;
  }
  return matched;
}

/** Small helper used by tests and callers that only need a content-type check. */
export function isGraphqlRequestContentType(contentType: string | undefined): boolean {
  return !!contentType && isGraphqlContentType(contentType);
}

/** Byte length helper kept here so callers do not need the budget module. */
export function graphqlPreviewBytes(value: string | undefined): number {
  return value ? utf8ByteLength(value) : 0;
}
