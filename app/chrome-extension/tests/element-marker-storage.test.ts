// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  deleteMarker,
  listAllMarkers,
  saveMarker,
  updateMarker,
} from '../entrypoints/background/element-marker/element-marker-storage';

describe('element marker storage', () => {
  it('re-normalizes origin/host/path when an update changes the url', async () => {
    const saved = await saveMarker({
      url: 'https://a.example/old/path',
      name: 'x',
      selector: '.x',
    });
    const updated = await updateMarker({
      ...saved,
      url: 'https://b.example:8443/new/path?q=1',
      name: 'y',
    });

    expect(updated.id).toBe(saved.id);
    expect(updated.url).toBe('https://b.example:8443/new/path?q=1');
    expect(updated.origin).toBe('https://b.example:8443');
    expect(updated.host).toBe('b.example');
    expect(updated.path).toBe('/new/path');

    const persisted = (await listAllMarkers()).find((marker) => marker.id === saved.id)!;
    expect(persisted.origin).toBe('https://b.example:8443');
    expect(persisted.host).toBe('b.example');
    expect(persisted.path).toBe('/new/path');
    expect(persisted.createdAt).toBe(saved.createdAt);
  });

  it('reports false when deleting a marker that does not exist', async () => {
    expect(await deleteMarker('missing-marker')).toBe(false);
    const saved = await saveMarker({ url: 'https://a.example/', name: 'x', selector: '#x' });
    expect(await deleteMarker(saved.id)).toBe(true);
    expect(await deleteMarker(saved.id)).toBe(false);
  });
});
