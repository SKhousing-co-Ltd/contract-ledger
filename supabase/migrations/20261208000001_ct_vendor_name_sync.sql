-- 取引先マスタの名称を変えたら、その取引先コードの契約の取引先名も合わせる
create or replace function public.ct_vendor_name_sync()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.name is distinct from old.name then
    update public.ct_contracts set vendor_name = new.name
     where vendor_code = new.code and vendor_name is distinct from new.name;
  end if;
  return new;
end $$;

drop trigger if exists ct_vendor_name_sync on public.ct_vendors;
create trigger ct_vendor_name_sync after update of name on public.ct_vendors
  for each row execute function public.ct_vendor_name_sync();
