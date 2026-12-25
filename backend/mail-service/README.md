# OLVEND Mail Service

Server-side IMAP/SMTP bridge for private Webnode mailboxes in OLVEND.

Required environment variables:

```text
SUPABASE_URL=https://rerjlkrhiytgscjerqgs.supabase.co
SUPABASE_SERVICE_ROLE_KEY=...
MAIL_CREDENTIAL_ENCRYPTION_KEY=<64 hex characters>
MAIL_ALLOWED_ORIGIN=https://olvend.onrender.com
```

Render service settings:

```text
Root Directory: backend/mail-service
Build Command: npm install --omit=dev
Start Command: npm start
```

The encryption key can be generated with `openssl rand -hex 32`.

## Zkouška ISDS s Mobilním klíčem

### Ověření přihlášení do firemní datovky

1. Použijte migraci `database/payroll_cssz_registration.sql`.
2. Ve stávající firemní schránce aktivujte Mobilní klíč. V **Nastavení → Možnosti přihlášení → Přihlášení Mobilním klíčem → Přihlašování ostatních aplikací** vygenerujte přístupové údaje.
3. Do chráněných proměnných serveru nastavte `OLVEND_ISDS_MOBILE_CHECK_USERNAME`, `OLVEND_ISDS_MOBILE_CHECK_CODE` a `OLVEND_ISDS_MOBILE_CHECK_SENDER` s ID firemní schránky.
4. V hlavní navigaci otevřete Datovou schránku, použijte **Ověřit přihlášení do firemní datovky** a potvrďte požadavek na telefonu.

OLVEND zavolá pouze službu `GetOwnerInfoFromLogin` v `db_access.wsdl`, ověří ID firmy a odhlásí se. Historie zaznamená výsledek přihlášení. Pro ověření stačí stávající schránka, komunikační kód a potvrzení na telefonu.

### Zkouška odeslání a doručení v testovacím prostředí

1. Použijte migraci `database/payroll_cssz_registration.sql` a zpřístupněte testovací schránku odesílatele a samostatnou testovací schránku příjemce.
2. Na účtu odesílatele ve [veřejném testu ISDS](https://www.datovka-test.gov.cz/) aktivujte Mobilní klíč. V **Nastavení → Možnosti přihlášení → Přihlášení Mobilním klíčem → Přihlašování ostatních aplikací** vygenerujte přístupové údaje.
3. Na serveru nastavte `OLVEND_ISDS_MOBILE_TEST_USERNAME`, `OLVEND_ISDS_MOBILE_TEST_CODE`, `OLVEND_ISDS_MOBILE_TEST_SENDER` a `OLVEND_ISDS_MOBILE_TEST_RECIPIENT`. Poslední dva údaje jsou ID testovacích schránek. Komunikační kód zadává správce přímo do chráněných proměnných serveru. Heslo do datové schránky se nepoužívá.
4. V hlavní navigaci otevřete Datovou schránku a použijte **Přihlásit se Mobilním klíčem**. Po potvrzení v telefonu ověřte zobrazené ID příjemce a použijte **Odeslat zkušební zprávu**. V historii OLVENDU porovnejte číslo zprávy s číslem ve schránce testovacího příjemce.

Tato zkouška používá pouze veřejný test ISDS a pevně dané fiktivní XML. K odeslání je nutné samostatné potvrzení v OLVENDU. Zdroj přístupu se ověřuje proti nastavené schránce odesílatele. Po pokusu o odeslání se relace odhlásí. Test `node scripts/test-payroll-isds-mobile.mjs` ověřuje oba postupy proti simulovanému ISDS.

[ISDS – přihlášení externích aplikací Mobilním klíčem](https://datovka.gov.cz/info/cs/help/15.3.text.html) · [Technická příloha provozního řádu ISDS](https://datovka.gov.cz/info/cs/62.html)

## Odesílací brána ISDS pro mzdy

OLVEND předává ověřené XML ČSSZ do konceptu datové zprávy. Uživatel se přihlásí a potvrdí odeslání na portálu ISDS. OLVEND potom načte výsledek odeslání a evidenční číslo zprávy. Přijetí podání ČSSZ se ověřuje samostatně podle protokolu a exportu ze Seznamu zaměstnanců.

1. Použijte migraci `database/payroll_cssz_registration.sql`.
2. Pokud testovací schránky ještě nejsou zřízené, držitel nebo oprávněný administrátor v klientském portálu otevře **Nastavení → Pro vývojáře → Zřídit schránku v testovacím prostředí**. Pro zkoušku použijte jednu testovací schránku odesílatele a jinou testovací schránku příjemce. Obě zpřístupněte prvním přihlášením na `https://www.datovka-test.gov.cz`.
3. V testovací schránce odesílatele otevřete **Nastavení → Externí aplikace → Odesílací brána**. Pro tento pilot je název **OLVEND – test mezd**, návratová adresa `https://olvend.onrender.com/payroll-registration.html`, chybová adresa `https://olvend.onrender.com/payroll-registration.html?isds=error` a platnost konceptu 30 minut. Do ISDS vložte veřejnou část komerčního klientského TLS certifikátu v PEM a po registraci zvolte **Možnosti → Aktivovat**. Opište ID aktivní brány (`atsId`).
4. Na serveru nastavte `OLVEND_ISDS_MODE=test`, `OLVEND_ISDS_ATS_ID`, `OLVEND_ISDS_CERT_PEM`, `OLVEND_ISDS_KEY_PEM` a `OLVEND_ISDS_TEST_RECIPIENT` s ID testovacího příjemce. Provozovatel certifikátu vloží soukromý klíč přímo do chráněných proměnných serveru. OLVEND ověřuje platnost certifikátu, možnost klientské autentizace a shodu s klíčem. Přijetí vydavatele a registraci ověří ISDS. Režim test používá pouze fiktivní přílohu a odmítá schránku ČSSZ `5ffu6xk`.
5. V hlavní navigaci otevřete Datovou schránku a použijte tlačítko **Vyzkoušet Odesílací bránu**. Přihlaste se testovacím účtem odesílatele. V prvním průchodu ověřte fiktivní přílohu, potvrďte odeslání a porovnejte číslo zprávy v historii OLVENDU s číslem ve schránce testovacího příjemce. V druhém průchodu koncept odmítněte a ověřte stav odmítnutí bez čísla zprávy.
6. Produkční režim vyžaduje samostatnou ostrou registraci brány. Teprve pro ni použijte `OLVEND_ISDS_MODE=production`, hodnoty z ostré registrace a `OLVEND_ISDS_CSSZ_PAYER` s desetimístným variabilním symbolem zaměstnavatele. Tlačítko pro předání ověřeného XML je v registracích a v sekci JMHZ. Příjemce je pevně nastavená schránka ČSSZ `5ffu6xk`.

Automatizovaný test `node scripts/test-payroll-isds-mtls.mjs` ověřuje skutečné lokální spojení TLS s klientským certifikátem a simulované odpovědi ISDS. K tomu používá dočasnou místní certifikační autoritu, která se nepoužívá ve veřejném testovacím prostředí.

Neznámý výsledek odeslání zkontrolujte ve složce Odeslané zprávy ISDS před dalším pokusem. Při registraci v ISDS zvolte firemní schránku OLMIKA.

[Dokumentace Odesílací brány](https://datovka.gov.cz/info/cs/62.html) · [Podání týkající se evidence zaměstnanců](https://www.cssz.gov.cz/evidence-zamestnancu-prihlaseni-zmena-odhlaseni-)

## Přijaté datové zprávy

Pro schránku nastavte chráněné proměnné `OLVEND_ISDS_INBOX_USERNAME`, `OLVEND_ISDS_INBOX_PASSWORD` a `OLVEND_ISDS_INBOX_SENDER` s ID firemní schránky. Použijte pověřený účet s oprávněním k seznamu a čtení přijatých zpráv. Server ověřuje správné ID schránky přes službu pro údaje o přihlášení a používá TLS s Basic autentizací na oficiálním rozhraní ISDS.

Sekce Přijaté zprávy je přístupná správcům OLVENDU. Seznam se načte výslovnou akcí uživatele. Toto volání vyvolává doručení zpráv podle § 17 odst. 3 zákona č. 300/2008 Sb. Detail nabízí přílohy běžných zpráv, originál ZFO a doručenku ZFO. Velkoobjemové zprávy se v přehledu zobrazí s odkazem na portál ISDS. Obsah přijatých zpráv se zpřístupňuje v prohlížeči pro aktuální práci uživatele.

[Podporované způsoby přihlášení k webovým službám](https://datovka.gov.cz/info/cs/2066.html) · [Provozní řád ISDS a technická příloha](https://datovka.gov.cz/info/cs/62.html)
