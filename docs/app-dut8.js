import { projectUrl, publishableKey, ownerId } from './supabase-config.js';

const bucket = 'ponte-arquivos';
const maxBytes = 50_000_000;
const pageSize = 100;
const el = id => document.getElementById(id);
let session;
let refreshing;
let busy = false;
let listVersion = 0;

async function loginToken(grant, data) {
  const response = await fetch(projectUrl + '/auth/v1/token?grant_type=' + grant, {
    method: 'POST',
    headers: { apikey: publishableKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  });
  if (!response.ok) {
    throw Error(grant === 'password' ? 'Confira o usuário e a senha.' : 'Sessão expirada. Entre novamente.');
  }
  return response.json();
}

async function storage(path, options = {}) {
  if (!session) throw Error('Entre novamente.');
  if (Date.now() / 1000 >= session.expires_at - 60) {
    const previous = session;
    refreshing ??= loginToken('refresh_token', {
      refresh_token: previous.refresh_token
    }).finally(() => { refreshing = null; });
    const renewed = await refreshing;
    if (session === previous) session = renewed;
  }
  if (!session) throw Error('Entre novamente.');
  const response = await fetch(projectUrl + '/storage/v1/' + path, {
    ...options,
    headers: { ...options.headers, apikey: publishableKey, Authorization: 'Bearer ' + session.access_token }
  });
  if (!response.ok) {
    if (response.status === 401) throw Error('Sessão expirada. Entre novamente.');
    if (response.status === 403) throw Error('Esta conta não tem acesso ao Ponte.');
    if (response.status === 413) throw Error('O arquivo excede o limite de 50 MB.');
    throw Error('O armazenamento não concluiu a operação. Verifique a conexão e a franquia do projeto.');
  }
  return response;
}

function jsonRequest(method, data) {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) };
}

function objectName(name) {
  const bytes = new TextEncoder().encode(name);
  if (bytes.length > 600) throw Error('O nome do arquivo é muito longo. Renomeie o arquivo e tente novamente.');
  const encoded = btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  return crypto.randomUUID() + '_' + encoded;
}

function displayName(key) {
  try {
    const encoded = key.slice(37).replaceAll('-', '+').replaceAll('_', '/');
    return new TextDecoder().decode(Uint8Array.from(atob(encoded), char => char.charCodeAt(0))) || key;
  } catch {
    return key;
  }
}

function objectPath(name) {
  return { key: session.user.id + '/' + name, path: bucket + '/' + session.user.id + '/' + encodeURIComponent(name) };
}

function formatSize(bytes) {
  return new Intl.NumberFormat('pt-BR', {
    style: 'unit', unit: bytes < 1_000_000 ? 'kilobyte' : 'megabyte', maximumFractionDigits: 1
  }).format(bytes < 1_000_000 ? bytes / 1000 : bytes / 1_000_000);
}

async function download(file, name) {
  const { path } = objectPath(file.name);
  const response = await storage('object/authenticated/' + path);
  const url = URL.createObjectURL(new Blob([await response.blob()], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

async function remove(file, name) {
  if (!confirm('Excluir “' + name + '” do Ponte?')) return;
  await storage('object/' + bucket, jsonRequest('DELETE', { prefixes: [objectPath(file.name).key] }));
  await refresh();
}

function fileButton(label, action, file, name) {
  const button = document.createElement('button');
  button.textContent = label;
  button.onclick = async () => {
    button.disabled = true;
    try {
      await action(file, name);
    } catch (error) {
      el('state').textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };
  return button;
}

async function listFiles() {
  const files = [];
  let page;
  do {
    const response = await storage('object/list/' + bucket, jsonRequest('POST', {
      prefix: session.user.id, limit: pageSize, offset: files.length,
      sortBy: { column: 'name', order: 'asc' }
    }));
    page = await response.json();
    files.push(...page);
  } while (page.length === pageSize);
  return files.filter(file => file.id && file.metadata);
}

async function refresh() {
  const call = ++listVersion;
  try {
    const files = await listFiles();
    if (call !== listVersion) return;
    const list = el('list');
    list.replaceChildren();
    if (!files.length) {
      list.innerHTML = '<div class="empty"><strong>Nenhum arquivo disponível</strong>Os arquivos enviados aparecerão aqui.</div>';
      return;
    }
    for (const file of files.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))) {
      const row = document.createElement('div');
      row.className = 'row';
      const info = document.createElement('div');
      const title = document.createElement('strong');
      const meta = document.createElement('small');
      const name = displayName(file.name);
      title.textContent = name;
      meta.textContent = formatSize(file.metadata.size) + ' · ' + new Date(file.created_at).toLocaleString('pt-BR');
      info.append(title, meta);
      row.append(info, fileButton('Baixar', download, file, name), fileButton('Excluir', remove, file, name));
      list.append(row);
    }
  } catch (error) {
    if (call === listVersion) el('list').textContent = error.message;
  }
}

async function send(files) {
  if (busy || !files.length) return;
  busy = true;
  el('pick').disabled = true;
  const progress = el('prog');
  progress.removeAttribute('value');
  let sent = 0;
  const errors = [];
  try {
    for (const file of files) {
      try {
        if (file.size > maxBytes) throw Error('excede o limite de 50 MB');
        const { path } = objectPath(objectName(file.name));
        el('state').textContent = 'Enviando ' + file.name + '…';
        progress.hidden = false;
        await storage('object/' + path, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream', 'x-upsert': 'false' },
          body: file
        });
        sent++;
      } catch (error) {
        errors.push(file.name + ' — ' + error.message);
      }
    }
    if (sent) await refresh();
    const summary = sent === 1 ? '1 arquivo disponível para baixar.' : sent + ' arquivos disponíveis para baixar.';
    el('state').textContent = [sent ? summary : '', ...errors].filter(Boolean).join(' ');
  } finally {
    busy = false;
    el('pick').disabled = false;
    progress.hidden = true;
    el('input').value = '';
  }
}

el('pick').onclick = () => el('input').click();
el('input').onchange = event => send(Array.from(event.target.files));
const drop = el('drop');
drop.ondragover = event => { event.preventDefault(); drop.classList.add('over'); };
drop.ondragleave = () => drop.classList.remove('over');
drop.ondrop = event => {
  event.preventDefault();
  drop.classList.remove('over');
  send(Array.from(event.dataTransfer.files));
};
el('refresh').onclick = refresh;
setInterval(() => { if (session && !document.hidden) refresh(); }, 15_000);

el('credentials').onsubmit = async event => {
  event.preventDefault();
  const button = event.target.querySelector('button');
  button.disabled = true;
  try {
    if (!publishableKey || !ownerId) throw Error('O acesso ao Ponte está em configuração.');
    const username = el('username').value.trim().toUpperCase();
    if (username !== 'DUT8') throw Error('Confira o usuário e a senha.');
    const signedIn = await loginToken('password', {
      email: 'dut8@ponte.example.com', password: el('password').value
    });
    if (signedIn.user.id !== ownerId) throw Error('Esta conta não tem acesso ao Ponte.');
    session = signedIn;
    el('password').value = '';
    el('authStatus').textContent = '';
    el('login').hidden = true;
    el('private').hidden = false;
    el('logout').hidden = false;
    await refresh();
  } catch (error) {
    session = null;
    el('authStatus').textContent = error.message;
  } finally {
    button.disabled = false;
  }
};

el('logout').onclick = async () => {
  if (busy && !confirm('Sair agora pode interromper o envio. Continuar?')) return;
  const current = session;
  session = null;
  if (current) {
    await fetch(projectUrl + '/auth/v1/logout?scope=local', {
      method: 'POST', headers: { apikey: publishableKey, Authorization: 'Bearer ' + current.access_token }
    }).catch(() => {});
  }
  location.reload();
};
