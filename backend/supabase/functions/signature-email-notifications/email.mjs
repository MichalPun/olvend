const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);

export function signatureEmail({ title, name, roles, expiresAt, appUrl }) {
  const subject = 'V OLVENDU máte dokument k podpisu';
  const url = new URL('mobile.html?section=podpisy', appUrl.endsWith('/') ? appUrl : `${appUrl}/`).href;
  const limit = expiresAt ? new Date(expiresAt).toLocaleString('cs-CZ', {
    timeZone: 'Europe/Prague', dateStyle: 'medium', timeStyle: 'short',
  }) : '';
  const message = 'Dokument najdete v mobilním OLVENDU v sekci Moje → K podpisu a dokumenty.';
  const text = [`Dobrý den,`, '', subject + '.', title, '', ...roles, limit ? `Podepište do ${limit}` : '', '', message, url, '', 'OLMIKA s.r.o.'].join('\n');
  const html = `<!doctype html><html lang="cs"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${subject}</title><body style="margin:0;background:#f2f4f7;color:#182230;font-family:Arial,Helvetica,sans-serif">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f2f4f7"><tr><td align="center" style="padding:28px 14px">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:570px;background:#fff;border:1px solid #e0e5ec;border-radius:16px;text-align:left">
    <tr><td style="padding:19px 26px;background:#fff;border-bottom:1px solid #e0e5ec;border-radius:16px 16px 0 0">
      <table role="presentation" cellspacing="0" cellpadding="0"><tr>
        <td width="40" height="40" align="center" valign="middle" style="width:40px;height:40px;border-radius:10px;background:#d5101a;color:#fff;font-size:22px;font-weight:900"><span aria-hidden="true">O</span></td>
        <td valign="middle" style="padding-left:12px"><div style="font-size:23px;font-weight:800;line-height:1;letter-spacing:-.05em;color:#18202a">OL<span style="color:#d5101a">VEND</span></div>
          <div style="margin-top:4px;color:#667085;font-size:9px;font-weight:800;letter-spacing:.1em;line-height:1.2;text-transform:uppercase">Provozní systém</div></td>
      </tr></table></td></tr>
    <tr><td style="padding:27px 26px 26px"><h1 style="margin:0 0 15px;font-size:27px;line-height:1.15;letter-spacing:-.4px">Dokument čeká na váš podpis</h1>
    <p style="margin:0 0 16px;font-size:15px;line-height:1.55;color:#425066">Dobrý den, v OLVENDU máte nový dokument k podpisu.</p>
    <div style="padding:16px;border:1px solid #dfe5ec;border-radius:10px;background:#f8fafc">
    <strong style="font-size:17px;line-height:1.36">${escape(title)}</strong>
    <p style="margin:11px 0 4px;font-size:12px;color:#425066;font-weight:bold">${roles.length === 1 ? 'Vaše podpisová role' : 'Vaše podpisové role'}</p>
    <ul style="margin:0;padding-left:19px;font-size:14px;line-height:1.55">${roles.map(role => `<li>${escape(role)}</li>`).join('')}</ul>
    ${limit ? `<p style="margin:11px 0 0;font-size:13px;color:#425066">Podepište do <strong>${escape(limit)}</strong></p>` : ''}</div>
    <p style="margin:17px 0 18px;font-size:15px;line-height:1.55;color:#425066">Dokument najdete v mobilním OLVENDU v sekci <strong>Moje → K podpisu a dokumenty</strong>.</p>
    <a href="${escape(url)}" style="display:inline-block;background:#d5101a;color:#fff;border-radius:8px;padding:13px 19px;text-decoration:none;font-size:14px;font-weight:bold">Otevřít OLVEND&nbsp; →</a></td></tr>
    <tr><td style="padding:14px 26px;border-top:1px solid #e0e5ec;color:#536176;font-size:12px">Automatické oznámení od OLMIKA s.r.o.</td></tr>
    </table></td></tr></table></body></html>`;
  return { subject, html, text };
}

export function signedCopyEmail(title) {
  const subject = 'Podepsané vyhotovení smlouvy z OLVENDU';
  const text = `Dobrý den,\n\nv příloze posíláme finální PDF se všemi podpisy: ${title}.\n\nOLMIKA s.r.o.`;
  const html = `<div style="font:15px/1.5 Arial,sans-serif;color:#182230"><p style="font-size:22px;font-weight:bold">OL<span style="color:#d5101a">VEND</span></p><p>Dobrý den,</p><p>v příloze posíláme finální PDF se všemi podpisy.</p><p><strong>${escape(title)}</strong></p><p>OLMIKA s.r.o.</p></div>`;
  return { subject, html, text };
}

export function taxCollectionEmail({ year, appUrl }) {
  const subject = `OLVEND | Doplňte daňové prohlášení na rok ${year}`;
  const url = new URL('mobile.html?section=moje', appUrl.endsWith('/') ? appUrl : `${appUrl}/`).href;
  const message = `V mobilním OLVENDU otevřete Moje → Daňové prohlášení ${year}, vyplňte své údaje a zvolte Odeslat ke kontrole.`;
  const text = `Dobrý den,

${message}

${url}

Děkujeme.
OLMIKA s.r.o.`;
  const html = `<html lang="cs"><meta charset="utf-8"><body style="margin:0;padding:24px;background:#f2f4f7;color:#182230;font:15px/1.5 Arial,sans-serif">
  <table role="presentation" cellspacing="0" cellpadding="0" width="100%" style="max-width:560px;margin:0 auto;background:#fff;border:1px solid #e0e5ec;border-radius:12px">
  <tr><td style="padding:16px 24px;border-bottom:1px solid #e0e5ec;font-size:23px;font-weight:bold">OL<span style="color:#d5101a">VEND</span></td></tr>
  <tr><td style="padding:24px"><h1 style="margin:0 0 16px;font-size:23px">Daňové prohlášení ${escape(year)}</h1>
  <p>Dobrý den,</p><p>${escape(message)}</p>
  <p><a href="${escape(url)}" style="display:inline-block;background:#d5101a;color:white;padding:11px 16px;border-radius:7px;text-decoration:none;font-weight:bold">Otevřít Moje v OLVENDU</a></p>
  <p style="margin-bottom:0">Děkujeme.<br>OLMIKA s.r.o.</p></td></tr></table></body></html>`;
  return { subject, html, text };
}
