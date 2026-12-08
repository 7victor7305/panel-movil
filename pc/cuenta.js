// Pestaña «Cuenta»: iniciar sesión en Supabase y permitir (o no) usar el panel fuera de casa.
// Habla con el servidor por la misma conexión de la ventana (window.PC).
(() => {
  const $ = (id) => document.getElementById(id);
  const PC = window.PC;
  let st = null, busy = false, seq = 0;
  const waiting = new Map(); // reqId → función que recibe la respuesta

  const LABEL = {
    off: 'Apagado',
    signed_out: 'Falta iniciar sesión',
    connecting: 'Conectando…',
    online: 'En línea por internet',
    offline: 'Sin conexión: se reintentará',
    taken: 'Registrado en otra cuenta',
    error: 'No disponible',
  };

  function ask(msg) {
    return new Promise((resolve) => {
      const reqId = 'cu' + (++seq);
      waiting.set(reqId, resolve);
      if (!PC.send({ ...msg, reqId })) {
        waiting.delete(reqId);
        resolve({ ok: false, message: 'El panel no responde. Espera un momento.' });
      }
    });
  }
  const answer = (m) => { const fn = waiting.get(m.reqId); if (fn) { waiting.delete(m.reqId); fn(m); } };
  PC.on('cloud_result', answer);
  PC.on('pc_error', (m) => { if (waiting.has(m.reqId)) answer({ reqId: m.reqId, ok: false, message: m.message }); });
  PC.on('offline', () => { for (const id of [...waiting.keys()]) answer({ reqId: id, ok: false, message: 'El panel se ha cerrado.' }); });

  PC.on('cloud_status', (m) => { st = m; render(); });

  function render() {
    if (!st) return;
    const signedIn = !!st.email;
    $('cuForm').hidden = signedIn;
    $('cuIn').hidden = !signedIn;
    $('cuWho').textContent = st.email || '';
    $('cuToggle').checked = st.enabled;
    $('cuToggle').disabled = busy;
    const kind = !st.enabled ? 'off' : st.status;
    $('cuState').className = 'cu__state cu__state--' + kind;
    $('cuStateText').textContent = st.enabled && !signedIn ? 'Inicia sesión para empezar' : (LABEL[kind] || kind);
    $('cuDetail').textContent = st.enabled ? st.detail || '' : 'Mientras esté apagado, este ordenador no se conecta a internet para nada de esto.';
    for (const id of ['cuLogin', 'cuSignup', 'cuLogout', 'cuEmail', 'cuPass']) $(id).disabled = busy;
  }

  async function account(type) {
    if (busy) return;
    $('cuError').textContent = '';
    busy = true;
    render();
    const r = await ask({ type, email: $('cuEmail').value, password: $('cuPass').value });
    busy = false;
    if (r.ok) $('cuPass').value = '';
    else $('cuError').textContent = r.message || 'No se ha podido.';
    render();
    if (r.ok && type === 'cloud_logout' && r.message) $('cuDetail').textContent = r.message;
  }

  $('cuForm').addEventListener('submit', (e) => { e.preventDefault(); account('cloud_login'); });
  $('cuSignup').addEventListener('click', () => account('cloud_signup'));

  let armed = false, armTimer = null;
  $('cuLogout').addEventListener('click', () => {
    clearTimeout(armTimer);
    if (!armed) {
      armed = true;
      $('cuLogout').classList.add('armed');
      $('cuLogout').textContent = '¿Seguro? Pulsa otra vez';
      armTimer = setTimeout(disarm, 4000);
      return;
    }
    disarm();
    account('cloud_logout');
  });
  function disarm() {
    armed = false;
    $('cuLogout').classList.remove('armed');
    $('cuLogout').textContent = 'Cerrar sesión';
  }

  $('cuToggle').addEventListener('change', async () => {
    const on = $('cuToggle').checked;
    busy = true;
    render();
    $('cuToggle').checked = on;
    await ask({ type: 'cloud_toggle', on });
    busy = false;
    render();
  });
})();
