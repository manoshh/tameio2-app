-- Κοινό Ταμείο — Neon Postgres schema
-- Εκτελείται με: npm run db:migrate

create extension if not exists pgcrypto;

-- Ρυθμίσεις πρόσβασης (ένας κοινός κωδικός για την εφαρμογή).
-- Ο κωδικός αποθηκεύεται ΜΟΝΟ ως bcrypt hash — ποτέ σε plaintext.
create table if not exists app_config (
  id            uuid primary key default gen_random_uuid(),
  "passwordHash" text not null,
  "recoveryEmail" text,
  initialized   boolean not null default false,
  created_date  timestamptz not null default now(),
  updated_date  timestamptz not null default now()
);

-- Σύνδεσμοι επαναφοράς κωδικού.
-- Αποθηκεύεται μόνο το hash του token: αν διαρρεύσει η βάση, τα ενεργά tokens
-- δεν είναι εξαργυρώσιμα — ίδια λογική με τον κωδικό.
create table if not exists password_reset (
  id          uuid primary key default gen_random_uuid(),
  "tokenHash" text not null unique,
  "expiresAt" timestamptz not null,
  "usedAt"    timestamptz,
  created_date timestamptz not null default now()
);

create index if not exists password_reset_expires_idx on password_reset ("expiresAt");

-- Μετρητής αποτυχημένων προσπαθειών σύνδεσης, για rate limiting.
-- key = η IP του επισκέπτη, ή '__global__' για το καθολικό δίχτυ ασφαλείας.
create table if not exists login_attempt (
  key              text primary key,
  "failedAttempts" integer not null default 0,
  "lockedUntil"    timestamptz,
  updated_date     timestamptz not null default now()
);

create index if not exists login_attempt_updated_idx on login_attempt (updated_date);

-- Κοινό πρόχειρο μηνιαίου κλεισίματος. Μία μόνο γραμμή, ώστε κινητό και
-- υπολογιστής να συνεχίζουν την ίδια διαδικασία.
create table if not exists close_draft (
  key          text primary key check (key = 'current'),
  state        jsonb not null,
  revision     bigint not null default 1,
  updated_date timestamptz not null default now()
);

-- Ρυθμίσεις της εφαρμογής. Μία γραμμή.
--
-- Κρατάει ΜΟΝΟ πραγματικές ρυθμίσεις. Τα υπόλοιπα (τι χρωστάει ο καθένας, τι ο
-- Βοτανικός) ΔΕΝ αποθηκεύονται: προκύπτουν πάντα από το άθροισμα των ενεργών
-- εγγραφών (`sumActive`). Μία αλήθεια, καμία πιθανότητα διαφωνίας.
create table if not exists settings (
  id                 uuid primary key default gen_random_uuid(),
  "targetReserve"    numeric(12,2) not null default 0,
  created_date       timestamptz not null default now(),
  updated_date       timestamptz not null default now()
);

-- Καθαρισμός βάσεων που φτιάχτηκαν πριν την αφαίρεση. Οι στήλες γράφονταν σε
-- κάθε εγγραφή αλλά δεν τις διάβαζε ποτέ κανείς — ούτε το UI, ούτε ο server.
alter table settings drop column if exists "manosOwed";
alter table settings drop column if exists "eiriniOwed";
alter table settings drop column if exists "botanicosBalance";

create table if not exists settlement (
  id                      uuid primary key default gen_random_uuid(),
  "operationId"           text unique,
  "closeDetails"          jsonb not null default '{}'::jsonb,
  month                   integer not null check (month between 1 and 12),
  year                    integer not null,
  "enteredBalance"        numeric(12,2) not null default 0,
  "targetReserve"         numeric(12,2) not null default 0,
  "refillAmount"          numeric(12,2) not null default 0,
  "shareEach"             numeric(12,2) not null default 0,
  "manosOwedBefore"       numeric(12,2) not null default 0,
  "manosOwedAfter"        numeric(12,2) not null default 0,
  "manosOffset"           numeric(12,2) not null default 0,
  "manosContribution"     numeric(12,2) not null default 0,
  "eiriniOwedBefore"      numeric(12,2) not null default 0,
  "eiriniOwedAfter"       numeric(12,2) not null default 0,
  "eiriniOffset"          numeric(12,2) not null default 0,
  "eiriniContribution"    numeric(12,2) not null default 0,
  "botanicosBalanceBefore" numeric(12,2) not null default 0,
  "timestamp"             timestamptz not null default now(),
  created_date            timestamptz not null default now(),
  updated_date            timestamptz not null default now()
);

create table if not exists botanicos_settlement (
  id              uuid primary key default gen_random_uuid(),
  month           integer not null check (month between 1 and 12),
  year            integer not null,
  "balanceBefore" numeric(12,2) not null default 0,
  "timestamp"     timestamptz not null default now(),
  created_date    timestamptz not null default now(),
  updated_date    timestamptz not null default now()
);

-- Εγγραφές ταμείου. settlementId = '' σημαίνει "ενεργή" (μη διακανονισμένη) εγγραφή.
create table if not exists ledger_entry (
  id                      uuid primary key default gen_random_uuid(),
  module                  text not null check (module in ('person', 'botanicos')),
  person                  text check (person in ('manos', 'eirini')),
  amount                  numeric(12,2) not null,
  description             text not null default '',
  "date"                  date not null,
  "settlementId"          text not null default '',
  "carryOverSettlementId" text not null default '',
  "transferId"            text not null default '',
  created_date            timestamptz not null default now(),
  updated_date            timestamptz not null default now(),
  -- εγγραφή τύπου 'person' πρέπει να έχει πρόσωπο, 'botanicos' όχι
  constraint person_required_for_person_module
    check ((module = 'person' and person is not null) or (module = 'botanicos'))
);

-- Σύνδεση των δύο εγγραφών που δημιουργούνται για αλισβερίσι προσώπου ↔ Βοτανικού.
-- Κενό στις συνηθισμένες εγγραφές, κοινό UUID στις δύο πλευρές της μεταφοράς.
alter table ledger_entry add column if not exists "transferId" text not null default '';

create index if not exists ledger_entry_module_idx        on ledger_entry (module);
create index if not exists ledger_entry_settlement_idx    on ledger_entry ("settlementId");
create index if not exists ledger_entry_transfer_idx      on ledger_entry ("transferId") where "transferId" <> '';
create index if not exists ledger_entry_carryover_idx     on ledger_entry ("carryOverSettlementId");
create index if not exists ledger_entry_date_idx          on ledger_entry ("date" desc);
create index if not exists settlement_timestamp_idx       on settlement ("timestamp" desc);
create index if not exists botanicos_settlement_ts_idx    on botanicos_settlement ("timestamp" desc);

-- Προμηθευτές και καρτέλα κινήσεων. Το υπόλοιπο δεν αποθηκεύεται: προκύπτει
-- πάντα από το άθροισμα των κινήσεων, όπως και τα υπόλοιπα του κοινού ταμείου.
create table if not exists supplier (
  id                         uuid primary key default gen_random_uuid(),
  code                       text not null unique,
  name                       text not null,
  vat                        text,
  "expectsPrintedBalance"   boolean not null default false,
  created_date               timestamptz not null default now(),
  updated_date               timestamptz not null default now()
);

create unique index if not exists supplier_vat_unique_idx
  on supplier (vat) where vat is not null and vat <> '';

create table if not exists supplier_movement (
  id                         uuid primary key default gen_random_uuid(),
  "supplierId"               uuid not null references supplier(id),
  type                       text not null check (type in ('invoice', 'payment', 'adjustment')),
  amount                     numeric(12,2) not null check (amount > 0),
  "signedAmount"             numeric(12,2) not null,
  "documentNumber"           text not null default '',
  "documentDate"             date not null,
  "reportedPreviousBalance" numeric(12,2),
  "balanceBefore"            numeric(12,2) not null,
  "balanceAfter"             numeric(12,2) not null,
  "reconciliationDifference" numeric(12,2),
  "externalId"               text not null default '',
  source                     text not null check (source in ('scan', 'manual')),
  notes                      text not null default '',
  created_date               timestamptz not null default now(),
  updated_date               timestamptz not null default now()
);

create index if not exists supplier_movement_supplier_idx
  on supplier_movement ("supplierId", "documentDate" desc, created_date desc);
create unique index if not exists supplier_movement_document_unique_idx
  on supplier_movement ("supplierId", type, "documentNumber")
  where "documentNumber" <> '';
create unique index if not exists supplier_movement_external_unique_idx
  on supplier_movement ("externalId") where "externalId" <> '';

insert into supplier (code, name, vat, "expectsPrintedBalance") values
  ('gkelis', 'ΓΚΕΛΗΣ Δ. ΓΕΩΡΓΙΟΣ & ΣΙΑ Ο.Ε.', '999976771', true),
  ('nikolaidou', 'ΝΙΚΟΛΑΪΔΟΥ ΒΑΣΙΛΙΚΗ', '146493751', false),
  ('flora', 'FLORA HELLAS', '997972832', true)
on conflict (code) do update set
  name = excluded.name,
  vat = excluded.vat,
  "expectsPrintedBalance" = excluded."expectsPrintedBalance",
  updated_date = now();
