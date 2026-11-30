import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';

export function openDatabase(path = ':memory:') {
  const raw = new DatabaseSync(path);
  raw.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS local_migrations (name TEXT PRIMARY KEY);
  `);
  const directory = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(directory).filter(name => name.endsWith('.sql')).sort()) {
    if (raw.prepare('SELECT 1 FROM local_migrations WHERE name = ?').get(file)) continue;
    raw.exec('BEGIN IMMEDIATE');
    try {
      raw.exec(readFileSync(new URL(file, directory), 'utf8'));
      raw.prepare('INSERT INTO local_migrations (name) VALUES (?)').run(file);
      raw.exec('COMMIT');
    } catch (error) {
      raw.exec('ROLLBACK');
      throw error;
    }
  }
  return {
    raw,
    binding: {
      prepare(sql) {
        const prepared = raw.prepare(sql);
        return {
          bind(...values) {
            return {
              first() { return prepared.get(...values) ?? null; },
              run() { return { meta: prepared.run(...values) }; },
              all() { return { results: prepared.all(...values) }; }
            };
          }
        };
      },
      batch(queries) {
        raw.exec('BEGIN IMMEDIATE');
        try {
          const results = queries.map(query => query.all());
          raw.exec('COMMIT');
          return results;
        } catch (error) {
          raw.exec('ROLLBACK');
          throw error;
        }
      }
    }
  };
}

export function localRateLimiter(limit) {
  const counts = new Map();
  return {
    async limit({ key }) {
      const minute = Math.floor(Date.now() / 60000);
      const count = counts.get(key);
      if (count?.minute === minute) {
        count.requests += 1;
        return { success: count.requests <= limit };
      }
      counts.set(key, { minute, requests: 1 });
      return { success: true };
    }
  };
}
