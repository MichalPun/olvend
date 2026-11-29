begin;
select set_config('request.jwt.claim.role','service_role',true);

select public.finance_import_card_settlement_v1(91,$payload$
{
  "provider":"global_payments","merchant_id":"728650001","settlement_date":"2026-11-29",
  "period_from":"2026-11-27","period_to":"2026-11-28","transaction_from":"2026-11-27T18:14:00+01:00","transaction_to":"2026-11-28T22:48:00+01:00","payout_reference":"927","bank_account_last4":"8002",
  "currency":"CZK","transaction_count":464,"gross_amount":11264.00,"fee_amount":390.82,
  "dcc_income":0,"chargeback_amount":0,"net_amount":10873.18,"confidence":100,"warnings":[],
  "terminals":[
    {"terminal_id":"582170","transaction_count":20,"gross_amount":544.00,"fee_amount":15.85,"dcc_income":0,"gratuity_amount":0,"net_amount":528.15},
    {"terminal_id":"582171","transaction_count":15,"gross_amount":475.00,"fee_amount":13.34,"dcc_income":0,"gratuity_amount":0,"net_amount":461.66},
    {"terminal_id":"582173","transaction_count":5,"gross_amount":104.00,"fee_amount":4.12,"dcc_income":0,"gratuity_amount":0,"net_amount":99.88},
    {"terminal_id":"582174","transaction_count":1,"gross_amount":10.00,"fee_amount":0.76,"dcc_income":0,"gratuity_amount":0,"net_amount":9.24},
    {"terminal_id":"582175","transaction_count":11,"gross_amount":280.00,"fee_amount":9.38,"dcc_income":0,"gratuity_amount":0,"net_amount":270.62},
    {"terminal_id":"582176","transaction_count":21,"gross_amount":790.00,"fee_amount":19.42,"dcc_income":0,"gratuity_amount":0,"net_amount":770.58},
    {"terminal_id":"582177","transaction_count":8,"gross_amount":200.00,"fee_amount":6.81,"dcc_income":0,"gratuity_amount":0,"net_amount":193.19},
    {"terminal_id":"582179","transaction_count":17,"gross_amount":146.00,"fee_amount":12.76,"dcc_income":0,"gratuity_amount":0,"net_amount":133.24},
    {"terminal_id":"587374","transaction_count":1,"gross_amount":30.00,"fee_amount":0.88,"dcc_income":0,"gratuity_amount":0,"net_amount":29.12},
    {"terminal_id":"587375","transaction_count":9,"gross_amount":160.00,"fee_amount":7.28,"dcc_income":0,"gratuity_amount":0,"net_amount":152.72},
    {"terminal_id":"587376","transaction_count":9,"gross_amount":108.00,"fee_amount":6.93,"dcc_income":0,"gratuity_amount":0,"net_amount":101.07},
    {"terminal_id":"587377","transaction_count":13,"gross_amount":449.00,"fee_amount":11.79,"dcc_income":0,"gratuity_amount":0,"net_amount":437.21},
    {"terminal_id":"587381","transaction_count":9,"gross_amount":144.00,"fee_amount":7.20,"dcc_income":0,"gratuity_amount":0,"net_amount":136.80},
    {"terminal_id":"592144","transaction_count":2,"gross_amount":42.00,"fee_amount":1.65,"dcc_income":0,"gratuity_amount":0,"net_amount":40.35},
    {"terminal_id":"592145","transaction_count":3,"gross_amount":39.00,"fee_amount":2.33,"dcc_income":0,"gratuity_amount":0,"net_amount":36.67},
    {"terminal_id":"592146","transaction_count":4,"gross_amount":98.00,"fee_amount":3.38,"dcc_income":0,"gratuity_amount":0,"net_amount":94.62},
    {"terminal_id":"592149","transaction_count":7,"gross_amount":109.00,"fee_amount":5.57,"dcc_income":0,"gratuity_amount":0,"net_amount":103.43},
    {"terminal_id":"592150","transaction_count":1,"gross_amount":21.00,"fee_amount":0.83,"dcc_income":0,"gratuity_amount":0,"net_amount":20.17},
    {"terminal_id":"596506","transaction_count":6,"gross_amount":80.00,"fee_amount":4.68,"dcc_income":0,"gratuity_amount":0,"net_amount":75.32},
    {"terminal_id":"596512","transaction_count":7,"gross_amount":86.00,"fee_amount":5.40,"dcc_income":0,"gratuity_amount":0,"net_amount":80.60},
    {"terminal_id":"597849","transaction_count":1,"gross_amount":50.00,"fee_amount":1.00,"dcc_income":0,"gratuity_amount":0,"net_amount":49.00},
    {"terminal_id":"597850","transaction_count":10,"gross_amount":269.00,"fee_amount":8.61,"dcc_income":0,"gratuity_amount":0,"net_amount":260.39},
    {"terminal_id":"598503","transaction_count":1,"gross_amount":18.00,"fee_amount":0.81,"dcc_income":0,"gratuity_amount":0,"net_amount":17.19},
    {"terminal_id":"602221","transaction_count":15,"gross_amount":210.00,"fee_amount":11.70,"dcc_income":0,"gratuity_amount":0,"net_amount":198.30},
    {"terminal_id":"602222","transaction_count":1,"gross_amount":14.00,"fee_amount":0.78,"dcc_income":0,"gratuity_amount":0,"net_amount":13.22},
    {"terminal_id":"602223","transaction_count":1,"gross_amount":12.00,"fee_amount":0.77,"dcc_income":0,"gratuity_amount":0,"net_amount":11.23},
    {"terminal_id":"602225","transaction_count":2,"gross_amount":28.00,"fee_amount":1.56,"dcc_income":0,"gratuity_amount":0,"net_amount":26.44},
    {"terminal_id":"602226","transaction_count":5,"gross_amount":50.00,"fee_amount":3.80,"dcc_income":0,"gratuity_amount":0,"net_amount":46.20},
    {"terminal_id":"602227","transaction_count":6,"gross_amount":57.00,"fee_amount":4.54,"dcc_income":0,"gratuity_amount":0,"net_amount":52.46},
    {"terminal_id":"602228","transaction_count":11,"gross_amount":184.00,"fee_amount":8.80,"dcc_income":0,"gratuity_amount":0,"net_amount":175.20},
    {"terminal_id":"604307","transaction_count":27,"gross_amount":474.00,"fee_amount":21.79,"dcc_income":0,"gratuity_amount":0,"net_amount":452.21},
    {"terminal_id":"604308","transaction_count":2,"gross_amount":17.00,"fee_amount":1.50,"dcc_income":0,"gratuity_amount":0,"net_amount":15.50},
    {"terminal_id":"604309","transaction_count":20,"gross_amount":310.00,"fee_amount":15.80,"dcc_income":0,"gratuity_amount":0,"net_amount":294.20},
    {"terminal_id":"604310","transaction_count":6,"gross_amount":87.00,"fee_amount":4.70,"dcc_income":0,"gratuity_amount":0,"net_amount":82.30},
    {"terminal_id":"604311","transaction_count":71,"gross_amount":2348.00,"fee_amount":63.80,"dcc_income":0,"gratuity_amount":0,"net_amount":2284.20},
    {"terminal_id":"604313","transaction_count":35,"gross_amount":1073.00,"fee_amount":30.92,"dcc_income":0,"gratuity_amount":0,"net_amount":1042.08},
    {"terminal_id":"604314","transaction_count":54,"gross_amount":1810.00,"fee_amount":48.66,"dcc_income":0,"gratuity_amount":0,"net_amount":1761.34},
    {"terminal_id":"635459","transaction_count":18,"gross_amount":195.00,"fee_amount":13.77,"dcc_income":0,"gratuity_amount":0,"net_amount":181.23},
    {"terminal_id":"635465","transaction_count":7,"gross_amount":115.00,"fee_amount":5.59,"dcc_income":0,"gratuity_amount":0,"net_amount":109.41},
    {"terminal_id":"635466","transaction_count":2,"gross_amount":28.00,"fee_amount":1.56,"dcc_income":0,"gratuity_amount":0,"net_amount":26.44}
  ]
}
$payload$::jsonb);

update public.finance_document_intake_queue set document_kind='card_settlement',status='card_settlement_imported',
  extraction_confidence=100,warnings='[]'::jsonb,processed_at=now(),error_message=null where id=91;
commit;
