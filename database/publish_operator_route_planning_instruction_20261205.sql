begin;

insert into public.daily_instructions (
  title,
  message,
  target_type,
  target_employee_id,
  target_role,
  valid_from,
  valid_to,
  is_persistent,
  priority,
  requires_acknowledgement,
  is_active,
  created_by_employee_id,
  instruction_type,
  instruction_payload,
  source_reference,
  attachment_url,
  attachment_label
)
values (
  'Nové plánování tras v OLVENDu',
  E'Od nynějška připravujeme trasu vždy večer pouze na následující den.\n\nU potravinových automatů už OLVEND nepočítá fixních 20 minut na každý automat. Vychází z aktuálního stavu, očekávaného prodeje do předpokládaného příjezdu a z počtu kusů, které se mají doplnit. Plánovací norma je 17,5 sekundy za plánovaný kus a čas se počítá bez zaokrouhlování každého automatu.\n\nRáno v aplikaci uvidíte přidělenou trasu, pořadí zastávek a doporučenou nakládku. Plán je provozní odhad, ne důvod ke zkrácení kontroly nebo úklidu. Skutečný fyzický stav má vždy přednost. Pokud množství nebo pořadí zjevně nesedí, nahlaste to vedoucímu před odjezdem nebo přímo z trasy.\n\nKávové automaty zatím zůstávají pro plánování na pevné normě 20 minut na automat. Podrobnosti jsou v přiloženém bulletinu.',
  'role',
  null,
  'operator',
  date '2026-12-05',
  date '2027-01-31',
  false,
  'important',
  true,
  true,
  'abad3293-29a0-4668-97c5-0c6fa08ece0f'::uuid,
  'general',
  jsonb_build_object(
    'topic', 'next_day_route_planning',
    'food_seconds_per_unit', 17.5,
    'planning_horizon', 'next_day',
    'coffee_minutes_per_machine', 20,
    'published_at', now()
  ),
  'operator-route-planning:2026-12-05:v1',
  'https://olvend.onrender.com/output/pdf/OLVEND_bulletin_novy_model_a_planovani_tras_2026-12.pdf',
  'Bulletin - nový model zásobování a plánování tras'
)
on conflict (source_reference) where source_reference is not null do update
set title = excluded.title,
    message = excluded.message,
    target_type = excluded.target_type,
    target_employee_id = excluded.target_employee_id,
    target_role = excluded.target_role,
    valid_from = excluded.valid_from,
    valid_to = excluded.valid_to,
    is_persistent = excluded.is_persistent,
    priority = excluded.priority,
    requires_acknowledgement = excluded.requires_acknowledgement,
    is_active = excluded.is_active,
    instruction_type = excluded.instruction_type,
    instruction_payload = excluded.instruction_payload,
    attachment_url = excluded.attachment_url,
    attachment_label = excluded.attachment_label,
    updated_at = now();

commit;

select id, title, target_role, valid_from, valid_to, priority,
       requires_acknowledgement, attachment_url, is_active
from public.daily_instructions
where source_reference = 'operator-route-planning:2026-12-05:v1';
