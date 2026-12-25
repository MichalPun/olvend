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

## Odesílací brána ISDS pro mzdy

OLVEND předává ověřené XML ČSSZ do konceptu datové zprávy. Uživatel se přihlásí a potvrdí odeslání na portálu ISDS. OLVEND potom načte výsledek odeslání a evidenční číslo zprávy. Přijetí podání ČSSZ se ověřuje samostatně podle protokolu a exportu ze Seznamu zaměstnanců.

1. Použijte migraci `database/payroll_cssz_registration.sql`.
2. V příslušném prostředí správce schránky registruje Odesílací bránu. Pro ostrý OLVEND použijte shodnou návratovou i chybovou adresu `https://olvend.onrender.com/payroll-registration.html` a platnost konceptu 30 minut. Registrace vyžaduje komerční klientský TLS certifikát. Do ISDS nahrajte veřejný certifikát v PEM.
3. Na serveru nastavte `OLVEND_ISDS_MODE=test`, `OLVEND_ISDS_ATS_ID`, `OLVEND_ISDS_CERT_PEM`, `OLVEND_ISDS_KEY_PEM` a `OLVEND_ISDS_TEST_RECIPIENT`. Certifikát a soukromý klíč patří do chráněných proměnných serveru. Režim test posílá pouze pevně dané zkušební XML bez mzdových údajů do schránky veřejného testu.
4. Ve Mzdách otevřete Registrace ČSSZ a použijte tlačítko **Vyzkoušet bránu bez mzdových údajů**. Ověřte přihlášení, potvrzení i zamítnutí konceptu a číslo odeslané zprávy.
5. Pro ostrou bránu nastavte `OLVEND_ISDS_MODE=production`, hodnoty z ostré registrace a `OLVEND_ISDS_CSSZ_PAYER` s desetimístným variabilním symbolem zaměstnavatele. Tlačítko pro předání ověřeného XML je v registracích a v sekci JMHZ. Příjemce je pevně nastavená schránka ČSSZ `5ffu6xk`.

Neznámý výsledek odeslání zkontrolujte ve složce Odeslané zprávy ISDS před dalším pokusem. Při registraci v ISDS zvolte firemní schránku OLMIKA.

[Dokumentace Odesílací brány](https://datovka.gov.cz/info/cs/62.html) · [Podání týkající se evidence zaměstnanců](https://www.cssz.gov.cz/evidence-zamestnancu-prihlaseni-zmena-odhlaseni-)
