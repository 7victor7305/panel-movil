// Pestaña «Cuenta»: iniciar sesión en Supabase y permitir (o no) usar el panel fuera de casa.
// Habla con el servidor por la misma conexión de la ventana (window.PC).
(() => {
  const $ = (id) => document.getElementById(id);
  const PC = window.PC;
  let st = null, busy = false, seq = 0;
  const waiting = new Map(); // reqId → función que recibe la respuesta

  const LABEL = {
    off: 'Desconectado de internet',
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
    // Los tres pasos: cuenta → conectar → en línea
    const on = st.enabled && signedIn;
    const steps = [signedIn, on, on && st.status === 'online'];
    const now = steps.indexOf(false);
    ['cuStep1', 'cuStep2', 'cuStep3'].forEach((id, i) => {
      $(id).className = steps[i] ? 'is-done' : i === now ? 'is-now' : '';
    });
    $('cuStep3').textContent = steps[2] ? 'En línea ✓' : 'En línea';
    const kind = !st.enabled ? 'off' : st.status;
    $('cuState').className = 'cu__state cu__state--' + kind;
    $('cuStateText').textContent = st.enabled && !signedIn ? 'Falta entrar en tu cuenta' : (LABEL[kind] || kind);
    $('cuDetail').textContent = st.enabled ? st.detail || '' : 'Mientras esté desconectado, este ordenador no usa internet para nada de esto.';
    $('cuGo').hidden = on;
    $('cuStop').hidden = !st.enabled;
    $('cuGo').disabled = $('cuStop').disabled = busy;
    if (on) $('cuHint').textContent = '';
    if (pendingGo && signedIn && !st.enabled && !busy) { pendingGo = false; setOnline(true); } // acaba de entrar: paso 2 solo
    if (signedIn) $('cuForgot').hidden = true;
    else if (!$('cuForgot').hidden) $('cuForm').hidden = true; // se está recuperando la contraseña
    for (const id of ['cuLogin', 'cuSignup', 'cuLogout', 'cuLogoutAll', 'cuEmail', 'cuPass', 'cuFGo', 'cuPwGo', 'cuDelete']) $(id).disabled = busy;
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
    if (r.ok && (type === 'cloud_logout' || type === 'cloud_logout_all') && r.message) $('cuDetail').textContent = r.message;
    else if (r.ok && type === 'cloud_logout_all') $('cuDetail').textContent = 'Sesión cerrada en todos tus dispositivos. Cada uno tendrá que volver a entrar.';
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

  // ---------- Cerrar sesión en todos mis dispositivos (dos clics) ----------
  let allArmed = false, allTimer = null;
  function allDisarm() {
    allArmed = false;
    clearTimeout(allTimer);
    $('cuLogoutAll').classList.remove('armed');
    $('cuLogoutAll').textContent = 'Cerrar sesión en todos mis dispositivos';
  }
  $('cuLogoutAll').addEventListener('click', () => {
    if (!allArmed) {
      allArmed = true;
      $('cuLogoutAll').classList.add('armed');
      $('cuLogoutAll').textContent = '¿Cerrar en todos? Pulsa otra vez';
      allTimer = setTimeout(allDisarm, 5000);
      return;
    }
    allDisarm();
    account('cloud_logout_all');
  });

  // ---------- He olvidado mi contraseña ----------
  let step = 1;
  function forgotStep(n) {
    step = n;
    $('cuFStep2').hidden = n === 1;
    $('cuFEmail').readOnly = n === 2;
    $('cuFGo').textContent = n === 1 ? 'Enviar código' : 'Guardar contraseña';
    $('cuForgotLead').innerHTML = n === 1
      ? 'Te mandamos un <b>código de 6 cifras</b> por correo para poner una contraseña nueva.'
      : 'Mira tu correo (también en «Spam») y escribe aquí el código con tu contraseña nueva.';
  }
  $('cuForgotOpen').addEventListener('click', () => {
    $('cuFEmail').value = $('cuEmail').value;
    $('cuFError').textContent = '';
    $('cuFCode').value = $('cuFPass').value = '';
    forgotStep(1);
    $('cuForm').hidden = true;
    $('cuForgot').hidden = false;
    $('cuFEmail').focus();
  });
  $('cuFBack').addEventListener('click', () => {
    if (step === 2) { forgotStep(1); $('cuFError').textContent = ''; return; }
    $('cuForgot').hidden = true;
    $('cuForm').hidden = false;
  });
  $('cuForgot').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    busy = true;
    render();
    $('cuFError').textContent = step === 1 ? 'Enviando…' : 'Guardando…';
    const r = step === 1
      ? await ask({ type: 'cloud_forgot', email: $('cuFEmail').value })
      : await ask({ type: 'cloud_reset', email: $('cuFEmail').value, code: $('cuFCode').value, password: $('cuFPass').value });
    busy = false;
    $('cuFError').textContent = r.ok ? '' : r.message || 'No se ha podido.';
    if (r.ok && step === 1) { forgotStep(2); $('cuFCode').focus(); }
    else if (r.ok) { $('cuFPass').value = ''; $('cuForgot').hidden = true; $('cuOk').textContent = 'Contraseña cambiada. Ya has entrado.'; }
    render();
  });

  // ---------- Cambiar contraseña ----------
  $('cuPwOpen').addEventListener('click', () => {
    $('cuPwForm').hidden = !$('cuPwForm').hidden;
    $('cuPwError').textContent = $('cuOk').textContent = '';
    $('cuPwUser').value = st && st.email || '';
    if (!$('cuPwForm').hidden) $('cuPwOld').focus();
  });
  $('cuPwCancel').addEventListener('click', () => { $('cuPwForm').hidden = true; $('cuPwOld').value = $('cuPwNew').value = ''; });
  $('cuPwForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    busy = true;
    render();
    $('cuPwError').textContent = 'Guardando…';
    const r = await ask({ type: 'cloud_password', current: $('cuPwOld').value, password: $('cuPwNew').value });
    busy = false;
    $('cuPwError').textContent = r.ok ? '' : r.message || 'No se ha podido.';
    if (r.ok) {
      $('cuPwOld').value = $('cuPwNew').value = '';
      $('cuPwForm').hidden = true;
      $('cuOk').textContent = r.message || 'Contraseña cambiada.';
    }
    render();
  });

  // ---------- Borrar mi cuenta (dos clics) ----------
  let delArmed = false, delTimer = null;
  function delDisarm() {
    delArmed = false;
    clearTimeout(delTimer);
    $('cuDelete').classList.remove('armed');
    $('cuDelete').textContent = 'Borrar mi cuenta';
  }
  $('cuDelete').addEventListener('click', async () => {
    if (!delArmed) {
      delArmed = true;
      $('cuDelete').classList.add('armed');
      $('cuDelete').textContent = '¿Borrar la cuenta para siempre? Pulsa otra vez';
      delTimer = setTimeout(delDisarm, 5000);
      return;
    }
    delDisarm();
    busy = true;
    render();
    const r = await ask({ type: 'cloud_delete' });
    busy = false;
    $('cuOk').textContent = '';
    render();
    $('cuDetail').textContent = r.ok
      ? 'Cuenta borrada. Si quieres volver a usarlo fuera de casa, crea una cuenta nueva.'
      : r.message || 'No se ha podido borrar la cuenta.';
  });

  // ---------- «Conectar por internet» paso a paso / «Desconectar de internet» ----------
  let pendingGo = false;
  async function setOnline(on) {
    busy = true;
    render();
    await ask({ type: 'cloud_toggle', on });
    busy = false;
    render();
  }
  $('cuGo').addEventListener('click', () => {
    if (st && st.email) return setOnline(true);
    // Paso 1: falta la cuenta. Al entrar (o crearla), se conecta solo.
    pendingGo = true;
    $('cuHint').textContent = 'Primero entra en tu cuenta (o créala) aquí a la izquierda. Después se conecta solo.';
    $('cuForgot').hidden = true;
    $('cuForm').hidden = false;
    $('cuEmail').focus();
  });
  $('cuStop').addEventListener('click', () => { pendingGo = false; $('cuHint').textContent = ''; setOnline(false); });
})();
