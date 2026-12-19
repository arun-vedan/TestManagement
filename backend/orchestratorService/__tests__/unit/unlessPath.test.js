const express = require('express');
const request = require('supertest');
const { unlessPath } = require('../../lib/unlessPath');

function app(middleware) {
  const a = express();
  a.use(unlessPath('/api/v1/agent', middleware));
  a.get('*', (req, res) => res.json({ seen: req.seen || [] }));
  return a;
}
const mark = (name) => (req, res, next) => {
  req.seen = [...(req.seen || []), name];
  next();
};

test('runs one middleware on other paths and skips it under the prefix', async () => {
  const a = app(mark('one'));
  expect((await request(a).get('/api/v1/jobs')).body.seen).toEqual(['one']);
  expect((await request(a).get('/api/v1/agent/heartbeat')).body.seen).toEqual([]);
});

test('runs an array of middleware in order, as keycloak.middleware() returns', async () => {
  const a = app([mark('a'), mark('b'), mark('c')]);
  expect((await request(a).get('/api/v1/runners')).body.seen).toEqual(['a', 'b', 'c']);
  expect((await request(a).get('/api/v1/agent/jobs/claim')).body.seen).toEqual([]);
});

test('an error from one middleware in the array stops the rest', async () => {
  const a = express();
  a.use(unlessPath('/x', [mark('a'), (req, res, next) => next(new Error('boom')), mark('c')]));
  a.get('*', (req, res) => res.json({ seen: req.seen }));
  a.use((err, req, res, next) => res.status(500).json({ error: err.message, seen: req.seen }));
  expect((await request(a).get('/y')).body).toEqual({ error: 'boom', seen: ['a'] });
});

test('only a path segment boundary counts as under the prefix', async () => {
  const a = app(mark('one'));
  expect((await request(a).get('/api/v1/agentx')).body.seen).toEqual(['one']);
});
