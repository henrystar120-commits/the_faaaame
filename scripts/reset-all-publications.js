#!/usr/bin/env node
// One-time, irreversible FAME publication reset. Run only when the owner intends to erase every post.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { Client } = require('pg');
const { list, del } = require('@vercel/blob');

(async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL manquant.');
  if (!process.env.BLOB_READ_WRITE_TOKEN) throw new Error('BLOB_READ_WRITE_TOKEN manquant : impossible de nettoyer tous les fichiers vidéo.');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise(resolve => rl.question('Cette opération supprime TOUTES les publications FAME. Tape exactement SUPPRIMER TOUTES LES PUBLICATIONS FAME : ', resolve));
  rl.close();
  if (answer.trim() !== 'SUPPRIMER TOUTES LES PUBLICATIONS FAME') {
    console.log('Annulé : aucune donnée modifiée.'); process.exit(0);
  }
  const client = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await client.connect();
  try {
    const rows = await client.query('SELECT id, author_id, caption, title, media_data, media_type, visibility, created_at FROM fame_posts ORDER BY created_at');
    const backup = path.resolve(process.cwd(), `fame-posts-backup-${new Date().toISOString().replace(/[:.]/g,'-')}.json`);
    fs.writeFileSync(backup, JSON.stringify(rows.rows, null, 2), { flag: 'wx' });
    await client.query('BEGIN');
    await client.query('DELETE FROM fame_posts'); // likes, comments and post-linked notifications cascade via FK
    await client.query('COMMIT');
    console.log(`${rows.rowCount} publication(s) retirée(s) de F&T DATABASE. Sauvegarde : ${backup}`);
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    throw e;
  } finally { await client.end(); }

  let cursor;
  let removed = 0;
  do {
    const page = await list({ prefix: 'fame/', limit: 1000, cursor });
    const urls = (page.blobs || []).map(b => b.url);
    if (urls.length) { await del(urls); removed += urls.length; }
    cursor = page.cursor;
  } while (cursor);
  console.log(`${removed} fichier(s) supprimé(s) du stockage Blob.`);
  console.log('Réinitialisation terminée. Les comptes utilisateurs sont conservés.');
})().catch(err => { console.error('ÉCHEC RESET FAME:', err.message || err); process.exit(1); });
