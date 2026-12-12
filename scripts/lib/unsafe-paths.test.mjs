import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unsafePaths } from './unsafe-paths.mjs';

const found = (source) => unsafePaths(source).map((f) => f.text);

test('finds a path built without pathSegment', () => {
  assert.deepEqual(found('call({ path: `/users/${id}` })'), ['id']);
  assert.deepEqual(found('call({ path: `/users/${encodeURIComponent(id)}` })'), ['encodeURIComponent(id)']);
  assert.deepEqual(found('call({ path: `${base}/users/${id}/roles/${pathSegment(role)}` })'), ['id']);
  assert.deepEqual(found('fetch(`https://${host}/users/${id}`)'), ['id']);
  assert.deepEqual(found('fetch(`https://api.example.test/v1/users/${id}?a=${b}`)'), ['id']);
  assert.deepEqual(found("fetch(base + '/users/' + id)"), ['id']);
  assert.deepEqual(found("fetch('/users/' + encodeURIComponent(id) + '/roles')"), ['encodeURIComponent(id)']);
  assert.deepEqual(found('const segment = (v) => encodeURIComponent(v); call(`/users/${segment(id)}`)'), ['segment(id)']);
  assert.deepEqual(found('function segment(v) { if (!v) return v; return pathSegment(v); } call(`/users/${segment(id)}`)'), ['segment(id)']);
});

test('says which line', () => {
  assert.equal(unsafePaths('const a = 1;\n\ncall(`/users/${id}`);')[0].line, 3);
});

test('accepts one built with it, and what is not a path', () => {
  for (const source of [
    'call(`/users/${pathSegment(id)}/roles/${pathSegment(role)}`)',
    "call('/users/' + pathSegment(id) + '/roles')",
    'const user = (id) => pathSegment(id); call(`/users/${user(id)}`)',
    'call(`/meetings/${meetingPathId(id)}`)',
    'fetch(`${base}${path}`)',
    'fetch(`https://${host}`)',
    'fetch(`/users?email=${encodeURIComponent(email)}&next=/${page}`)',
    'const url = `https://${region}.example.test/users`',
    'throw new AcmeError(`${integration}/${reason}`, `${integration} failed`)',
    'const message = `Only a/b or ${other} works`',
    'const total = a / b + c',
  ]) {
    assert.deepEqual(found(source), [], source);
  }
});
