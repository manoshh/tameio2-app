import { requireAuth } from './_lib/session.js';
import { HttpError } from './_lib/entities.js';

export const config = { api: { bodyParser: { sizeLimit: '4mb' } } };

const documentSchema = {
  type: 'object',
  additionalProperties: false,
  required: [
    'documentType', 'supplierCode', 'supplierName', 'supplierVat', 'documentNumber',
    'issueDate', 'amount', 'reportedPreviousBalance', 'externalId', 'paymentMethod', 'qualityIssues',
  ],
  properties: {
    documentType: { type: 'string', enum: ['invoice', 'payment', 'unknown'] },
    supplierCode: { type: 'string', enum: ['gkelis', 'nikolaidou', 'flora', 'unknown'] },
    supplierName: { type: ['string', 'null'] },
    supplierVat: { type: ['string', 'null'] },
    documentNumber: { type: ['string', 'null'] },
    issueDate: { type: ['string', 'null'], description: 'Ημερομηνία YYYY-MM-DD' },
    amount: { type: ['number', 'null'], description: 'Πληρωτέο ποσό τιμολογίου ή ποσό απόδειξης είσπραξης' },
    reportedPreviousBalance: { type: ['number', 'null'] },
    externalId: { type: ['string', 'null'], description: 'UID, MARK ή μοναδικός κωδικός QR' },
    paymentMethod: { type: ['string', 'null'] },
    qualityIssues: { type: 'array', items: { type: 'string' } },
  },
};

const scanSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['documents'],
  properties: {
    documents: { type: 'array', minItems: 0, maxItems: 3, items: documentSchema },
  },
};

const instructions = `Διαβάζεις ελληνικά τιμολόγια προμηθευτών ανθοπωλείου και αποδείξεις είσπραξης.
Επέστρεψε μόνο όσα φαίνονται καθαρά. Ποτέ μην εφευρίσκεις τιμή: χρησιμοποίησε null και εξήγησε το πρόβλημα στο qualityIssues.

Γνωστοί προμηθευτές:
- gkelis: ΓΚΕΛΗΣ Δ. ΓΕΩΡΓΙΟΣ & ΣΙΑ Ο.Ε., ΑΦΜ 999976771. Για invoice, reportedPreviousBalance είναι το προηγούμενο υπόλοιπο πριν από το νέο τιμολόγιο (όχι το νέο υπόλοιπο).
- nikolaidou: ΝΙΚΟΛΑΪΔΟΥ ΒΑΣΙΛΙΚΗ, ΑΦΜ 146493751. Συνήθως δεν αναγράφει προηγούμενο υπόλοιπο, άρα reportedPreviousBalance=null.
- flora: FLORA HELLAS / ΧΑΤΖΗΓΕΩΡΓΙΑΔΗΣ Γ.-ΤΣΑΒΔΑΡΙΔΗΣ Κ. ΟΕ, ΑΦΜ 997972832. Στο invoice το πεδίο «Υπόλοιπο» είναι το προηγούμενο υπόλοιπο πριν προστεθεί το «Πληρωτέο ποσό».

Για invoice, amount είναι αποκλειστικά το τελικό «ΣΥΝΟΛΟ» ή «Πληρωτέο ποσό», όχι καθαρή αξία ή ΦΠΑ.
Για «Απόδειξη είσπραξης», documentType=payment και amount είναι το ποσό που πληρώθηκε.
Αν η εικόνα περιέχει τιμολόγιο και απόδειξη είσπραξης, επέστρεψε δύο documents.
Το ότι ένα τιμολόγιο γράφει «Μετρητά» δεν το μετατρέπει σε payment.
Για documentNumber κράτησε σειρά και αριθμό όπως τυπώνονται. Για externalId προτίμησε UID/MARK· μην αντιγράψεις ολόκληρο αβέβαιο QR.
Η εικόνα μπορεί να προέρχεται από μπροστινή κάμερα αλλά έχει ήδη διορθωθεί ώστε το κείμενο να μην είναι καθρεφτισμένο.`;

function validateDataUrl(image) {
  return typeof image === 'string'
    && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(image)
    && image.length <= 4_000_000;
}

function readiness(document) {
  const missing = [];
  if (document.supplierCode === 'unknown') missing.push('προμηθευτής');
  if (document.documentType === 'unknown') missing.push('είδος παραστατικού');
  if (!document.issueDate) missing.push('ημερομηνία');
  if (!(Number(document.amount) > 0)) missing.push('ποσό');
  if (!document.documentNumber) missing.push('αριθμός παραστατικού');
  if (document.documentType === 'invoice'
      && ['gkelis', 'flora'].includes(document.supplierCode)
      && document.reportedPreviousBalance === null) missing.push('προηγούμενο υπόλοιπο');
  return { ...document, ready: missing.length === 0, missing };
}

export default async function handler(req, res) {
  try {
    if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed');
    requireAuth(req);
    if (!process.env.OPENAI_API_KEY) throw new HttpError(503, 'Δεν έχει ρυθμιστεί το OPENAI_API_KEY');
    const image = req.body?.image;
    if (!validateDataUrl(image)) throw new HttpError(400, 'Η εικόνα είναι άκυρη ή πολύ μεγάλη');

    const response = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      },
      body: JSON.stringify({
        model: process.env.OPENAI_INVOICE_MODEL || 'gpt-6.2-astra',
        store: false,
        instructions,
        input: [{
          role: 'user',
          content: [
            { type: 'input_text', text: 'Ανάγνωσε το παραστατικό της εικόνας.' },
            { type: 'input_image', image_url: image, detail: 'high' },
          ],
        }],
        text: {
          format: {
            type: 'json_schema',
            name: 'supplier_documents',
            strict: true,
            schema: scanSchema,
          },
        },
      }),
    });
    const payload = await response.json();
    if (!response.ok) {
      console.error('[api/invoice-scan]', response.status, payload?.error?.message);
      throw new HttpError(502, 'Η αναγνώριση του παραστατικού απέτυχε');
    }
    const outputText = payload.output
      ?.flatMap((item) => item.content || [])
      .find((item) => item.type === 'output_text')?.text;
    if (!outputText) throw new HttpError(422, 'Δεν αναγνωρίστηκε παραστατικό');
    const parsed = JSON.parse(outputText);
    const documents = (parsed.documents || []).map(readiness);
    return res.status(200).json({ documents });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500 && status !== 503) console.error('[api/invoice-scan]', err);
    return res.status(status).json({ error: status >= 500 && status !== 503 ? 'Σφάλμα διακομιστή' : err.message });
  }
}
