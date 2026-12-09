create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  username text,
  full_name text not null default '',
  role text not null default 'viewer' check (role in ('admin', 'cashier', 'viewer')),
  is_active boolean not null default false,
  created_at timestamptz not null default now(),
  constraint profiles_username_shape_check check (username is null or username ~ '^[a-z0-9._-]{3,32}$')
);

alter table public.profiles add column if not exists username text;
alter table public.profiles drop constraint if exists profiles_username_shape_check;
alter table public.profiles add constraint profiles_username_shape_check
  check (username is null or username ~ '^[a-z0-9._-]{3,32}$');
create unique index if not exists profiles_username_unique_idx
  on public.profiles (lower(username)) where username is not null;

create table if not exists public.app_settings (
  id smallint primary key default 1 check (id = 1),
  decimals_enabled boolean not null default false,
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now()
);

insert into public.app_settings (id, decimals_enabled)
values (1, false)
on conflict (id) do nothing;

create table if not exists public.cash_accounts (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 80),
  initial_balance numeric(18,2) not null default 0 check (initial_balance >= 0),
  is_active boolean not null default true,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);

create table if not exists public.categories (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 80),
  kind text not null check (kind in ('income', 'expense')),
  is_active boolean not null default true,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  unique (kind, name)
);

create table if not exists public.cash_transactions (
  id uuid primary key default gen_random_uuid(),
  cash_id uuid not null references public.cash_accounts(id),
  category_id uuid references public.categories(id) on delete set null,
  kind text not null check (kind in ('income', 'expense', 'transfer_in', 'transfer_out')),
  transfer_id uuid,
  amount numeric(18,2) not null check (amount > 0),
  occurred_at timestamptz not null default now(),
  note text check (length(note) <= 500),
  created_by uuid not null references auth.users(id),
  updated_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  voided_at timestamptz,
  voided_by uuid references auth.users(id),
  constraint transaction_shape check (
    (kind in ('income', 'expense') and category_id is not null and transfer_id is null)
    or (kind in ('transfer_in', 'transfer_out') and category_id is null and transfer_id is not null)
  )
);

create table if not exists public.debts (
  id uuid primary key default gen_random_uuid(),
  direction text not null check (direction in ('receivable', 'payable')),
  person_name text not null check (length(trim(person_name)) between 1 and 120),
  principal numeric(18,2) not null check (principal > 0),
  cash_id uuid references public.cash_accounts(id),
  category_id uuid references public.categories(id),
  transaction_id uuid unique references public.cash_transactions(id),
  occurred_at timestamptz not null default now(),
  note text check (length(note) <= 500),
  created_by uuid not null references auth.users(id),
  created_by_name text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.debt_payments (
  id uuid primary key default gen_random_uuid(),
  debt_id uuid not null references public.debts(id),
  cash_id uuid references public.cash_accounts(id),
  category_id uuid references public.categories(id),
  amount numeric(18,2) not null check (amount > 0),
  transaction_id uuid unique references public.cash_transactions(id),
  occurred_at timestamptz not null default now(),
  note text check (length(note) <= 500),
  created_by uuid not null references auth.users(id),
  created_by_name text not null,
  created_at timestamptz not null default now()
);

alter table public.debts alter column cash_id drop not null;
alter table public.debts alter column category_id drop not null;
alter table public.debts alter column transaction_id drop not null;
alter table public.debts drop constraint if exists debts_cash_link_shape_check;
alter table public.debts add constraint debts_cash_link_shape_check check (
  (cash_id is null and category_id is null and transaction_id is null)
  or (cash_id is not null and category_id is not null and transaction_id is not null)
);

alter table public.debt_payments alter column cash_id drop not null;
alter table public.debt_payments alter column category_id drop not null;
alter table public.debt_payments alter column transaction_id drop not null;
alter table public.debt_payments drop constraint if exists debt_payments_cash_link_shape_check;
alter table public.debt_payments add constraint debt_payments_cash_link_shape_check check (
  (cash_id is null and category_id is null and transaction_id is null)
  or (cash_id is not null and category_id is not null and transaction_id is not null)
);

create table if not exists public.cash_import_batches (
  id uuid primary key default gen_random_uuid(),
  cash_id uuid not null references public.cash_accounts(id),
  transfer_cash_id uuid references public.cash_accounts(id),
  source_hash text not null check (source_hash ~ '^[a-f0-9]{64}$'),
  source_name text not null check (length(source_name) between 1 and 255),
  sheet_name text not null check (length(sheet_name) between 1 and 80),
  imported_rows integer not null check (imported_rows > 0),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  unique (cash_id, source_hash)
);

alter table public.cash_import_batches
  add column if not exists transfer_cash_id uuid references public.cash_accounts(id);

create table if not exists public.cash_import_transfer_links (
  batch_id uuid not null references public.cash_import_batches(id) on delete cascade,
  transfer_id uuid not null unique,
  matched_by_batch_id uuid references public.cash_import_batches(id),
  matched_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (batch_id, transfer_id),
  check ((matched_by_batch_id is null) = (matched_at is null))
);

create index if not exists cash_transactions_occurred_at_idx on public.cash_transactions (occurred_at desc);
create index if not exists cash_transactions_cash_id_idx on public.cash_transactions (cash_id);
create index if not exists cash_transactions_category_id_idx on public.cash_transactions (category_id);
create index if not exists cash_transactions_transfer_id_idx on public.cash_transactions (transfer_id);
create index if not exists debts_created_at_idx on public.debts (created_at desc);
create index if not exists debt_payments_debt_id_idx on public.debt_payments (debt_id);
create index if not exists debt_payments_occurred_at_idx on public.debt_payments (occurred_at desc);
create index if not exists cash_import_batches_created_at_idx on public.cash_import_batches (created_at desc);
create index if not exists cash_import_transfer_links_match_idx
  on public.cash_import_transfer_links (matched_by_batch_id, created_at);

create or replace function public.current_app_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select role from public.profiles where id = auth.uid() and is_active
$$;

create or replace function public.is_cash_member()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.profiles where id = auth.uid() and is_active)
$$;

create or replace function public.can_write_cash()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.current_app_role() in ('admin', 'cashier')
$$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, username, full_name)
  values (
    new.id,
    case when new.raw_user_meta_data->>'managed_username' = 'true' then null else new.email end,
    nullif(new.raw_user_meta_data->>'username', ''),
    coalesce(new.raw_user_meta_data->>'full_name', '')
  )
  on conflict (id) do update set
    email = excluded.email,
    username = coalesce(profiles.username, excluded.username);
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

create or replace function public.validate_cash_transaction()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  expected_kind text;
  cash_is_active boolean;
begin
  if tg_op = 'UPDATE'
     and new.voided_at is distinct from old.voided_at
     and new.cash_id is not distinct from old.cash_id
     and new.category_id is not distinct from old.category_id
     and new.kind = old.kind
     and new.transfer_id is not distinct from old.transfer_id
     and new.amount = old.amount
     and new.occurred_at = old.occurred_at
     and new.note is not distinct from old.note then
    new.updated_at = now();
    return new;
  end if;

  if tg_op = 'UPDATE'
     and current_setting('nalis.category_reassignment', true) = 'on'
     and new.category_id is distinct from old.category_id
     and new.cash_id is not distinct from old.cash_id
     and new.kind = old.kind
     and new.transfer_id is not distinct from old.transfer_id
     and new.amount = old.amount
     and new.occurred_at = old.occurred_at
     and new.note is not distinct from old.note
     and new.voided_at is not distinct from old.voided_at then
    select kind into expected_kind
    from public.categories
    where id = new.category_id and is_active;
    if not found or expected_kind <> new.kind then
      raise exception 'Kategori aktif harus sesuai dengan jenis transaksi.';
    end if;
    new.updated_at = now();
    return new;
  end if;

  select is_active into cash_is_active from public.cash_accounts where id = new.cash_id;
  if not found then
    raise exception 'Kas tidak ditemukan.';
  end if;
  if not cash_is_active then
    raise exception 'Kas yang diarsipkan tidak dapat digunakan untuk transaksi.';
  end if;

  if new.kind in ('income', 'expense') then
    select kind into expected_kind from public.categories where id = new.category_id and is_active;
    if not found or expected_kind <> new.kind then
      raise exception 'Kategori aktif harus sesuai dengan jenis transaksi.';
    end if;
  end if;
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists validate_cash_transaction_trigger on public.cash_transactions;
create trigger validate_cash_transaction_trigger
  before insert or update on public.cash_transactions
  for each row execute procedure public.validate_cash_transaction();

create or replace function public.set_profile_role(target_user_id uuid, new_role text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.current_app_role() is distinct from 'admin' then
    raise exception 'Hanya admin yang dapat mengubah peran pengguna.';
  end if;
  if new_role not in ('admin', 'cashier', 'viewer') then
    raise exception 'Peran tidak valid.';
  end if;
  if target_user_id = auth.uid()
     and new_role <> 'admin'
     and (select count(*) from public.profiles where role = 'admin' and is_active) <= 1 then
    raise exception 'Tidak dapat menurunkan peran admin terakhir.';
  end if;
  update public.profiles set role = new_role, is_active = true where id = target_user_id;
  if not found then
    raise exception 'Pengguna tidak ditemukan.';
  end if;
end;
$$;

create or replace function public.create_transfer(
  source_cash_id uuid,
  destination_cash_id uuid,
  transfer_amount numeric,
  transfer_occurred_at timestamptz,
  transfer_note text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  new_transfer_id uuid := gen_random_uuid();
begin
  if not coalesce(public.can_write_cash(), false) then
    raise exception 'Akun ini tidak memiliki izin mencatat transaksi.';
  end if;
  if source_cash_id = destination_cash_id then
    raise exception 'Kas asal dan tujuan harus berbeda.';
  end if;
  if transfer_amount is null or transfer_amount <= 0 then
    raise exception 'Jumlah transfer harus lebih besar dari nol.';
  end if;
  if transfer_note is not null and length(transfer_note) > 500 then
    raise exception 'Catatan maksimal 500 karakter.';
  end if;
  if not exists (select 1 from public.cash_accounts where id = source_cash_id and is_active)
     or not exists (select 1 from public.cash_accounts where id = destination_cash_id and is_active) then
    raise exception 'Kas asal dan tujuan harus aktif.';
  end if;

  insert into public.cash_transactions
    (cash_id, kind, transfer_id, amount, occurred_at, note, created_by)
  values
    (source_cash_id, 'transfer_out', new_transfer_id, transfer_amount, transfer_occurred_at, transfer_note, auth.uid()),
    (destination_cash_id, 'transfer_in', new_transfer_id, transfer_amount, transfer_occurred_at, transfer_note, auth.uid());
  return new_transfer_id;
end;
$$;

create or replace function public.create_debt(
  p_direction text,
  p_person_name text,
  p_amount numeric,
  p_cash_id uuid,
  p_category_id uuid,
  p_occurred_at timestamptz,
  p_note text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  transaction_kind text;
  category_kind text;
  creator_name text;
  transaction_note text;
  new_transaction_id uuid;
  new_debt_id uuid := gen_random_uuid();
begin
  if not coalesce(public.can_write_cash(), false) then
    raise exception 'Akun ini tidak memiliki izin mencatat utang/piutang.';
  end if;
  if p_direction is null or p_direction not in ('receivable', 'payable') then
    raise exception 'Jenis utang/piutang tidak valid.';
  end if;
  if p_person_name is null or length(trim(p_person_name)) not between 1 and 120 then
    raise exception 'Nama orang wajib diisi dan maksimal 120 karakter.';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Jumlah harus lebih besar dari nol.';
  end if;
  if p_occurred_at is null then
    raise exception 'Tanggal pencatatan wajib diisi.';
  end if;
  if p_note is not null and length(p_note) > 500 then
    raise exception 'Catatan maksimal 500 karakter.';
  end if;

  if (p_cash_id is null) <> (p_category_id is null) then
    raise exception 'Kas dan kategori harus dipilih bersamaan.';
  end if;
  if p_cash_id is not null then
    transaction_kind := case when p_direction = 'receivable' then 'expense' else 'income' end;
    if not exists (select 1 from public.cash_accounts where id = p_cash_id and is_active) then
      raise exception 'Kas harus aktif.';
    end if;
    select kind into category_kind
    from public.categories
    where id = p_category_id and is_active;
    if not found or category_kind <> transaction_kind then
      raise exception 'Kategori aktif harus sesuai dengan jenis transaksi.';
    end if;
  end if;

  select coalesce(nullif(trim(full_name), ''), 'Pengguna')
  into creator_name
  from public.profiles
  where id = auth.uid();
  if creator_name is null then
    raise exception 'Profil pencatat tidak ditemukan.';
  end if;

  if p_cash_id is not null then
    transaction_note := left(
      case when p_direction = 'receivable' then 'Piutang kepada ' else 'Utang dari ' end
      || trim(p_person_name)
      || case when coalesce(trim(p_note), '') = '' then '' else ': ' || trim(p_note) end,
      500
    );
    insert into public.cash_transactions
      (cash_id, category_id, kind, amount, occurred_at, note, created_by)
    values
      (p_cash_id, p_category_id, transaction_kind, p_amount, p_occurred_at, transaction_note, auth.uid())
    returning id into new_transaction_id;
  end if;

  insert into public.debts
    (id, direction, person_name, principal, cash_id, category_id, transaction_id,
     occurred_at, note, created_by, created_by_name)
  values
    (new_debt_id, p_direction, trim(p_person_name), p_amount, p_cash_id, p_category_id,
     new_transaction_id, p_occurred_at, p_note, auth.uid(), creator_name);
  return new_debt_id;
end;
$$;

create or replace function public.record_debt_payment(
  p_debt_id uuid,
  p_amount numeric,
  p_cash_id uuid,
  p_category_id uuid,
  p_occurred_at timestamptz,
  p_note text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  target_debt public.debts%rowtype;
  transaction_kind text;
  category_kind text;
  creator_name text;
  transaction_note text;
  paid_amount numeric;
  remaining_amount numeric;
  new_transaction_id uuid;
  new_payment_id uuid := gen_random_uuid();
begin
  if not coalesce(public.can_write_cash(), false) then
    raise exception 'Akun ini tidak memiliki izin mencatat pembayaran.';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Jumlah cicilan harus lebih besar dari nol.';
  end if;
  if p_occurred_at is null then
    raise exception 'Tanggal pembayaran wajib diisi.';
  end if;
  if p_note is not null and length(p_note) > 500 then
    raise exception 'Catatan maksimal 500 karakter.';
  end if;

  select * into target_debt
  from public.debts
  where id = p_debt_id
  for update;
  if not found then
    raise exception 'Utang/piutang tidak ditemukan.';
  end if;

  select coalesce(sum(amount), 0)
  into paid_amount
  from public.debt_payments
  where debt_id = p_debt_id;
  remaining_amount := target_debt.principal - paid_amount;
  if remaining_amount <= 0 then
    raise exception 'Utang/piutang ini sudah lunas.';
  end if;
  if p_amount > remaining_amount then
    raise exception 'Jumlah cicilan melebihi sisa sebesar %.', remaining_amount;
  end if;

  transaction_kind := case when target_debt.direction = 'receivable' then 'income' else 'expense' end;
  if (p_cash_id is null) <> (p_category_id is null) then
    raise exception 'Kas dan kategori harus dipilih bersamaan.';
  end if;
  if p_cash_id is not null then
    if not exists (select 1 from public.cash_accounts where id = p_cash_id and is_active) then
      raise exception 'Kas harus aktif.';
    end if;
    select kind into category_kind
    from public.categories
    where id = p_category_id and is_active;
    if not found or category_kind <> transaction_kind then
      raise exception 'Kategori aktif harus sesuai dengan jenis transaksi.';
    end if;
  end if;

  select coalesce(nullif(trim(full_name), ''), 'Pengguna')
  into creator_name
  from public.profiles
  where id = auth.uid();
  if creator_name is null then
    raise exception 'Profil pencatat tidak ditemukan.';
  end if;

  if p_cash_id is not null then
    transaction_note := left(
      case when target_debt.direction = 'receivable' then 'Cicilan piutang dari ' else 'Cicilan utang kepada ' end
      || target_debt.person_name
      || case when coalesce(trim(p_note), '') = '' then '' else ': ' || trim(p_note) end,
      500
    );
    insert into public.cash_transactions
      (cash_id, category_id, kind, amount, occurred_at, note, created_by)
    values
      (p_cash_id, p_category_id, transaction_kind, p_amount, p_occurred_at, transaction_note, auth.uid())
    returning id into new_transaction_id;
  end if;

  insert into public.debt_payments
    (id, debt_id, cash_id, category_id, amount, transaction_id, occurred_at,
     note, created_by, created_by_name)
  values
    (new_payment_id, p_debt_id, p_cash_id, p_category_id, p_amount, new_transaction_id,
     p_occurred_at, p_note, auth.uid(), creator_name);
  return new_payment_id;
end;
$$;

drop function if exists public.import_cash_transactions(uuid, text, text, text, jsonb);

create or replace function public.import_cash_transactions(
  p_cash_id uuid,
  p_source_hash text,
  p_source_name text,
  p_sheet_name text,
  p_transfer_cash_id uuid,
  p_rows jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  new_batch_id uuid;
  row_entry jsonb;
  row_count integer;
  data_index integer := 0;
  source_row integer;
  transaction_kind text;
  category_name text;
  category_id uuid;
  category_is_active boolean;
  amount_value numeric;
  occurred_at_value timestamptz;
  note_value text;
  has_transfer_rows boolean;
  new_transfer_id uuid;
  matched_transfer_id uuid;
  imported_count integer := 0;
  transfer_count integer := 0;
  created_transfer_count integer := 0;
  matched_transfer_count integer := 0;
  created_categories_count integer := 0;
begin
  if not coalesce(public.can_write_cash(), false) then
    raise exception 'Akun ini tidak memiliki izin mengimpor transaksi.';
  end if;
  if p_source_hash is null or p_source_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'Sidik file impor tidak valid.';
  end if;
  if p_source_name is null or length(p_source_name) not between 1 and 255 then
    raise exception 'Nama file impor tidak valid.';
  end if;
  if p_sheet_name is null or length(p_sheet_name) not between 1 and 80 then
    raise exception 'Nama sheet tidak valid.';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'Data impor harus berupa daftar transaksi.';
  end if;
  row_count := jsonb_array_length(p_rows);
  if row_count < 1 or row_count > 2000 then
    raise exception 'Jumlah transaksi impor harus antara 1 dan 2.000 baris.';
  end if;
  if not exists (select 1 from public.cash_accounts where id = p_cash_id and is_active) then
    raise exception 'Buku kas tujuan harus aktif.';
  end if;
  select exists (
    select 1
    from jsonb_array_elements(p_rows) as import_row(value)
    where lower(btrim(coalesce(value->>'category_name', ''))) = 'transfer saldo'
  ) into has_transfer_rows;
  if has_transfer_rows then
    if p_transfer_cash_id is null or p_transfer_cash_id = p_cash_id then
      raise exception 'Pilih kas pasangan yang berbeda untuk kategori Transfer Saldo.';
    end if;
    if not exists (select 1 from public.cash_accounts where id = p_transfer_cash_id and is_active) then
      raise exception 'Kas pasangan Transfer Saldo harus aktif.';
    end if;
    perform cash_account.id
    from public.cash_accounts cash_account
    where cash_account.id in (p_cash_id, p_transfer_cash_id)
    order by cash_account.id
    for update;
    if not exists (select 1 from public.cash_accounts where id = p_cash_id and is_active)
      or not exists (select 1 from public.cash_accounts where id = p_transfer_cash_id and is_active) then
      raise exception 'Kas asal dan pasangan harus tetap aktif selama impor.';
    end if;
  elsif p_transfer_cash_id is not null then
    raise exception 'Kas pasangan hanya boleh dipilih jika sheet berisi kategori Transfer Saldo.';
  end if;

  insert into public.cash_import_batches
    (cash_id, transfer_cash_id, source_hash, source_name, sheet_name, imported_rows, created_by)
  values
    (p_cash_id, p_transfer_cash_id, p_source_hash, p_source_name, p_sheet_name, row_count, auth.uid())
  on conflict (cash_id, source_hash) do nothing
  returning id into new_batch_id;
  if new_batch_id is null then
    raise exception 'Sheet yang sama sudah pernah diimpor ke buku kas ini.';
  end if;

  for row_entry in
    select value from jsonb_array_elements(p_rows) as import_row(value)
  loop
    data_index := data_index + 1;
    source_row := data_index;
    begin
      source_row := coalesce(nullif(row_entry->>'source_row', '')::integer, data_index);
      transaction_kind := row_entry->>'kind';
      category_name := btrim(coalesce(row_entry->>'category_name', ''));
      amount_value := (row_entry->>'amount')::numeric;
      occurred_at_value := (row_entry->>'occurred_at')::timestamptz;
      note_value := nullif(btrim(coalesce(row_entry->>'note', '')), '');
    exception when others then
      raise exception 'Tanggal atau jumlah pada baris sumber % tidak valid.', source_row;
    end;

    if transaction_kind is null or transaction_kind not in ('income', 'expense') then
      raise exception 'Jenis transaksi pada baris sumber % tidak valid.', source_row;
    end if;
    if category_name = '' or length(category_name) > 80 then
      raise exception 'Kategori pada baris sumber % harus diisi dan maksimal 80 karakter.', source_row;
    end if;
    if amount_value is null or amount_value <= 0 or amount_value > 9999999999999999.99
      or amount_value <> round(amount_value, 2) then
      raise exception 'Jumlah pada baris sumber % harus positif dan maksimal dua angka desimal.', source_row;
    end if;
    if occurred_at_value is null then
      raise exception 'Tanggal pada baris sumber % harus diisi.', source_row;
    end if;
    if note_value is not null and length(note_value) > 500 then
      raise exception 'Keterangan pada baris sumber % melebihi 500 karakter.', source_row;
    end if;

    if lower(category_name) = 'transfer saldo' then
      select transfer_link.transfer_id into matched_transfer_id
      from public.cash_import_transfer_links transfer_link
      join public.cash_import_batches source_batch on source_batch.id = transfer_link.batch_id
      join public.cash_transactions counterpart_entry
        on counterpart_entry.transfer_id = transfer_link.transfer_id
        and counterpart_entry.cash_id = p_transfer_cash_id
        and counterpart_entry.voided_at is null
      where transfer_link.matched_by_batch_id is null
        and source_batch.cash_id = p_transfer_cash_id
        and source_batch.transfer_cash_id = p_cash_id
        and counterpart_entry.kind = case when transaction_kind = 'income' then 'transfer_out' else 'transfer_in' end
        and counterpart_entry.amount = amount_value
        and (counterpart_entry.occurred_at at time zone 'Asia/Jakarta')::date
          = (occurred_at_value at time zone 'Asia/Jakarta')::date
      order by transfer_link.created_at, transfer_link.transfer_id
      limit 1
      for update of transfer_link;

      if matched_transfer_id is not null then
        update public.cash_import_transfer_links
        set matched_by_batch_id = new_batch_id, matched_at = now()
        where transfer_id = matched_transfer_id and matched_by_batch_id is null;
        if not found then
          raise exception 'Pasangan transfer berubah saat impor; coba ulangi.';
        end if;
        matched_transfer_count := matched_transfer_count + 1;
      else
        new_transfer_id := gen_random_uuid();
        if transaction_kind = 'income' then
          insert into public.cash_transactions
            (cash_id, kind, transfer_id, amount, occurred_at, note, created_by)
          values
            (p_cash_id, 'transfer_in', new_transfer_id, amount_value, occurred_at_value, note_value, auth.uid()),
            (p_transfer_cash_id, 'transfer_out', new_transfer_id, amount_value, occurred_at_value, note_value, auth.uid());
        else
          insert into public.cash_transactions
            (cash_id, kind, transfer_id, amount, occurred_at, note, created_by)
          values
            (p_cash_id, 'transfer_out', new_transfer_id, amount_value, occurred_at_value, note_value, auth.uid()),
            (p_transfer_cash_id, 'transfer_in', new_transfer_id, amount_value, occurred_at_value, note_value, auth.uid());
        end if;
        insert into public.cash_import_transfer_links (batch_id, transfer_id)
        values (new_batch_id, new_transfer_id);
        created_transfer_count := created_transfer_count + 1;
      end if;
      transfer_count := transfer_count + 1;
    else
      select id, is_active into category_id, category_is_active
      from public.categories
      where kind = transaction_kind and lower(name) = lower(category_name)
      order by is_active desc
      limit 1;
      if not found then
        if public.current_app_role() <> 'admin' then
          raise exception 'Kategori "%" pada baris sumber % belum ada. Hanya admin yang dapat membuat kategori saat impor.', category_name, source_row;
        end if;
        insert into public.categories (name, kind, created_by)
        values (category_name, transaction_kind, auth.uid())
        returning id into category_id;
        created_categories_count := created_categories_count + 1;
      elsif not category_is_active then
        raise exception 'Kategori "%" pada baris sumber % sedang diarsipkan; aktifkan dulu.', category_name, source_row;
      end if;

      insert into public.cash_transactions
        (cash_id, category_id, kind, amount, occurred_at, note, created_by)
      values
        (p_cash_id, category_id, transaction_kind, amount_value, occurred_at_value, note_value, auth.uid());
    end if;
    imported_count := imported_count + 1;
  end loop;

  return jsonb_build_object(
    'batch_id', new_batch_id,
    'imported_rows', imported_count,
    'transfer_rows', transfer_count,
    'created_transfer_rows', created_transfer_count,
    'matched_transfer_rows', matched_transfer_count,
    'created_categories', created_categories_count
  );
end;
$$;

create or replace function public.update_transaction(
  target_transaction_id uuid,
  new_cash_id uuid,
  new_category_id uuid,
  new_amount numeric,
  new_occurred_at timestamptz,
  new_note text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  target public.cash_transactions%rowtype;
begin
  if not coalesce(public.can_write_cash(), false) then
    raise exception 'Akun ini tidak memiliki izin mengubah transaksi.';
  end if;
  select * into target from public.cash_transactions where id = target_transaction_id for update;
  if not found then
    raise exception 'Transaksi tidak ditemukan.';
  end if;
  if exists (select 1 from public.debts where transaction_id = target_transaction_id)
     or exists (select 1 from public.debt_payments where transaction_id = target_transaction_id) then
    raise exception 'Transaksi utang/piutang dikelola dari menu Utang Piutang.';
  end if;
  if target.transfer_id is not null then
    raise exception 'Transaksi transfer harus dibatalkan sebagai satu kesatuan.';
  end if;
  if target.voided_at is not null then
    raise exception 'Transaksi yang dibatalkan tidak dapat diubah.';
  end if;
  if new_amount is null or new_amount <= 0 then
    raise exception 'Jumlah harus lebih besar dari nol.';
  end if;
  if new_note is not null and length(new_note) > 500 then
    raise exception 'Catatan maksimal 500 karakter.';
  end if;
  update public.cash_transactions
  set cash_id = new_cash_id,
      category_id = new_category_id,
      amount = new_amount,
      occurred_at = new_occurred_at,
      note = new_note,
      updated_by = auth.uid(),
      updated_at = now()
  where id = target_transaction_id;
end;
$$;

create or replace function public.void_transaction(target_transaction_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  target public.cash_transactions%rowtype;
begin
  if not coalesce(public.can_write_cash(), false) then
    raise exception 'Akun ini tidak memiliki izin membatalkan transaksi.';
  end if;
  select * into target from public.cash_transactions where id = target_transaction_id for update;
  if not found then
    raise exception 'Transaksi tidak ditemukan.';
  end if;
  if exists (select 1 from public.debts where transaction_id = target_transaction_id)
     or exists (select 1 from public.debt_payments where transaction_id = target_transaction_id) then
    raise exception 'Transaksi utang/piutang dikelola dari menu Utang Piutang.';
  end if;
  if target.voided_at is not null then
    raise exception 'Transaksi sudah dibatalkan.';
  end if;
  if target.transfer_id is not null then
    update public.cash_transactions
    set voided_at = now(), voided_by = auth.uid(), updated_by = auth.uid(), updated_at = now()
    where transfer_id = target.transfer_id and voided_at is null;
  else
    update public.cash_transactions
    set voided_at = now(), voided_by = auth.uid(), updated_by = auth.uid(), updated_at = now()
    where id = target_transaction_id;
  end if;
end;
$$;

create or replace function public.delete_cash_transaction(target_transaction_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  target public.cash_transactions%rowtype;
begin
  if not coalesce(public.can_write_cash(), false) then
    raise exception 'Akun ini tidak memiliki izin menghapus transaksi.';
  end if;
  select * into target
  from public.cash_transactions
  where id = target_transaction_id
  for update;
  if not found then
    raise exception 'Transaksi tidak ditemukan.';
  end if;
  if exists (select 1 from public.debts where transaction_id = target_transaction_id)
     or exists (select 1 from public.debt_payments where transaction_id = target_transaction_id) then
    raise exception 'Transaksi utang/piutang dikelola dari menu Utang Piutang.';
  end if;
  if target.transfer_id is not null then
    delete from public.cash_import_transfer_links where transfer_id = target.transfer_id;
    delete from public.cash_transactions where transfer_id = target.transfer_id;
  else
    delete from public.cash_transactions where id = target_transaction_id;
  end if;
end;
$$;

create or replace function public.delete_category_with_reassignment(
  p_category_id uuid,
  p_replacement_category_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  source_category public.categories%rowtype;
  replacement_kind text;
  transaction_count integer := 0;
  debt_count integer := 0;
  payment_count integer := 0;
begin
  if public.current_app_role() is distinct from 'admin' then
    raise exception 'Hanya admin yang dapat menghapus kategori.';
  end if;
  select * into source_category
  from public.categories
  where id = p_category_id
  for update;
  if not found then
    raise exception 'Kategori tidak ditemukan.';
  end if;

  select count(*) into transaction_count
  from public.cash_transactions
  where category_id = p_category_id;
  select count(*) into debt_count
  from public.debts
  where category_id = p_category_id;
  select count(*) into payment_count
  from public.debt_payments
  where category_id = p_category_id;

  if transaction_count + debt_count + payment_count > 0 then
    if p_replacement_category_id is null or p_replacement_category_id = p_category_id then
      raise exception 'Pilih kategori pengganti agar catatan yang terkait tetap tersimpan.';
    end if;
    select kind into replacement_kind
    from public.categories
    where id = p_replacement_category_id and is_active;
    if not found or replacement_kind <> source_category.kind then
      raise exception 'Kategori pengganti harus aktif dan memiliki jenis yang sama.';
    end if;

    perform set_config('nalis.category_reassignment', 'on', true);
    update public.cash_transactions
    set category_id = p_replacement_category_id,
        updated_by = auth.uid()
    where category_id = p_category_id;
    update public.debts
    set category_id = p_replacement_category_id
    where category_id = p_category_id;
    update public.debt_payments
    set category_id = p_replacement_category_id
    where category_id = p_category_id;
  elsif p_replacement_category_id is not null then
    raise exception 'Kategori pengganti tidak diperlukan karena kategori ini belum digunakan.';
  end if;

  delete from public.categories where id = p_category_id;
  return jsonb_build_object(
    'moved_transactions', transaction_count,
    'moved_debts', debt_count,
    'moved_payments', payment_count
  );
end;
$$;

alter table public.profiles enable row level security;
alter table public.app_settings enable row level security;
alter table public.cash_accounts enable row level security;
alter table public.categories enable row level security;
alter table public.cash_transactions enable row level security;
alter table public.debts enable row level security;
alter table public.debt_payments enable row level security;
alter table public.cash_import_batches enable row level security;
alter table public.cash_import_transfer_links enable row level security;

drop policy if exists "Members can read profiles" on public.profiles;
create policy "Members can read profiles" on public.profiles
  for select to authenticated using (id = auth.uid() or public.current_app_role() = 'admin');

drop policy if exists "Members can read app settings" on public.app_settings;
create policy "Members can read app settings" on public.app_settings
  for select to authenticated using (public.is_cash_member());
drop policy if exists "Admins update app settings" on public.app_settings;
create policy "Admins update app settings" on public.app_settings
  for update to authenticated using (public.current_app_role() = 'admin')
  with check (public.current_app_role() = 'admin');

drop policy if exists "Members can read cash accounts" on public.cash_accounts;
create policy "Members can read cash accounts" on public.cash_accounts
  for select to authenticated using (public.is_cash_member());
drop policy if exists "Admins insert cash accounts" on public.cash_accounts;
create policy "Admins insert cash accounts" on public.cash_accounts
  for insert to authenticated with check (public.current_app_role() = 'admin' and created_by = auth.uid());
drop policy if exists "Admins update cash accounts" on public.cash_accounts;
create policy "Admins update cash accounts" on public.cash_accounts
  for update to authenticated using (public.current_app_role() = 'admin')
  with check (public.current_app_role() = 'admin');
drop policy if exists "Admins delete cash accounts" on public.cash_accounts;
drop policy if exists "Members can read categories" on public.categories;
create policy "Members can read categories" on public.categories
  for select to authenticated using (public.is_cash_member());
drop policy if exists "Admins insert categories" on public.categories;
create policy "Admins insert categories" on public.categories
  for insert to authenticated with check (public.current_app_role() = 'admin' and created_by = auth.uid());
drop policy if exists "Admins update categories" on public.categories;
create policy "Admins update categories" on public.categories
  for update to authenticated using (public.current_app_role() = 'admin')
  with check (public.current_app_role() = 'admin');
drop policy if exists "Admins delete categories" on public.categories;
drop policy if exists "Members can read transactions" on public.cash_transactions;
create policy "Members can read transactions" on public.cash_transactions
  for select to authenticated using (public.is_cash_member());
drop policy if exists "Writers can insert income and expense" on public.cash_transactions;
create policy "Writers can insert income and expense" on public.cash_transactions
  for insert to authenticated with check (
    public.can_write_cash()
    and created_by = auth.uid()
    and kind in ('income', 'expense')
    and transfer_id is null
  );
drop policy if exists "Writers can delete transactions" on public.cash_transactions;
create policy "Writers can delete transactions" on public.cash_transactions
  for delete to authenticated using (false);

drop policy if exists "Members can read debts" on public.debts;
create policy "Members can read debts" on public.debts
  for select to authenticated using (public.is_cash_member());
drop policy if exists "Members can read debt payments" on public.debt_payments;
create policy "Members can read debt payments" on public.debt_payments
  for select to authenticated using (public.is_cash_member());

revoke all on public.debts, public.debt_payments from anon, authenticated;
revoke all on public.app_settings from public, anon, authenticated;
revoke all on public.cash_import_batches from public, anon, authenticated;
revoke all on public.cash_import_transfer_links from public, anon, authenticated;
grant select on public.profiles, public.cash_accounts, public.categories, public.cash_transactions, public.debts, public.debt_payments to authenticated;
grant select on public.app_settings to authenticated;
grant update on public.app_settings to authenticated;
grant insert, update on public.cash_accounts, public.categories to authenticated;
grant insert on public.cash_transactions to authenticated;
revoke delete on public.cash_accounts, public.categories from anon, authenticated;
revoke update, delete on public.cash_transactions from anon, authenticated;

revoke all on function public.current_app_role() from public;
revoke all on function public.is_cash_member() from public;
revoke all on function public.can_write_cash() from public;
revoke all on function public.set_profile_role(uuid, text) from public;
revoke all on function public.create_transfer(uuid, uuid, numeric, timestamptz, text) from public;
revoke all on function public.create_debt(text, text, numeric, uuid, uuid, timestamptz, text) from public;
revoke all on function public.record_debt_payment(uuid, numeric, uuid, uuid, timestamptz, text) from public;
revoke all on function public.import_cash_transactions(uuid, text, text, text, uuid, jsonb) from public;
revoke all on function public.update_transaction(uuid, uuid, uuid, numeric, timestamptz, text) from public;
revoke all on function public.void_transaction(uuid) from public;
revoke all on function public.delete_cash_transaction(uuid) from public;
revoke all on function public.delete_category_with_reassignment(uuid, uuid) from public;
grant execute on function public.current_app_role() to authenticated;
grant execute on function public.is_cash_member() to authenticated;
grant execute on function public.can_write_cash() to authenticated;
grant execute on function public.set_profile_role(uuid, text) to authenticated;
grant execute on function public.create_transfer(uuid, uuid, numeric, timestamptz, text) to authenticated;
grant execute on function public.create_debt(text, text, numeric, uuid, uuid, timestamptz, text) to authenticated;
grant execute on function public.record_debt_payment(uuid, numeric, uuid, uuid, timestamptz, text) to authenticated;
grant execute on function public.import_cash_transactions(uuid, text, text, text, uuid, jsonb) to authenticated;
grant execute on function public.update_transaction(uuid, uuid, uuid, numeric, timestamptz, text) to authenticated;
grant execute on function public.void_transaction(uuid) to authenticated;
grant execute on function public.delete_cash_transaction(uuid) to authenticated;
grant execute on function public.delete_category_with_reassignment(uuid, uuid) to authenticated;
