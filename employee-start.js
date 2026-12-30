import { supabase } from './supabase.js'

const form = document.getElementById('start')
const status = document.getElementById('status')
const button = form.querySelector('button')
const token = location.hash.slice(1)
if (token) history.replaceState(null, '', location.pathname)
if (/^[0-9a-f]{64}$/.test(token)) {
  button.disabled = false
} else {
  form.hidden = true
  status.textContent = 'Tento odkaz není úplný. Otevřete původní pozvánku od OLMIKY.'
}

form.addEventListener('submit', async (event) => {
  event.preventDefault()
  button.disabled = true
  status.textContent = 'Připravuji váš účet…'
  try {
    const { data, error } = await supabase.functions.invoke('employee-hiring', {
      body: { ...Object.fromEntries(new FormData(form)), action: 'accept', token },
    })
    if (error) {
      const details = await error.context?.json?.().catch(() => null)
      throw new Error(details?.error || 'Formulář se nepodařilo odeslat. Zkuste to znovu.')
    }
    if (!data?.activation) {
      throw new Error('Účet je připravený. E-mail se zatím nepodařilo odeslat. Zkuste odeslání znovu nebo kontaktujte OLMIKU.')
    }
    status.textContent = ''
    form.reset()
    form.hidden = true
    document.getElementById('heading').textContent = 'Zkontrolujte svůj e-mail.'
    document.getElementById('description').textContent = 'Poslali jsme vám odkaz k nastavení hesla a návod k instalaci. Pokud zprávu nevidíte, zkontrolujte složku s nevyžádanou poštou.'
    document.querySelectorAll('li')[0].removeAttribute('aria-current')
    document.querySelectorAll('li')[1].setAttribute('aria-current', 'step')
  } catch (error) {
    status.textContent = error.message
  } finally {
    button.disabled = false
  }
})
