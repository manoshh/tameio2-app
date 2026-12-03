import { query, transaction } from './_lib/db.js';
import { requireAuth } from './_lib/session.js';
import { HttpError } from './_lib/entities.js';

const MOVEMENT_TYPES = new Set(['invoice', 'payment', 'adjustment']);
const SOURCES = new Set(['scan', 'manual']);

const money = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

function movementRow(row) {
  if (!row) return row;
  const numeric = [
    'amount', 'signedAmount', 'reportedPreviousBalance', 'balanceBefore',
    'balanceAfter', 'reconciliationDifference',
  ];
  const out = { ...row };
  numeric.forEach((field) => {
    if (out[field] !== null && out[field] !== undefined) out[field] = Number(out[field]);
  });
  return out;
}

async function listSuppliers() {
  const { rows } = await query(`
    select s.*,
      coalesce(sum(m."signedAmount"), 0)::numeric(12,2) as balance
    from supplier s
    left join supplier_movement m on m."supplierId" = s.id
    group by s.id
    order by s.name
  `);
  const { rows: movements } = await query(`
    select m.*, s.code as "supplierCode", s.name as "supplierName"
    from supplier_movement m
    join supplier s on s.id = m."supplierId"
    order by m."documentDate" desc, m.created_date desc
    limit 500
  `);
  return {
    suppliers: rows.map((row) => ({ ...row, balance: Number(row.balance) })),
    movements: movements.map(movementRow),
  };
}

async function insertMovement(client, args) {
  const type = String(args.type || '');
  if (!MOVEMENT_TYPES.has(type)) throw new HttpError(400, 'Μη έγκυρος τύπος κίνησης');
  const source = String(args.source || 'manual');
  if (!SOURCES.has(source)) throw new HttpError(400, 'Μη έγκυρη πηγή κίνησης');
  const amount = money(args.amount);
  if (!Number.isFinite(amount) || amount <= 0) throw new HttpError(400, 'Το ποσό πρέπει να είναι μεγαλύτερο από μηδέν');
  const documentDate = String(args.documentDate || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(documentDate)) throw new HttpError(400, 'Μη έγκυρη ημερομηνία');

  const supplierResult = await client.query(
      'select * from supplier where code = $1 for update',
      [String(args.supplierCode || '')]
    );
    const supplier = supplierResult.rows[0];
    if (!supplier) throw new HttpError(404, 'Ο προμηθευτής δεν βρέθηκε');

    const balanceResult = await client.query(
      'select coalesce(sum("signedAmount"), 0)::numeric(12,2) as balance from supplier_movement where "supplierId" = $1',
      [supplier.id]
    );
    const balanceBefore = money(balanceResult.rows[0].balance);
    const signedAmount = type === 'payment' ? -amount : amount;
    const balanceAfter = money(balanceBefore + signedAmount);
    const reported = args.reportedPreviousBalance === null || args.reportedPreviousBalance === undefined || args.reportedPreviousBalance === ''
      ? null
      : money(args.reportedPreviousBalance);
    if (reported !== null && !Number.isFinite(reported)) throw new HttpError(400, 'Μη έγκυρο αναγραφόμενο υπόλοιπο');
    const difference = reported === null ? null : money(reported - balanceBefore);

  try {
      const { rows } = await client.query(`
        insert into supplier_movement (
          "supplierId", type, amount, "signedAmount", "documentNumber", "documentDate",
          "reportedPreviousBalance", "balanceBefore", "balanceAfter", "reconciliationDifference",
          "externalId", source, notes
        ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
        returning *
      `, [
        supplier.id, type, amount, signedAmount, String(args.documentNumber || '').trim(), documentDate,
        reported, balanceBefore, balanceAfter, difference, String(args.externalId || '').trim(), source,
        String(args.notes || '').trim(),
      ]);
    return { supplier, movement: movementRow(rows[0]), balanceBefore, balanceAfter, difference };
    } catch (err) {
      if (err.code === '23505') throw new HttpError(409, 'Αυτό το παραστατικό έχει ήδη καταχωριστεί');
      throw err;
  }
}

async function recordMovement(args) {
  return transaction((client) => insertMovement(client, args));
}

async function recordMovements(args) {
  if (!Array.isArray(args.movements) || !args.movements.length || args.movements.length > 3) {
    throw new HttpError(400, 'Απαιτείται μία έως τρεις κινήσεις');
  }
  return transaction(async (client) => {
    const results = [];
    for (const movement of args.movements) results.push(await insertMovement(client, movement));
    return { results };
  });
}

const OPERATIONS = {
  list: listSuppliers,
  recordMovement,
  recordMovements,
};

export default async function handler(req, res) {
  try {
    if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed');
    requireAuth(req);
    const { op, args = {} } = req.body || {};
    if (!Object.prototype.hasOwnProperty.call(OPERATIONS, op)) throw new HttpError(400, `Unknown operation: ${op}`);
    return res.status(200).json(await OPERATIONS[op](args));
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('[api/suppliers]', err);
    return res.status(status).json({ error: status >= 500 ? 'Σφάλμα διακομιστή' : err.message });
  }
}
