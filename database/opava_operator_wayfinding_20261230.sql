begin;

alter table public.locations
  add column if not exists operator_wayfinding jsonb;

comment on column public.locations.operator_wayfinding is
  'Orientace v areálu pro mobilní trasu: map_url (HTTPS), arrival a machines (text stanoviště podle ID automatu na této lokalitě).';

do $seed$
declare
  opava_id bigint;
  equipment_placements jsonb;
begin
  select id into strict opava_id
  from public.locations where name='Nemocnice Opava' and active
  for update;

  select jsonb_object_agg(m.id::text,placed.directions) into equipment_placements
  from (values
    (90, 'Pavilon V · venku před budovou'),
    (99, 'Pavilon C · přízemí · čekárna transfuzního oddělení'),
    (145, 'Pavilon V/A · přízemí · velká čekárna chirurgie'),
    (146, 'Pavilon V/C · 2. NP · ortopedie, chodba mezi odděleními'),
    (147, 'Pavilon N · přízemí · interna, u vstupu'),
    (148, 'Pavilon N · přízemí · interna, čekárna'),
    (149, 'Pavilon V/A · přízemí · velká čekárna chirurgie'),
    (150, 'Pavilon V/C · 3. NP · gynekologie a porodnice, chodba mezi odděleními'),
    (151, 'Pavilon F · 2. NP · oční čekárna'),
    (152, 'Pavilon M · přízemí · dětská čekárna'),
    (153, 'Pavilon N · přízemí · interna')
  ) placed(ev,directions)
  join public.machines m on m.evidence_number=placed.ev and m.location_id=opava_id and m.active;

  if equipment_placements is null or (select count(*) from jsonb_object_keys(equipment_placements))<>11 then
    raise exception 'Nemocnice Opava: nelze ověřit všech 11 stanovišť.';
  end if;

  update public.locations
  set operator_wayfinding=jsonb_build_object(
        'map_url','https://msnopava.cz/nemocnice/mapa-arealu',
        'arrival','Hlavní vjezd do areálu je z ulice Rybova.',
        'machines',equipment_placements
      ),
      updated_at=now()
  where id=opava_id and operator_wayfinding is null;
end
$seed$;

notify pgrst, 'reload schema';
commit;
