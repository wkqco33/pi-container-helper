import assert from 'node:assert/strict';
import test from 'node:test';
import { filterImagesByPrefix, imageRef, parseImagesNdjson } from '../src/container/images.ts';

const OUTPUT = [
  '{"Repository":"wkqco33/condev-rust","Tag":"stable","ID":"sha256:bbbb","Size":"2.0GB","CreatedAt":"2026-01-02 00:00:00 +0000 UTC"}',
  '{"Repository":"wkqco33/condev-python","Tag":"3.12","ID":"sha256:aaaa","Size":"1.2GB","CreatedAt":"2026-01-01 00:00:00 +0000 UTC"}',
  '{"Repository":"postgres","Tag":"16","ID":"sha256:cccc","Size":"400MB","CreatedAt":"2026-01-03 00:00:00 +0000 UTC"}',
  '',
].join('\n');

test('parseImagesNdjson maps repository, tag, id, size, and created fields', () => {
  const parsed = parseImagesNdjson(OUTPUT);
  assert.equal(parsed.skippedLines, 0);
  assert.equal(parsed.images.length, 3);
  assert.deepEqual(parsed.images[0], {
    repository: 'wkqco33/condev-rust',
    tag: 'stable',
    id: 'sha256:bbbb',
    size: '2.0GB',
    created: '2026-01-02 00:00:00 +0000 UTC',
  });
  assert.equal(imageRef(parsed.images[0]), 'wkqco33/condev-rust:stable');
});

test('parseImagesNdjson counts malformed and empty lines instead of throwing', () => {
  const parsed = parseImagesNdjson(
    [
      'not json',
      '[]',
      '{}',
      '{"Repository":"alpine","Tag":"3.20","ID":"sha256:dddd","Size":"10MB","CreatedSince":"2 days ago"}',
    ].join('\n'),
  );
  assert.equal(parsed.skippedLines, 3);
  assert.equal(parsed.images.length, 1);
  assert.equal(parsed.images[0].repository, 'alpine');
  assert.equal(parsed.images[0].created, '2 days ago');
});

test('imageRef uses the id for untagged images', () => {
  assert.equal(
    imageRef({ repository: '<none>', tag: '<none>', id: 'sha256:1111', size: '', created: '' }),
    'sha256:1111',
  );
  assert.equal(
    imageRef({ repository: 'alpine', tag: '<none>', id: 'sha256:2222', size: '', created: '' }),
    'alpine',
  );
});

test('filterImagesByPrefix matches repository, full reference, and repository basename', () => {
  const { images } = parseImagesNdjson(OUTPUT);
  assert.deepEqual(filterImagesByPrefix(images, 'wkqco33/condev-').map(imageRef), [
    'wkqco33/condev-rust:stable',
    'wkqco33/condev-python:3.12',
  ]);
  assert.deepEqual(filterImagesByPrefix(images, 'condev-python').map(imageRef), [
    'wkqco33/condev-python:3.12',
  ]);
  assert.deepEqual(filterImagesByPrefix(images, 'condev-rust:stable').map(imageRef), [
    'wkqco33/condev-rust:stable',
  ]);
  assert.deepEqual(filterImagesByPrefix(images, 'postgres:1').map(imageRef), ['postgres:16']);
  assert.equal(filterImagesByPrefix(images, 'missing').length, 0);
  assert.equal(filterImagesByPrefix(images, '').length, 3);
});
