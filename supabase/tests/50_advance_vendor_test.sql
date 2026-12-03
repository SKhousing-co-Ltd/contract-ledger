-- 立替先の取引先コード（立替金の借方の取引先を支払先と分ける）の検証（架空データ）
-- 40_account_lines_test.sql の後に実行する。物件 11、期間 2028-12 を使う。
\set ON_ERROR_STOP 1
reset role;
insert into ct_accounts (code, name, bs_pl, normal_side, is_accrual) values (1520, '立替金', 'BS', '借方', false)
on conflict (code) do nothing;

insert into ct_contracts (contract_no, property_code, vendor_code, vendor_name, contract_name, billing_cycle, payment_timing,
  amount_basis, amount_excl, tax_amount, tax_code, pl_account_code, counter_account_code, counter_sub_code, renewal_type,
  service_start, advance_vendor_code)
values
  -- 立替金：借方の取引先は立替先 15、貸方は支払先 907690
  (1100921, 11, 907690, 'M電機', 'エレベーター管理費（管理組合負担）', '月次', '翌月払い', '月額', 96000, 9600, '課税10%', 1520, 3150, '9', '自動更新', '2028-12-01', 15),
  -- 立替先を入れても、損益科目（PL）の行の借方は支払先のまま
  (1100922, 11, 907691, 'N社', '清掃費', '月次', '翌月払い', '月額', 10000, 1000, '課税10%', 5310, 3150, '9', '自動更新', '2028-12-01', 15);

set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select ct_generate_month('2028-12-01');

do $$
declare t text;
begin
  select dr_account || ':' || dr_vendor || ' / ' || cr_account || ':' || cr_vendor into t
    from ct_journal_entries where contract_no = 1100921 and entry_type = 'accrual' and period = '2028-12-01';
  if t <> '1520:15 / 3150:907690' then raise exception '立替金の取引先が不正: %', t; end if;
  select dr_account || ':' || dr_vendor || ' / ' || cr_account || ':' || cr_vendor into t
    from ct_journal_entries where contract_no = 1100922 and entry_type = 'accrual' and period = '2028-12-01';
  if t <> '5310:907691 / 3150:907691' then raise exception 'PL 科目の取引先が不正: %', t; end if;
end $$;

-- 改定で立替先を引き継ぐ
do $$
declare v_new bigint; v integer;
begin
  select ct_create_revision(id, '2029-01-01') into v_new from ct_contracts where contract_no = 1100921 and version = 1;
  select advance_vendor_code into v from ct_contracts where id = v_new;
  if v is distinct from 15 then raise exception '改定で立替先が引き継がれていない: %', v; end if;
end $$;

reset role;
\echo 'ADVANCE VENDOR TESTS PASSED'
