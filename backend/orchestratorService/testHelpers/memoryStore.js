// An in-memory stand-in for a mongoose model, holding real documents so
// schema validation, defaults and toJSON are the production ones. It supports
// the query shapes the orchestrator uses: equality, $lt, $in; sort, limit,
// select; findOneAndUpdate with plain fields (as $set) and $push; updateMany.
// Each write is synchronous between its check and its change, as one Mongo
// document update is atomic, so concurrent claims behave as they would on Mongo.

function valueMatches(actual, expected) {
  if (expected && typeof expected === 'object' && !(expected instanceof Date) && !Array.isArray(expected)) {
    return Object.entries(expected).every(([op, v]) => {
      if (op === '$lt') return actual != null && actual < v;
      if (op === '$in') return v.includes(actual);
      if (op === '$ne') return actual !== v;
      throw new Error(`memoryStore: unsupported operator ${op}`);
    });
  }
  if (actual instanceof Date && expected instanceof Date) return actual.getTime() === expected.getTime();
  if (expected && expected._bsontype === 'ObjectID') return String(actual) === String(expected);
  if (actual && actual._bsontype === 'ObjectID') return String(actual) === String(expected);
  return actual === expected;
}

const matches = (doc, filter) => Object.entries(filter).every(([k, v]) => valueMatches(doc.get ? doc.get(k) : doc[k], v));

function applyUpdate(doc, update) {
  for (const [k, v] of Object.entries(update)) {
    if (k === '$push') for (const [field, item] of Object.entries(v)) doc.get(field).push(item);
    else if (k === '$set') for (const [field, val] of Object.entries(v)) doc.set(field, val);
    else doc.set(k, v);
  }
}

function query(run) {
  let sortSpec = null;
  let limitN = null;
  const q = {
    sort(spec) {
      sortSpec = spec;
      return q;
    },
    limit(n) {
      limitN = n;
      return q;
    },
    select() {
      return q;
    },
    then(resolve, reject) {
      try {
        let out = run();
        if (Array.isArray(out)) {
          if (sortSpec) {
            const keys = Object.entries(sortSpec);
            out = [...out].sort((a, b) => {
              for (const [key, dir] of keys) {
                const x = a.get(key);
                const y = b.get(key);
                if (x < y) return -dir;
                if (x > y) return dir;
              }
              return 0;
            });
          }
          if (limitN != null) out = out.slice(0, limitN);
        }
        return Promise.resolve(out).then(resolve, reject);
      } catch (err) {
        return Promise.reject(err).then(resolve, reject);
      }
    }
  };
  return q;
}

function memoryStore(Model) {
  const docs = [];
  return {
    docs,
    async create(fields) {
      const doc = new Model(fields);
      await doc.validate();
      docs.push(doc);
      return doc;
    },
    find(filter = {}) {
      return query(() => docs.filter((d) => matches(d, filter)));
    },
    findOne(filter = {}) {
      return query(() => docs.find((d) => matches(d, filter)) || null);
    },
    async findOneAndUpdate(filter, update, opts = {}) {
      const doc = docs.find((d) => matches(d, filter));
      if (!doc) return null;
      const before = new Model(doc.toObject());
      applyUpdate(doc, update);
      return opts.new ? doc : before;
    },
    async updateOne(filter, update) {
      const doc = docs.find((d) => matches(d, filter));
      if (doc) applyUpdate(doc, update);
      return { nModified: doc ? 1 : 0 };
    },
    async updateMany(filter, update) {
      const hit = docs.filter((d) => matches(d, filter));
      hit.forEach((d) => applyUpdate(d, update));
      return { nModified: hit.length };
    },
    async findOneAndDelete(filter) {
      const i = docs.findIndex((d) => matches(d, filter));
      return i === -1 ? null : docs.splice(i, 1)[0];
    }
  };
}

module.exports = { memoryStore };
