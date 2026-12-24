// The shared in-memory store refuses a second document with the same unique
// key, as Mongo's unique index does (code 11000). Saving a test version
// relies on that being the final guard against two saves racing.

const mongoose = require('mongoose');
const { memoryStore } = require('../../../shared/test-utils/memoryStore');

const Thing = mongoose.model('MemoryStoreThing', new mongoose.Schema({ projectId: Number, key: String, version: Number }));

test('a second create with the same unique key rejects with code 11000', async () => {
  const store = memoryStore(Thing, { unique: [['projectId', 'key', 'version']] });
  await store.create({ projectId: 1, key: 'TC-1', version: 1 });
  await expect(store.create({ projectId: 1, key: 'TC-1', version: 1 })).rejects.toMatchObject({ code: 11000 });
  expect(store.docs).toHaveLength(1);
});

test('documents differing in any unique field are both kept', async () => {
  const store = memoryStore(Thing, { unique: [['projectId', 'key', 'version']] });
  await store.create({ projectId: 1, key: 'TC-1', version: 1 });
  await store.create({ projectId: 1, key: 'TC-1', version: 2 });
  await store.create({ projectId: 2, key: 'TC-1', version: 1 });
  expect(store.docs).toHaveLength(3);
});

test('racing creates of one key: exactly one wins', async () => {
  const store = memoryStore(Thing, { unique: [['projectId', 'key', 'version']] });
  const results = await Promise.allSettled([1, 2, 3].map(() => store.create({ projectId: 1, key: 'TC-1', version: 1 })));
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
});

test('deleteOne and countDocuments', async () => {
  const store = memoryStore(Thing);
  await store.create({ projectId: 1, key: 'a' });
  await store.create({ projectId: 1, key: 'b' });
  expect(await store.countDocuments({ projectId: 1 })).toBe(2);
  expect(await store.deleteOne({ key: 'a' })).toEqual({ deletedCount: 1 });
  expect(await store.countDocuments({ projectId: 1 })).toBe(1);
});

test('findOne honours sort, as Mongo does: the latest version first', async () => {
  const store = memoryStore(Thing);
  await store.create({ projectId: 1, key: 'TC-1', version: 1 });
  await store.create({ projectId: 1, key: 'TC-1', version: 3 });
  await store.create({ projectId: 1, key: 'TC-1', version: 2 });
  expect((await store.findOne({ key: 'TC-1' }).sort({ version: -1 })).version).toBe(3);
  expect(await store.findOne({ key: 'nope' }).sort({ version: -1 })).toBeNull();
});

test('$exists matches on whether a field is set', async () => {
  const store = memoryStore(Thing);
  await store.create({ projectId: 1, key: 'TC-1' });
  await store.create({ projectId: 1 });
  expect((await store.find({ key: { $exists: true } })).map((d) => d.key)).toEqual(['TC-1']);
  expect(await store.find({ key: { $exists: false } })).toHaveLength(1);
});
