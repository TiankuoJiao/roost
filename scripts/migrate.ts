import { getStore } from '../lib/store';
const store=await getStore();
try {
  const version=await store.query<{version:number}>('SELECT version FROM roost_schema_version ORDER BY version DESC LIMIT 1');
  console.log(`Roost database ready; schema ${version.rows[0]?.version ?? 'unknown'}, backend ${store.database.dialect}`);
} finally { await store.close(); }
