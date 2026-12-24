// An in-memory stand-in for a mongoose model, holding real documents so
// schema validation, defaults and toJSON are the production ones. It supports
// the query shapes the orchestrator uses: equality, $lt, $in, $ne, $exists, and on
// arrays $not/$elemMatch/$nin; sort, limit, select; findOneAndUpdate with
// plain fields (as $set), $push and a sort option; updateMany.
// Each write is synchronous between its check and its change, as one Mongo
// document update is atomic, so concurrent claims behave as they would on Mongo.
// Unique indexes are declared to the store, memoryStore(Model, { unique: [[...fields]] }),
// and a colliding create rejects with code 11000, as Mongo does.
// A scalar compared with an array field matches when the array contains it.
// Shared by orchestratorService, automationService and objectRepo unit tests.

function valueMatches(actual, expected) {
  if ((expected && expected._bsontype) || (actual && actual._bsontype)) return String(actual) === String(expected);
  if (expected && typeof expected === 'object' && !(expected instanceof Date) && !Array.isArray(expected)) {
    return Object.entries(expected).every(([op, v]) => {
      if (op === '$lt') return actual != null && actual < v;
      if (op === '$in') return v.includes(actual);
      if (op === '$ne') return actual !== v;
      if (op === '$exists') return (actual !== undefined) === Boolean(v);
      if (op === '$nin') return !v.includes(actual);
      if (op === '$not') return !valueMatches(actual, v);
      if (op === '$elemMatch') return Array.isArray(actual) && actual.some((el) => valueMatches(el, v));
      throw new Error(`memoryStore: unsupported operator ${op}`);
    });
  }
  if (Array.isArray(actual) && !Array.isArray(expected)) return actual.some((el) => valueMatches(el, expected));
  if (actual instanceof Date && expected instanceof Date) return actual.getTime() === expected.getTime();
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

function query(run, { single = false } = {}) {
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
          if (single) out = out[0] || null;
        }
        return Promise.resolve(out).then(resolve, reject);
      } catch (err) {
        return Promise.reject(err).then(resolve, reject);
      }
    }
  };
  return q;
}

function duplicateKeyError(fields) {
  const err = new Error(`E11000 duplicate key error (${fields.join(', ')})`);
  err.code = 11000;
  return err;
}

function memoryStore(Model, { unique = [] } = {}) {
  const docs = [];
  return {
    docs,
    async create(fields) {
      const doc = new Model(fields);
      await doc.validate();
      // Checked and pushed with no await between, so racing creates cannot both pass.
      for (const keys of unique) {
        if (docs.some((d) => keys.every((k) => String(d.get(k)) === String(doc.get(k))))) throw duplicateKeyError(keys);
      }
      docs.push(doc);
      return doc;
    },
    async countDocuments(filter = {}) {
      return docs.filter((d) => matches(d, filter)).length;
    },
    async deleteOne(filter) {
      const i = docs.findIndex((d) => matches(d, filter));
      if (i !== -1) docs.splice(i, 1);
      return { deletedCount: i === -1 ? 0 : 1 };
    },
    find(filter = {}) {
      return query(() => docs.filter((d) => matches(d, filter)));
    },
    findOne(filter = {}) {
      return query(() => docs.filter((d) => matches(d, filter)), { single: true });
    },
    async findOneAndUpdate(filter, update, opts = {}) {
      let pool = docs;
      if (opts.sort) {
        const keys = Object.entries(opts.sort);
        pool = [...docs].sort((a, b) => {
          for (const [key, dir] of keys) {
            if (a.get(key) < b.get(key)) return -dir;
            if (a.get(key) > b.get(key)) return dir;
          }
          return 0;
        });
      }
      const doc = pool.find((d) => matches(d, filter));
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
