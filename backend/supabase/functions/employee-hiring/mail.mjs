const site = 'https://olvend.onrender.com'
const mobileProfile = site + '/mobile.html?section=mzdova-karta'
const mobileApp = site + '/mobile.html'

function employeeCardLink(id, action, value) {
  const url = new URL('payroll-cards.html', site)
  url.searchParams.set('employee', id)
  url.searchParams.set(action, value)
  return url.href
}

const escape = (value) => String(value).replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[character])

function hiringMail(kind, row) {
  const name = [row.first_name, row.last_name].join(' ')
  const agreement = row.employment_kind === 'dpp' ? 'DPP' : 'Pracovní smlouva'
  const messages = {
    activation: {
      subject: 'Vítejte v OLMIKA | Váš účet v OLVENDU',
      badge: 'VÁŠ ÚČET JE PŘIPRAVENÝ',
      heading: 'Vítejte v týmu.',
      body: 'Pro první přihlášení do OLVENDU si nastavte heslo. Použijte stejný e-mail jako ve vstupním formuláři.',
      button: 'Nastavit heslo',
      link: row.activation_link,
      details: [
        ['iPhone', 'Po přihlášení otevřete OLVEND v Safari. Klepněte na Sdílet → Přidat na plochu. Pokud se zobrazí volba Otevřít jako webovou aplikaci, zapněte ji.'],
        ['Android', 'Otevřete OLVEND v Chrome. V nabídce ⋮ zvolte Přidat na plochu → Nainstalovat.']
      ]
    },
    manager: {
      subject: 'OLVEND | Doplňte pracovní podmínky pro ' + name,
      badge: 'NÁSTUP ZAMĚSTNANCE',
      heading: 'Pracovní podmínky čekají na vás.',
      body: name + ' vyplnil(a) vstupní formulář. Otevřete pracovní vztah a zadejte druh práce, místo, nástup, odměnu a rozvrh.',
      button: 'Vyplnit pracovní podmínky',
      link: employeeCardLink(row.employee_id, 'onboarding', '1')
    },
    review: {
      subject: 'OLVEND | ' + name + ' · dokumenty ke kontrole',
      badge: 'NÁSTUP ZAMĚSTNANCE',
      heading: 'Dokumenty čekají na kontrolu.',
      body: agreement + ' a písemná informace jsou připravené. Otevřete mzdovou kartu a zkontrolujte oba návrhy.',
      button: 'Zkontrolovat dokumenty',
      link: employeeCardLink(row.employee_id, 'review', 'documents')
    },
    profile: {
      subject: 'OLVEND | Doplňte údaje pro svůj nástup',
      badge: 'VÁŠ DALŠÍ KROK',
      heading: 'Doplňte svou mzdovou kartu.',
      body: 'Přihlášení se podařilo. Vyplňte údaje pro pracovní smlouvu a mzdy a v aplikaci vyberte Odeslat ke kontrole.',
      button: 'Otevřít mzdovou kartu',
      link: mobileProfile
    }
  }
  const message = messages[kind]
  const detail = message.details?.map(([title, copy]) =>
    '<p style="margin:12px 0;color:#35485d;line-height:1.55"><strong>' + escape(title) + '</strong> · ' + escape(copy) + '</p>'
  ).join('') || ''
  const install = kind === 'activation'
    ? '<div style="background:#eff5fa;padding:18px 22px;margin-top:24px;border-radius:14px"><strong>OLVEND na ploše telefonu</strong>' + detail + '<a href="' + mobileApp + '" style="color:#203b58">Otevřít mobilní OLVEND</a></div>'
    : ''
  const photo = kind === 'activation'
    ? '<td width="90" align="right" valign="middle" style="padding-left:12px"><img src="' + site +
      '/assets/onboarding/olvend-welcome-team.jpg" width="90" height="120" alt="Ilustrační snímek kolegů v provozu" style="display:block;width:90px;height:auto;border-radius:8px;outline:1px solid #6b8198"></td>'
    : ''
  const html = '<!doctype html><html lang="cs"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;background:#eaf0f6;font-family:Arial,sans-serif;color:#14243b">' +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center" style="padding:24px 12px">' +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#fff;border-radius:20px;overflow:hidden">' +
    '<tr><td style="background:#152a42;color:#fff;padding:22px 24px">' +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td valign="middle">' +
    '<p style="font-size:14px;font-weight:bold;margin:0 0 16px"><span style="display:inline-block;background:#e21e36;border-radius:8px;padding:7px 10px;margin-right:8px">O</span> OLVEND</p>' +
    '<p style="color:#c3e1ff;letter-spacing:1.6px;font-size:10px;font-weight:bold;margin:0 0 7px">' + escape(message.badge) + '</p>' +
    '<h1 style="font-size:30px;line-height:1.04;letter-spacing:-.7px;margin:0;color:#fff">' + escape(message.heading) + '</h1></td>' +
    photo + '</tr></table></td></tr>' +
    '<tr><td style="padding:26px 28px"><p style="font-size:16px;line-height:1.55;margin:0 0 22px">' + escape(message.body) + '</p>' +
    '<a style="display:inline-block;padding:14px 20px;border-radius:10px;background:#d71932;color:#fff;text-decoration:none;font-weight:bold" href="' +
    escape(message.link) + '">' + escape(message.button) + '</a>' + install + '</td></tr>' +
    '<tr><td style="padding:16px 28px;color:#52677d;font-size:12px;border-top:1px solid #e6ecf2">OLMIKA s.r.o. · OLVEND</td></tr></table></td></tr></table></body></html>'
  const text = [message.heading, message.body, message.button + '\n' + message.link,
    ...(message.details || []).map(([title, copy]) => title + '\n' + copy), kind === 'activation' ? mobileApp : ''].filter(Boolean).join('\n\n')
  return { subject: message.subject, html, text }
}

export { hiringMail, mobileProfile }
