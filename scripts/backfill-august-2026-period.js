// Εφάπαξ, idempotent διόρθωση του κλεισίματος που ολοκληρώθηκε στις 2/9/2026.
import { Pool, neonConfig } from '@neondatabase/serverless';
import ws from 'ws';

if (typeof WebSocket === 'undefined') neonConfig.webSocketConstructor = ws;
if (!process.env.DATABASE_URL) throw new Error('Λείπει το DATABASE_URL');

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const client = await pool.connect();

try {
  await client.query('begin');
  const settlements = await client.query(
    `update settlement set month = 8, year = 2026, updated_date = now()
     where month = 9 and year = 2026
       and "timestamp" >= '2026-09-01T00:00:00+03:00'
       and "timestamp" < '2026-10-01T00:00:00+03:00' returning id`
  );
  const botanicos = await client.query(
    `update botanicos_settlement set month = 8, year = 2026, updated_date = now()
     where month = 9 and year = 2026
       and "timestamp" >= '2026-09-01T00:00:00+03:00'
       and "timestamp" < '2026-10-01T00:00:00+03:00' returning id`
  );
  const carry = await client.query(
    `update ledger_entry set description = $1, updated_date = now()
     where description = $2 and "carryOverSettlementId" <> '' returning id`,
    ["Μεταφορά από Αύγουστος '26", "Μεταφορά από Σεπτέμβριος '26"]
  );
  await client.query('commit');
  console.log(`✓ Διορθώθηκαν ${settlements.rowCount} κλείσιμο, ${botanicos.rowCount} αρχείο Βοτανικού και ${carry.rowCount} μεταφορά.`);
} catch (error) {
  await client.query('rollback');
  console.error(`✖ ${error.message}`);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
