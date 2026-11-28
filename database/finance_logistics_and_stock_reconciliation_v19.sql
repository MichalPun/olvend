begin;

insert into public.finance_categories_v2(
  category_key,parent_key,label,description,default_action_type,
  requires_operational_target,requires_physical_receipt,sort_order
)
values(
  'logistics',null,'Doprava a logistika',
  'Externí doprava, přeprava zásilek, kurýrní a logistické služby.',
  'record_cost',false,false,54
)
on conflict(category_key) do update set
  label=excluded.label,
  description=excluded.description,
  default_action_type=excluded.default_action_type,
  requires_operational_target=excluded.requires_operational_target,
  requires_physical_receipt=excluded.requires_physical_receipt,
  sort_order=excluded.sort_order,
  active=true,
  updated_at=now();

notify pgrst,'reload schema';
commit;
