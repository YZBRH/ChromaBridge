import { describe, expect, it } from 'vitest';
import {
  diffHeaders,
  diffStatus,
  diffText,
  prepareDiffBodies,
} from '../../common/toolkit/text-diff';

function types(result: ReturnType<typeof diffText>): string[] {
  return result.lines.map((line) => line.type);
}

describe('diffText', () => {
  it('marks identical content as equal', () => {
    const result = diffText('a\nb', 'a\nb');
    expect(types(result)).toEqual(['equal', 'equal']);
    expect(result.added).toBe(0);
    expect(result.removed).toBe(0);
    expect(result.truncated).toBe(false);
  });

  it('reports additions and deletions', () => {
    const added = diffText('a\nc', 'a\nb\nc');
    expect(added.added).toBe(1);
    expect(added.removed).toBe(0);
    expect(added.lines.find((line) => line.type === 'add')?.text).toBe('b');

    const removed = diffText('a\nb\nc', 'a\nc');
    expect(removed.removed).toBe(1);
    expect(removed.added).toBe(0);
    expect(removed.lines.find((line) => line.type === 'del')?.text).toBe('b');
  });

  it('represents a replacement as delete + add with correct line numbers', () => {
    const result = diffText('one\ntwo\nthree', 'one\nTWO\nthree');
    const del = result.lines.find((line) => line.type === 'del');
    const add = result.lines.find((line) => line.type === 'add');
    expect(del).toMatchObject({ text: 'two', oldLine: 2 });
    expect(add).toMatchObject({ text: 'TWO', newLine: 2 });
    expect(result.oldLines).toBe(3);
    expect(result.newLines).toBe(3);
  });

  it('normalizes CRLF before comparing', () => {
    const result = diffText('a\r\nb\r\n', 'a\nb\n');
    expect(result.added).toBe(0);
    expect(result.removed).toBe(0);
  });

  it('caps by characters and reports truncation', () => {
    const result = diffText('a'.repeat(100), 'b'.repeat(100), {
      maxChars: 20,
      maxLines: 100,
    });
    expect(result.truncated).toBe(true);
    expect(result.truncatedReason).toBe('chars');
  });

  it('caps by lines and reports truncation', () => {
    const left = Array.from({ length: 10 }, (_, index) => `line-${index}`).join('\n');
    const right = Array.from({ length: 10 }, (_, index) => `line-${index}-x`).join('\n');
    const result = diffText(left, right, { maxChars: 10_000, maxLines: 4 });
    expect(result.truncated).toBe(true);
    expect(result.truncatedReason).toBe('lines');
    expect(result.oldLines).toBe(4);
    expect(result.newLines).toBe(4);
  });
});

describe('prepareDiffBodies', () => {
  it('pretty-prints both JSON bodies', () => {
    const result = prepareDiffBodies('{"a":1}', '{"a":2}', 'application/json');
    expect(result.formatted).toBe(true);
    expect(result.left).toBe('{\n  "a": 1\n}');
    expect(result.right).toBe('{\n  "a": 2\n}');
  });

  it('keeps raw text when only one side is valid JSON', () => {
    const result = prepareDiffBodies('{"a":1}', 'not-json', 'application/json');
    expect(result.formatted).toBe(false);
    expect(result.left).toBe('{"a":1}');
  });
});

describe('diffHeaders', () => {
  it('classifies changed, added, removed and same headers case-insensitively', () => {
    const rows = diffHeaders(
      { 'Content-Type': 'text/html', 'X-Only-Left': 'a', 'X-Same': 'v' },
      { 'content-type': 'application/json', 'X-Only-Right': 'b', 'x-same': 'v' },
    );
    expect(rows.map((row) => row.status)).toEqual(['changed', 'added', 'removed', 'same']);
    expect(rows.find((row) => row.status === 'changed')).toMatchObject({
      name: 'Content-Type',
      left: 'text/html',
      right: 'application/json',
    });
    expect(rows.find((row) => row.status === 'same')?.name).toBe('X-Same');
  });

  it('returns an empty list when neither side has headers', () => {
    expect(diffHeaders(undefined, {})).toEqual([]);
  });
});

describe('diffStatus', () => {
  it('detects status code and text changes', () => {
    expect(
      diffStatus({ status: 200, statusText: 'OK' }, { status: 200, statusText: 'OK' }).changed,
    ).toBe(false);
    expect(
      diffStatus({ status: 200, statusText: 'OK' }, { status: 500, statusText: 'Error' }),
    ).toMatchObject({ changed: true, left: 200, right: 500 });
  });
});
