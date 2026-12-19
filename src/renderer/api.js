let _ctx = null;

export function setPluginContext(ctx) {
  _ctx = ctx;
}

export function getPluginContext() {
  return _ctx;
}

export async function invoke(channel, ...args) {
  if (!_ctx) throw new Error('mir-note plugin context not initialized');
  const res = await _ctx.ipc.invoke(channel, ...args);
  if (res && typeof res === 'object' && 'ok' in res) {
    if (!res.ok) throw new Error(res.error || '操作失败');
    return res.data;
  }
  return res;
}

export function notify(text, type = 'info') {
  try {
    _ctx?.notify?.(text, type);
  } catch {
    // ignore
  }
}

export function openExternal(url) {
  const clean = String(url || '').trim();
  if (!/^(https?:\/\/|mailto:)/i.test(clean)) {
    notify('仅支持打开 http/https/mailto 链接', 'error');
    return;
  }
  try {
    window.electronAPI?.openExternal?.(clean);
  } catch {
    // ignore
  }
}
