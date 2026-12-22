begin;

insert into public.payroll_legislation_rules
  (code, title, description, applies_to, severity, valid_from, valid_to, parameters, authority_name, authority_url, source_version)
values
  ('JMHZ_SCHEMA_2027', 'Datové rozhraní JMHZ pro rok 2027',
   'Měsíční hlášení se kontroluje proti XSD pro vykazovaný rok a samostatnému katalogu kontrol.',
   'filing', 'error', '2027-01-01', '2027-12-31',
   '{"schema_version":"1.5.0.4","dictionary_version":"1.5.0.4","validation_catalog":"1.5.0.5","scenario_version":"1.5.0.4"}',
   'ČSSZ', 'https://www.cssz.gov.cz/web/cz/pro-vyvojare-jmhz', 'NV2027 / 11.12.2026'),
  ('REGZEC_2027', 'Registrace zaměstnance pro rok 2027',
   'Použije se datová věta a finální pokyny pro registraci od ledna 2027. Příjem nové verze začíná 24.12.2026.',
   'filing', 'error', '2027-01-01', '2027-12-31',
   '{"schema_version":"1.5.0.0","data_definition":"1.5.0.4","instructions_version":"1.5","accepted_from":"2026-12-24"}',
   'ČSSZ a MPSV', 'https://jmhz.mpsv.cz/', 'NV2027 / 17.12.2026'),
  ('JMHZ_TAX_CORRECTIONS', 'Opravy daně a příjmů v měsíčním hlášení',
   'Podle typu chyby se určí opravovaný měsíc a posoudí již podané lednové údaje a roční zúčtování. Případné vrácení rozdílu a další podmínky se dokládají před exportem.',
   'filing', 'warning', '2026-12-16', null,
   '{"methodology":"A – daň a bonus / B – příjem","returned_correctly_taxed_income":"separate_methodology"}',
   'Finanční správa', 'https://financnisprava.gov.cz/cs/financni-sprava/novinky/novinky-2026/jmhz-podklady-k-opravam-danovych-udaju', '16.12.2026'),
  ('HEALTH_INSURANCE_MINIMUM_2027', 'Minimální vyměřovací základ zdravotního pojištění',
   'U zaměstnanců s povinným celoměsíčním minimem 24 900 Kč činí minimální pojistné 3 362 Kč. Termín připadající na víkend nebo svátek se posouvá na následující pracovní den.',
   'all', 'error', '2027-01-01', '2027-12-31',
   '{"monthly_base_czk":24900,"monthly_premium_czk":3362,"rate_per_mille":135,"january_due":"2027-02-22"}',
   'VZP ČR', 'https://www.vzp.cz/o-nas/tiskove-centrum/otazky-tydne/platby-zdravotniho-pojisteni-v-roce-2027', '14.12.2026'),
  ('DPP_INSURANCE_THRESHOLD_2027', 'Rozhodný příjem pro účast na pojištění u DPP',
   'Měsíční příjmy ze všech DPP u téhož zaměstnavatele se sčítají. Účast vzniká od 12 500 Kč včetně.',
   'dpp', 'info', '2027-01-01', '2027-12-31', '{"monthly_threshold_czk":12500}',
   'MPSV', 'https://e-sbirka.gov.cz/sb/2026/184?zalozka=text', '184/2026 Sb.')
on conflict (code, valid_from) do update set title=excluded.title, description=excluded.description,
  applies_to=excluded.applies_to, severity=excluded.severity, valid_to=excluded.valid_to,
  parameters=excluded.parameters, authority_name=excluded.authority_name,
  authority_url=excluded.authority_url, source_version=excluded.source_version, active=true, reviewed_at=now();

commit;
