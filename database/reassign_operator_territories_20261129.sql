-- Rozdělení rajónů po odchodu Veroniky Jirdové, účinné od 29. 11. 2026.
-- U smíšených lokalit platí:
--   primary_employee_id vlastní selected_machine_ids,
--   backup_employee_id vlastní ostatní aktivní automaty a zároveň zastupuje primárního operátora.

begin;

do $$
declare
  v_veronika constant uuid := '6ba54b60-7826-4895-8a0d-c97f9325a929';
  v_michal constant uuid := 'abad3293-29a0-4668-97c5-0c6fa08ece0f';
  v_lukas constant uuid := 'ba6be55d-1b4c-4c59-a995-274157d61306';
  v_kristyna constant uuid := '9133f82b-89a6-4581-955c-d2138b947a8d';
  v_effective constant date := date '2026-11-29';
  v_expected_locations constant bigint[] := array[16,23,49,50,52,58,59,69,73,101,105,107,111,112,113,115,120,121,122]::bigint[];
  v_expected_veronika_locations constant bigint[] := array[16,49,50,52,58,59,69,105,107,111,112,113,115,120,121]::bigint[];
  v_actual bigint[];
  v_changed integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('reassign_operator_territories_20261129',0));

  if not exists(select 1 from public.employees where id=v_michal and active)
     or not exists(select 1 from public.employees where id=v_lukas and active)
     or not exists(select 1 from public.employees where id=v_kristyna and active) then
    raise exception 'Michal, Lukáš nebo Kristýna nejsou vedeni jako aktivní zaměstnanci.';
  end if;

  select array_agg(a.location_id order by a.location_id) into v_actual
  from public.operator_territory_assignments a
  join public.locations l on l.id=a.location_id and l.active
  where a.primary_employee_id=v_veronika;

  if v_actual is distinct from v_expected_veronika_locations then
    raise exception 'Veroničiny aktivní lokality se změnily. Očekáváno %, nalezeno %.',
      v_expected_veronika_locations,v_actual;
  end if;

  if exists (
    select 1 from unnest(v_expected_locations) location_id
    where not exists (
      select 1 from public.operator_territory_assignments a
      join public.locations l on l.id=a.location_id and l.active
      where a.location_id=location_id
    )
  ) then
    raise exception 'Některá cílová lokalita není aktivní nebo nemá přiřazení.';
  end if;

  if (select array_agg(id order by id) from public.machines where active and id=any(array[4,8,16,19,22,24,27,54,58,59,62,63,64,65,66,67,69,70,73,74,77,78,79,80,81,84,86,87,93,96,103,125,126,131,132,135]::bigint[]))
     is distinct from array[4,8,16,19,22,24,27,54,58,59,62,63,64,65,66,67,69,70,73,74,77,78,79,80,81,84,86,87,93,96,103,125,126,131,132,135]::bigint[] then
    raise exception 'Seznam cílových aktivních automatů se změnil.';
  end if;

  update public.operator_territory_assignments a
  set primary_employee_id=x.primary_employee_id,
      backup_employee_id=x.backup_employee_id,
      assignment_scope=x.assignment_scope,
      selected_machine_ids=x.selected_machine_ids,
      effective_from=v_effective,
      locked=true,
      note=x.note,
      updated_at=now(),
      updated_by=null
  from (values
    (16::bigint,v_lukas,v_michal,'location'::text,'{}'::bigint[],'Nové rozdělení 29. 11. 2026: Lukáš – káva i potraviny Bruntál.'),
    (23,v_michal,v_kristyna,'machines',array[80]::bigint[],'Nové rozdělení 29. 11. 2026: Michal – potraviny; Kristýna – káva a náhradnice potravin.'),
    (49,v_michal,v_lukas,'machines',array[74]::bigint[],'Nové rozdělení 29. 11. 2026: Michal – potraviny; Lukáš – káva.'),
    (50,v_michal,v_lukas,'machines',array[59]::bigint[],'Nové rozdělení 29. 11. 2026: Michal – potraviny; Lukáš – káva.'),
    (52,v_michal,v_lukas,'machines',array[4]::bigint[],'Nové rozdělení 29. 11. 2026: Michal – potraviny; Lukáš – káva.'),
    (58,v_michal,v_lukas,'machines',array[70,79]::bigint[],'Nové rozdělení 29. 11. 2026: Michal – potraviny; Lukáš – káva.'),
    (59,v_michal,v_lukas,'machines',array[125]::bigint[],'Nové rozdělení 29. 11. 2026: Michal – potraviny; Lukáš – káva.'),
    (69,v_michal,v_lukas,'machines',array[54]::bigint[],'Nové rozdělení 29. 11. 2026: Michal – potraviny; Lukáš – káva.'),
    (73,v_michal,v_kristyna,'location','{}'::bigint[],'Nové rozdělení 29. 11. 2026: Michal – potraviny Hodonín; Kristýna – náhradnice.'),
    (101,v_michal,v_kristyna,'machines',array[8]::bigint[],'Nové rozdělení 29. 11. 2026: Michal – potraviny; Kristýna – káva a náhradnice potravin.'),
    (105,v_lukas,v_michal,'location','{}'::bigint[],'Nové rozdělení 29. 11. 2026: Lukáš – kávový automat.'),
    (107,v_michal,v_lukas,'machines',array[64]::bigint[],'Nové rozdělení 29. 11. 2026: Michal – potraviny; Lukáš – káva.'),
    (111,v_michal,v_lukas,'machines',array[19]::bigint[],'Nové rozdělení 29. 11. 2026: Michal – potraviny; Lukáš – káva.'),
    (112,v_lukas,v_michal,'location','{}'::bigint[],'Nové rozdělení 29. 11. 2026: Lukáš – kávový automat.'),
    (113,v_lukas,v_michal,'location','{}'::bigint[],'Nové rozdělení 29. 11. 2026: Lukáš – kávový automat.'),
    (115,v_lukas,v_michal,'location','{}'::bigint[],'Nové rozdělení 29. 11. 2026: Lukáš – kávový automat.'),
    (120,v_michal,v_lukas,'machines',array[126]::bigint[],'Nové rozdělení 29. 11. 2026: Michal – potraviny; Lukáš – káva.'),
    (121,v_lukas,v_michal,'location','{}'::bigint[],'Nové rozdělení 29. 11. 2026: Lukáš – potravinový automat Holubice.'),
    (122,v_michal,v_kristyna,'location','{}'::bigint[],'Nové rozdělení 29. 11. 2026: Michal – potraviny Rohatec; Kristýna – náhradnice.')
  ) as x(location_id,primary_employee_id,backup_employee_id,assignment_scope,selected_machine_ids,note)
  where a.location_id=x.location_id;

  get diagnostics v_changed=row_count;
  if v_changed<>cardinality(v_expected_locations) then
    raise exception 'Změněno pouze % z % lokalit.',v_changed,cardinality(v_expected_locations);
  end if;

  -- Veronika už nesmí zůstat ani náhradnicí na jiné aktivní lokalitě.
  update public.operator_territory_assignments a
  set backup_employee_id=null,
      note=concat_ws(' · ',nullif(a.note,''),'29. 11. 2026: neaktivní Veronika odstraněna z náhradníků.'),
      updated_at=now(),updated_by=null
  from public.locations l
  where l.id=a.location_id and l.active and a.backup_employee_id=v_veronika;

  insert into public.operator_territory_assignment_history(
    location_id,primary_employee_id,backup_employee_id,assignment_scope,
    selected_machine_ids,effective_from,note,changed_at,changed_by
  )
  select a.location_id,a.primary_employee_id,a.backup_employee_id,a.assignment_scope,
         a.selected_machine_ids,a.effective_from,a.note,now(),null
  from public.operator_territory_assignments a
  where a.location_id=any(v_expected_locations);

  if exists (
    select 1 from public.operator_territory_assignments a
    join public.locations l on l.id=a.location_id and l.active
    where a.primary_employee_id=v_veronika or a.backup_employee_id=v_veronika
  ) then
    raise exception 'Veronika zůstala v aktivním rajónu.';
  end if;
end
$$;

commit;

with resolved as (
  select l.name location,l.city,m.evidence_number,m.machine_type,
         case
           when a.assignment_scope='machines' and not (m.id=any(a.selected_machine_ids))
             then a.backup_employee_id
           else a.primary_employee_id
         end owner_id,
         case
           when a.assignment_scope='machines' and m.id=any(a.selected_machine_ids)
             then a.backup_employee_id
           when a.assignment_scope='location' then a.backup_employee_id
         end backup_id
  from public.operator_territory_assignments a
  join public.locations l on l.id=a.location_id and l.active
  join public.machines m on m.location_id=l.id and m.active
  where a.location_id=any(array[16,23,49,50,52,58,59,69,73,101,105,107,111,112,113,115,120,121,122]::bigint[])
)
select r.location,r.city,r.evidence_number,r.machine_type,
       o.name||' '||o.surname owner,
       b.name||' '||b.surname backup
from resolved r
left join public.employees o on o.id=r.owner_id
left join public.employees b on b.id=r.backup_id
order by r.city,r.location,r.evidence_number;
