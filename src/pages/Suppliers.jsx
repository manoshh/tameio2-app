import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft, Camera, Check, CircleDollarSign, History, Loader2, RefreshCw,
  ScanLine, WalletCards, X,
} from 'lucide-react';
import { suppliers as suppliersApi } from '@/api/client';
import { fmt, fmtDate } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/components/ui/use-toast';

const SUPPLIER_NAMES = {
  gkelis: 'ΓΚΕΛΗΣ',
  nikolaidou: 'ΝΙΚΟΛΑΪΔΟΥ',
  flora: 'FLORA HELLAS',
};

const today = () => {
  const date = new Date();
  const offset = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 10);
};

export default function Suppliers() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const [view, setView] = useState('scan');
  const [cameraState, setCameraState] = useState('starting');
  const [processing, setProcessing] = useState(false);
  const [documents, setDocuments] = useState(null);
  const [data, setData] = useState({ suppliers: [], movements: [] });
  const [loadingData, setLoadingData] = useState(true);
  const [paymentSupplier, setPaymentSupplier] = useState(null);
  const [success, setSuccess] = useState(null);

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  const startCamera = useCallback(async () => {
    stopCamera();
    setCameraState('starting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraState('ready');
    } catch (error) {
      console.error('[camera]', error);
      setCameraState('error');
    }
  }, [stopCamera]);

  const loadData = useCallback(async () => {
    setLoadingData(true);
    try {
      setData(await suppliersApi.list());
    } catch (error) {
      toast({ title: 'Δεν φορτώθηκαν οι προμηθευτές', description: error.message, variant: 'destructive' });
    } finally {
      setLoadingData(false);
    }
  }, [toast]);

  useEffect(() => { loadData(); }, [loadData]);
  useEffect(() => {
    if (view === 'scan' && !documents) startCamera();
    else stopCamera();
    return stopCamera;
  }, [documents, startCamera, stopCamera, view]);

  const capture = async () => {
    const video = videoRef.current;
    if (!video || cameraState !== 'ready' || processing) return;
    setProcessing(true);
    try {
      const maxSide = 1800;
      const scale = Math.min(1, maxSide / Math.max(video.videoWidth, video.videoHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      // Το MediaStream δίνει το πραγματικό, μη καθρεφτισμένο καρέ. Μόνο το
      // CSS preview είναι mirrored για φυσική χρήση της μπροστινής κάμερας.
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
      const image = canvas.toDataURL('image/jpeg', 0.82);
      const result = await suppliersApi.scan(image);
      if (!result.documents.length) throw new Error('Δεν βρέθηκε παραστατικό στην εικόνα');
      setDocuments(result.documents);
    } catch (error) {
      toast({ title: 'Η σάρωση δεν ολοκληρώθηκε', description: error.message, variant: 'destructive' });
    } finally {
      setProcessing(false);
    }
  };

  const cancelReview = () => setDocuments(null);

  const saveScanned = async (editedDocuments) => {
    setProcessing(true);
    try {
      const movements = editedDocuments.map((doc) => ({
        supplierCode: doc.supplierCode,
        type: doc.documentType,
        amount: Number(doc.amount),
        documentNumber: doc.documentNumber,
        documentDate: doc.issueDate,
        reportedPreviousBalance: doc.reportedPreviousBalance === '' ? null : doc.reportedPreviousBalance,
        externalId: doc.externalId || '',
        source: 'scan',
        notes: doc.paymentMethod ? `Τρόπος πληρωμής: ${doc.paymentMethod}` : '',
      }));
      const result = await suppliersApi.recordMovements(movements);
      const last = result.results[result.results.length - 1];
      await loadData();
      setDocuments(null);
      setSuccess({
        title: result.results.length > 1 ? `${result.results.length} κινήσεις καταχωρίστηκαν` : 'Το παραστατικό καταχωρίστηκε',
        balance: last.balanceAfter,
        supplier: SUPPLIER_NAMES[last.supplier.code] || last.supplier.name,
      });
      successTone();
      window.setTimeout(() => setSuccess(null), 2600);
    } catch (error) {
      toast({
        title: error.status === 409 ? 'Διπλότυπο παραστατικό' : 'Δεν αποθηκεύτηκε',
        description: error.message,
        variant: 'destructive',
      });
    } finally {
      setProcessing(false);
    }
  };

  const savePayment = async ({ amount, notes }) => {
    try {
      const result = await suppliersApi.recordMovement({
        supplierCode: paymentSupplier.code,
        type: 'payment',
        amount,
        documentDate: today(),
        documentNumber: '',
        reportedPreviousBalance: null,
        source: 'manual',
        notes,
      });
      setPaymentSupplier(null);
      await loadData();
      setSuccess({ title: 'Η πληρωμή καταχωρίστηκε', balance: result.balanceAfter, supplier: paymentSupplier.name });
      successTone();
      window.setTimeout(() => setSuccess(null), 2600);
    } catch (error) {
      toast({ title: 'Δεν αποθηκεύτηκε η πληρωμή', description: error.message, variant: 'destructive' });
    }
  };

  return (
    <div className="min-h-[100dvh] bg-stone-950 text-white overflow-hidden">
      <header className="fixed z-30 top-0 inset-x-0 flex items-center justify-between p-4 pt-[max(1rem,env(safe-area-inset-top))] bg-gradient-to-b from-black/70 to-transparent pointer-events-none">
        <button type="button" onClick={() => navigate('/')} className="scanner-icon-button pointer-events-auto" aria-label="Πίσω στο Ταμείο">
          <ArrowLeft size={23} />
        </button>
        <div className="rounded-full bg-black/45 backdrop-blur px-1 py-1 flex pointer-events-auto">
          <button type="button" onClick={() => setView('scan')} className={`scanner-tab ${view === 'scan' ? 'scanner-tab-active' : ''}`}>
            <ScanLine size={17} /> Σάρωση
          </button>
          <button type="button" onClick={() => setView('balances')} className={`scanner-tab ${view === 'balances' ? 'scanner-tab-active' : ''}`}>
            <WalletCards size={17} /> Υπόλοιπα
          </button>
        </div>
      </header>

      {view === 'scan' ? (
        <ScannerView
          videoRef={videoRef}
          cameraState={cameraState}
          processing={processing}
          onCapture={capture}
          onRetry={startCamera}
        />
      ) : (
        <SupplierBalances data={data} loading={loadingData} onPay={setPaymentSupplier} />
      )}

      {documents && (
        <ScanReview documents={documents} busy={processing} onCancel={cancelReview} onSave={saveScanned} />
      )}
      {paymentSupplier && (
        <PaymentSheet supplier={paymentSupplier} onClose={() => setPaymentSupplier(null)} onSave={savePayment} />
      )}
      {success && <SuccessOverlay {...success} />}
    </div>
  );
}

function ScannerView({ videoRef, cameraState, processing, onCapture, onRetry }) {
  return (
    <main className="relative w-screen h-[100dvh]">
      <video ref={videoRef} playsInline muted className="absolute inset-0 w-full h-full object-cover -scale-x-100" />
      <div className="absolute inset-0 scanner-vignette pointer-events-none" />
      <div className="absolute inset-x-[8vw] top-[16vh] bottom-[21vh] scanner-frame pointer-events-none">
        <span className="scanner-corner top-0 left-0 border-t-4 border-l-4" />
        <span className="scanner-corner top-0 right-0 border-t-4 border-r-4" />
        <span className="scanner-corner bottom-0 left-0 border-b-4 border-l-4" />
        <span className="scanner-corner bottom-0 right-0 border-b-4 border-r-4" />
      </div>

      {cameraState === 'starting' && (
        <div className="absolute inset-0 grid place-items-center bg-stone-950">
          <div className="text-center text-stone-300"><Loader2 className="animate-spin mx-auto mb-3" />Άνοιγμα κάμερας…</div>
        </div>
      )}
      {cameraState === 'error' && (
        <div className="absolute inset-0 grid place-items-center bg-stone-950 px-8 text-center">
          <div>
            <Camera size={42} className="mx-auto mb-4 text-stone-500" />
            <h2 className="text-xl font-semibold mb-2">Δεν άνοιξε η κάμερα</h2>
            <p className="text-stone-400 mb-5">Επίτρεψε την πρόσβαση στην κάμερα από τις ρυθμίσεις του Safari.</p>
            <Button onClick={onRetry} className="bg-white text-stone-950 hover:bg-stone-100"><RefreshCw size={17} className="mr-2" />Δοκιμή ξανά</Button>
          </div>
        </div>
      )}

      <div className="absolute z-10 inset-x-0 bottom-0 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-16 bg-gradient-to-t from-black/80 to-transparent text-center">
        <p className="text-sm text-white/85 mb-4">Τοποθέτησε τα σύνολα του παραστατικού μέσα στο πλαίσιο</p>
        <button
          type="button"
          onClick={onCapture}
          disabled={cameraState !== 'ready' || processing}
          className="scanner-shutter disabled:opacity-50"
          aria-label="Σάρωση παραστατικού"
        >
          {processing ? <Loader2 size={32} className="animate-spin" /> : <ScanLine size={32} />}
        </button>
        {processing && <div className="mt-3 text-sm font-medium">Αναγνώριση παραστατικού…</div>}
      </div>
    </main>
  );
}

function ScanReview({ documents, busy, onCancel, onSave }) {
  const [items, setItems] = useState(() => documents.map((doc) => ({
    ...doc,
    amount: doc.amount ?? '',
    reportedPreviousBalance: doc.reportedPreviousBalance ?? '',
    issueDate: doc.issueDate || today(),
    documentNumber: doc.documentNumber || '',
  })));
  const update = (index, key, value) => setItems((current) => current.map((item, i) => i === index ? { ...item, [key]: value } : item));
  const missingFor = (doc) => {
    const missing = [];
    if (!SUPPLIER_NAMES[doc.supplierCode]) missing.push('προμηθευτής');
    if (!['invoice', 'payment'].includes(doc.documentType)) missing.push('είδος');
    if (!doc.documentNumber.trim()) missing.push('αριθμός');
    if (!doc.issueDate) missing.push('ημερομηνία');
    if (!(Number(doc.amount) > 0)) missing.push('ποσό');
    if (doc.documentType === 'invoice' && ['gkelis', 'flora'].includes(doc.supplierCode)
        && doc.reportedPreviousBalance === '') missing.push('προηγούμενο υπόλοιπο');
    return missing;
  };
  const allReady = items.every((item) => missingFor(item).length === 0);

  return (
    <div className="fixed z-40 inset-0 bg-stone-100 text-stone-900 overflow-y-auto">
      <div className="max-w-2xl mx-auto px-5 pt-[max(1.25rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))]">
        <div className="flex items-start justify-between gap-4 mb-5">
          <div>
            <div className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-sm font-medium ${allReady ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}`}>
              {allReady ? <Check size={16} /> : <RefreshCw size={15} />}
              {allReady ? 'Διαβάστηκε σωστά' : 'Χρειάζεται έλεγχος'}
            </div>
            <h1 className="text-2xl font-semibold mt-3">Επιβεβαίωση στοιχείων</h1>
            <p className="text-sm text-stone-500">Η φωτογραφία δεν θα αποθηκευτεί.</p>
          </div>
          <button type="button" onClick={onCancel} className="rounded-full p-2 bg-white border border-stone-200"><X size={21} /></button>
        </div>

        <div className="space-y-4">
          {items.map((doc, index) => {
            const missing = missingFor(doc);
            return (
              <section key={index} className="bg-white rounded-2xl border border-stone-200 p-4 shadow-sm">
                <div className="flex items-center justify-between mb-4">
                  <h2 className="font-semibold">{items.length > 1 ? `Παραστατικό ${index + 1}` : 'Παραστατικό'}</h2>
                  <span className={`text-xs rounded-full px-2.5 py-1 ${doc.documentType === 'payment' ? 'bg-sky-100 text-sky-800' : 'bg-violet-100 text-violet-800'}`}>
                    {doc.documentType === 'payment' ? 'Πληρωμή' : 'Τιμολόγιο'}
                  </span>
                </div>
                {missing.length > 0 && <p className="text-sm text-amber-700 bg-amber-50 rounded-lg px-3 py-2 mb-4">Λείπει: {missing.join(', ')}</p>}
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Προμηθευτής" wide>
                    <select className="supplier-input" value={doc.supplierCode} onChange={(e) => update(index, 'supplierCode', e.target.value)}>
                      <option value="unknown">Επίλεξε…</option>
                      {Object.entries(SUPPLIER_NAMES).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
                    </select>
                  </Field>
                  <Field label="Είδος">
                    <select className="supplier-input" value={doc.documentType} onChange={(e) => update(index, 'documentType', e.target.value)}>
                      <option value="invoice">Τιμολόγιο</option>
                      <option value="payment">Πληρωμή</option>
                    </select>
                  </Field>
                  <Field label="Ημερομηνία"><Input type="date" value={doc.issueDate} onChange={(e) => update(index, 'issueDate', e.target.value)} /></Field>
                  <Field label="Αριθμός" wide><Input value={doc.documentNumber} onChange={(e) => update(index, 'documentNumber', e.target.value)} /></Field>
                  <Field label={doc.documentType === 'payment' ? 'Ποσό πληρωμής' : 'Πληρωτέο ποσό'}>
                    <Input inputMode="decimal" type="number" step="0.01" min="0.01" value={doc.amount} onChange={(e) => update(index, 'amount', e.target.value)} />
                  </Field>
                  {doc.documentType === 'invoice' && ['gkelis', 'flora'].includes(doc.supplierCode) && (
                    <Field label="Αναγραφόμενο υπόλοιπο">
                      <Input inputMode="decimal" type="number" step="0.01" value={doc.reportedPreviousBalance} onChange={(e) => update(index, 'reportedPreviousBalance', e.target.value)} />
                    </Field>
                  )}
                </div>
                {doc.qualityIssues?.length > 0 && <p className="mt-3 text-xs text-stone-500">{doc.qualityIssues.join(' · ')}</p>}
              </section>
            );
          })}
        </div>

        <div className="flex gap-3 mt-5">
          <Button variant="outline" className="flex-1 h-12" onClick={onCancel}>Νέα λήψη</Button>
          <Button className="flex-[1.4] h-12 bg-emerald-700 hover:bg-emerald-800" disabled={!allReady || busy} onClick={() => onSave(items)}>
            {busy ? <Loader2 size={18} className="animate-spin mr-2" /> : <Check size={18} className="mr-2" />}Καταχώριση
          </Button>
        </div>
      </div>
    </div>
  );
}

function Field({ label, wide, children }) {
  return <div className={wide ? 'col-span-2' : ''}><Label className="text-xs text-stone-500 mb-1.5 block">{label}</Label>{children}</div>;
}

function SupplierBalances({ data, loading, onPay }) {
  const [selected, setSelected] = useState(null);
  const selectedSupplier = data.suppliers.find((supplier) => supplier.code === selected);
  const movements = data.movements.filter((movement) => !selected || movement.supplierCode === selected);
  return (
    <main className="min-h-[100dvh] bg-stone-100 text-stone-900 pt-24 pb-10 px-4 overflow-y-auto">
      <div className="max-w-4xl mx-auto">
        <div className="mb-5">
          <h1 className="text-2xl font-semibold">Υπόλοιπα προμηθευτών</h1>
          <p className="text-sm text-stone-500">Τιμολόγια, πληρωμές και ιστορικό</p>
        </div>
        {loading ? <div className="py-16 text-center text-stone-400">Φόρτωση…</div> : (
          <>
            <div className="grid md:grid-cols-3 gap-3 mb-6">
              {data.suppliers.map((supplier) => (
                <button key={supplier.id} type="button" onClick={() => setSelected(selected === supplier.code ? null : supplier.code)} className={`text-left rounded-2xl p-4 border bg-white shadow-sm transition ${selected === supplier.code ? 'ring-2 ring-emerald-600 border-emerald-600' : 'border-stone-200'}`}>
                  <div className="text-sm text-stone-500 truncate">{SUPPLIER_NAMES[supplier.code] || supplier.name}</div>
                  <div className="text-2xl font-semibold tabular-nums mt-1">{fmt(supplier.balance)}</div>
                  <div className="text-xs text-stone-400 mt-1">τρέχον υπόλοιπο</div>
                </button>
              ))}
            </div>
            {selectedSupplier && (
              <Button className="w-full sm:w-auto mb-5 bg-emerald-700 hover:bg-emerald-800" disabled={selectedSupplier.balance <= 0} onClick={() => onPay(selectedSupplier)}>
                <CircleDollarSign size={18} className="mr-2" />Πληρωμή / εξόφληση
              </Button>
            )}
            <section className="bg-white rounded-2xl border border-stone-200 overflow-hidden">
              <div className="px-4 py-3 border-b border-stone-100 flex items-center gap-2 font-semibold"><History size={17} />Ιστορικό κινήσεων</div>
              {movements.length === 0 ? <div className="py-12 text-center text-sm text-stone-400">Καμία κίνηση ακόμη.</div> : movements.map((movement) => (
                <div key={movement.id} className="px-4 py-3 border-b border-stone-100 last:border-0 flex items-center gap-3">
                  <div className={`w-9 h-9 rounded-full grid place-items-center shrink-0 ${movement.type === 'payment' ? 'bg-sky-100 text-sky-700' : 'bg-violet-100 text-violet-700'}`}>
                    {movement.type === 'payment' ? <CircleDollarSign size={18} /> : <WalletCards size={18} />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium truncate">{SUPPLIER_NAMES[movement.supplierCode] || movement.supplierName}</div>
                    <div className="text-xs text-stone-400 truncate">{fmtDate(movement.documentDate)}{movement.documentNumber ? ` · ${movement.documentNumber}` : ''}{movement.source === 'scan' ? ' · σάρωση' : ''}</div>
                    {movement.reconciliationDifference !== null && Math.abs(movement.reconciliationDifference) >= 0.01 && (
                      <div className="text-xs text-amber-700">Διαφορά αναγραφόμενου υπολοίπου: {fmt(movement.reconciliationDifference)}</div>
                    )}
                  </div>
                  <div className={`font-semibold tabular-nums ${movement.signedAmount < 0 ? 'text-sky-700' : 'text-stone-900'}`}>{movement.signedAmount < 0 ? '−' : '+'}{fmt(Math.abs(movement.signedAmount))}</div>
                </div>
              ))}
            </section>
          </>
        )}
      </div>
    </main>
  );
}

function PaymentSheet({ supplier, onClose, onSave }) {
  const [mode, setMode] = useState('full');
  const [custom, setCustom] = useState('');
  const [notes, setNotes] = useState('');
  const amount = mode === 'full' ? supplier.balance : Number(custom);
  const valid = amount > 0 && amount <= supplier.balance;
  return (
    <div className="fixed z-50 inset-0 bg-black/55 grid items-end sm:items-center sm:justify-center" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="bg-white text-stone-900 rounded-t-3xl sm:rounded-2xl p-5 w-full sm:max-w-md pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        <div className="flex justify-between items-start mb-5">
          <div><h2 className="text-xl font-semibold">Πληρωμή</h2><p className="text-sm text-stone-500">{SUPPLIER_NAMES[supplier.code] || supplier.name} · υπόλοιπο {fmt(supplier.balance)}</p></div>
          <button type="button" onClick={onClose} className="p-2 rounded-full bg-stone-100"><X size={19} /></button>
        </div>
        <div className="grid grid-cols-2 gap-2 mb-4">
          <button type="button" onClick={() => setMode('full')} className={`rounded-xl border p-3 text-sm font-medium ${mode === 'full' ? 'border-emerald-600 bg-emerald-50 text-emerald-800' : 'border-stone-200'}`}>Όλο το ποσό<br /><span className="text-lg tabular-nums">{fmt(supplier.balance)}</span></button>
          <button type="button" onClick={() => setMode('custom')} className={`rounded-xl border p-3 text-sm font-medium ${mode === 'custom' ? 'border-emerald-600 bg-emerald-50 text-emerald-800' : 'border-stone-200'}`}>Άλλο ποσό</button>
        </div>
        {mode === 'custom' && <Field label="Ποσό"><Input autoFocus type="number" inputMode="decimal" step="0.01" min="0.01" max={supplier.balance} value={custom} onChange={(e) => setCustom(e.target.value)} /></Field>}
        <div className="mt-4"><Field label="Σημείωση (προαιρετικά)"><Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="π.χ. τραπεζική μεταφορά" /></Field></div>
        {mode === 'custom' && Number(custom) > supplier.balance && <p className="text-sm text-rose-600 mt-2">Το ποσό δεν μπορεί να ξεπερνά το υπόλοιπο.</p>}
        <Button className="w-full h-12 mt-5 bg-emerald-700 hover:bg-emerald-800" disabled={!valid} onClick={() => onSave({ amount, notes })}>Καταχώριση πληρωμής</Button>
      </div>
    </div>
  );
}

function SuccessOverlay({ title, supplier, balance }) {
  return (
    <div className="fixed z-[60] inset-0 bg-emerald-700 text-white grid place-items-center text-center px-6">
      <div className="animate-in zoom-in duration-300">
        <div className="w-28 h-28 rounded-full bg-white text-emerald-700 grid place-items-center mx-auto mb-6 shadow-2xl"><Check size={66} strokeWidth={3} /></div>
        <h2 className="text-3xl font-semibold mb-2">{title}</h2>
        <p className="text-emerald-100 text-lg">{supplier}</p>
        <p className="text-2xl font-semibold tabular-nums mt-2">Νέο υπόλοιπο {fmt(balance)}</p>
      </div>
    </div>
  );
}

function successTone() {
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    const context = new AudioContext();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(660, context.currentTime);
    oscillator.frequency.setValueAtTime(880, context.currentTime + 0.11);
    gain.gain.setValueAtTime(0.0001, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.18, context.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.3);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 0.32);
    oscillator.addEventListener('ended', () => context.close());
  } catch {
    // Η οπτική επιβεβαίωση παραμένει διαθέσιμη αν το iOS μπλοκάρει τον ήχο.
  }
}
