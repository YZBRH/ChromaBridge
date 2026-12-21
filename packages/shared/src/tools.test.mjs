import assert from 'node:assert/strict';
import test from 'node:test';
import { TOOL_SCHEMAS } from '../dist/index.mjs';

function tool(name) {
  const found = TOOL_SCHEMAS.find((entry) => entry.name === name);
  assert.ok(found, `missing tool definition: ${name}`);
  return found;
}

test('chrome_screenshot routes all image capture through the canonical tool', () => {
  const screenshot = tool('chrome_screenshot');
  const description = screenshot.description ?? '';

  assert.match(description, /canonical/i);
  assert.match(description, /image/i);
  assert.match(description, /page JS canvas\/blob\/data-URL/i);
  assert.match(description, /workaround/i);
  assert.match(description, /image block by default/i);
  assert.match(description, /savePng is opt-in/i);
  assert.match(description, /default false/i);
});

test('chrome_screenshot savePng stays opt-in and documented as disk save', () => {
  const props = tool('chrome_screenshot').inputSchema.properties;
  assert.equal(props.storeBase64.default, true);
  assert.equal(props.savePng.default, false);
  assert.match(props.savePng.description, /opt-in/i);
  assert.match(props.savePng.description, /default false/i);
  assert.match(props.savePng.description, /chrome\.downloads/i);
});

test('chrome_computer screenshot action defers to chrome_screenshot', () => {
  const description = tool('chrome_computer').inputSchema.properties.action.description ?? '';

  assert.match(description, /prefer chrome_screenshot/i);
  assert.match(description, /computer interaction loop/i);
  assert.match(description, /image block/i);
  assert.match(description, /does not save files/i);
});
