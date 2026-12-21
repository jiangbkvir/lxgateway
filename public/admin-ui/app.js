(() => {
  'use strict';

  const PLATFORM_LABELS = {
    kw: '酷我音乐', kg: '酷狗音乐', tx: 'QQ音乐', wy: '网易云音乐', mg: '咪咕音乐',
    xm: '虾米音乐', qs: '汽水音乐', bili: '哔哩哔哩', ytb: 'YouTube', sd: '汽水音乐（兼容）', joox: 'JOOX', local: '本地音乐'
  };
  const PLATFORM_ORDER = ['kw','kg','tx','wy','mg','xm','qs','bili','ytb','sd','joox'];
  const QUALITYS = ['128k','320k','flac','flac24bit'];
  const PROJECT_LINKS = {
    github: 'https://github.com/jiangbkvir/lxgateway',
    dockerhub: 'https://hub.docker.com/r/jiangbkvir/lxgateway',
    image: 'jiangbkvir/lxgateway',
    upstream: 'https://github.com/guoyue2010/lxmusic-',
    client: 'https://github.com/lyswhut/lx-music-desktop',
  };

  const state = {
    csrf: '',
    username: 'lxgateway',
    loggedIn: false,
    route: normalizePath(location.pathname),
    overview: null,
    sources: [],
    health: {},
    ranking: null,
    updates: [],
    records: [],
    recordStats: null,
    runtime: null,
    selfUpdate: null,
    selfUpdateBusy: false,
    selfUpdatePoll: null,
    sourceUrl: '',
    lanSourceUrl: '',
    lanOrigin: '',
    sourceRoute: '',
    sourceOrigin: '',
    loading: false,
    pageLoading: false,
    toasts: [],
    modal: null,
    drawer: false,
    // page states
    sourcesPlatform: 'kw',
    sourcesQuality: '128k',
    sourcesKeyword: '',
    sourcesFilterType: 'all',
    sourcesTesting: null,
    recordsPlatform: '',
    recordsResult: '',
    recordsKeyword: '',
    configDraft: null,
    configMeta: null,
    originPrompted: false,
  };

  function normalizePath(pathname) {
    let p = String(pathname || '/');
    if (!p.startsWith('/admin')) p = '/admin/';
    p = p.replace(/^\/admin\/?/, '/');
    if (p === '' || p === '/index.html') p = '/';
    if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
    const allowed = ['/', '/sources', '/updates', '/records', '/config', '/about', '/login'];
    return allowed.includes(p) ? p : '/';
  }
  function pagePath(route) { return route === '/' ? '/admin/' : '/admin' + route; }
  function navigate(route, replace) {
    stopSelfUpdatePoll();
    route = normalizePath(route.startsWith('/admin') ? route : ('/admin' + (route.startsWith('/') ? route : '/' + route)));
    state.route = route;
    const url = pagePath(route);
    if (replace) history.replaceState({}, '', url); else history.pushState({}, '', url);
    render();
    void loadRoute();
  }

  function $(sel, root=document) { return root.querySelector(sel); }
  function $$(sel, root=document) { return Array.from(root.querySelectorAll(sel)); }
  function esc(s) {
    return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
  }
  function fmtTime(value, withSeconds=true) {
    if (!value) return '-';
    const d = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(d.getTime())) return String(value);
    const pad = n => String(n).padStart(2,'0');
    const date = `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}${withSeconds ? ':'+pad(d.getSeconds()) : ''}`;
    return `${date} ${time}`;
  }
  function platformLabel(key) { return PLATFORM_LABELS[String(key ?? '')] || String(key || ''); }

  function safeLinkUrl(value) {
    const raw = String(value ?? '').trim();
    if (!/^https?:\/\//i.test(raw)) return '';
    try {
      const parsed = new URL(raw);
      return (parsed.protocol === 'http:' || parsed.protocol === 'https:') ? parsed.href : '';
    } catch { return ''; }
  }

  function renderInlineMarkdown(text) {
    const raw = String(text ?? '');
    const pattern = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\(https?:\/\/[^\s)]+\))/g;
    let html = '';
    let last = 0;
    for (const match of raw.matchAll(pattern)) {
      const index = match.index ?? 0;
      html += esc(raw.slice(last, index));
      const token = match[0];
      if (token.startsWith('`')) {
        html += `<code>${esc(token.slice(1, -1))}</code>`;
      } else if (token.startsWith('**')) {
        html += `<strong>${esc(token.slice(2, -2))}</strong>`;
      } else {
        const link = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(token);
        const safe = link ? safeLinkUrl(link[2]) : '';
        html += link
          ? (safe ? `<a href="${esc(safe)}" target="_blank" rel="noopener noreferrer">${esc(link[1])}</a>` : esc(link[1]))
          : esc(token);
      }
      last = index + token.length;
    }
    return html + esc(raw.slice(last));
  }

  function renderReleaseNotes(markdown) {
    const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n');
    const blocks = [];
    let listType = '';
    let paragraph = [];
    const flushParagraph = () => {
      if (!paragraph.length) return;
      blocks.push(`<p>${paragraph.map(renderInlineMarkdown).join('<br>')}</p>`);
      paragraph = [];
    };
    const closeList = () => {
      if (!listType) return;
      blocks.push(`</${listType}>`);
      listType = '';
    };
    const openList = type => {
      if (listType === type) return;
      closeList();
      blocks.push(`<${type}>`);
      listType = type;
    };
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) {
        flushParagraph();
        closeList();
        continue;
      }
      const heading = /^(#{1,4})\s+(.+)$/.exec(line);
      if (heading) {
        flushParagraph();
        closeList();
        const level = Math.min(heading[1].length + 2, 5);
        blocks.push(`<h${level}>${renderInlineMarkdown(heading[2])}</h${level}>`);
        continue;
      }
      const bullet = /^[-*+]\s+(.+)$/.exec(line);
      if (bullet) {
        flushParagraph();
        openList('ul');
        blocks.push(`<li>${renderInlineMarkdown(bullet[1])}</li>`);
        continue;
      }
      const ordered = /^\d+[.)]\s+(.+)$/.exec(line);
      if (ordered) {
        flushParagraph();
        openList('ol');
        blocks.push(`<li>${renderInlineMarkdown(ordered[1])}</li>`);
        continue;
      }
      closeList();
      paragraph.push(line);
    }
    flushParagraph();
    closeList();
    return blocks.join('');
  }

  function toast(message, type='info') {
    const root = $('#toast-root');
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    root.appendChild(el);
    setTimeout(() => { el.style.opacity='0'; el.style.transition='opacity .2s'; setTimeout(() => el.remove(), 220); }, 2600);
  }

  function openModal(config) { state.modal = config; render(); }
  function closeModal() { state.modal = null; render(); }

  async function apiFetch(url, options={}) {
    const headers = Object.assign({}, options.headers || {});
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (state.csrf) headers['X-CSRF-Token'] = state.csrf;
    const res = await fetch(url, {
      method: options.method || 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const data = await res.json().catch(() => ({ code: 1, message: 'HTTP ' + res.status }));
    if (res.status === 401) {
      state.csrf = ''; state.loggedIn = false;
      if (state.route !== '/login') { state.route = '/login'; history.replaceState({}, '', '/admin/login'); render(); }
    }
    if (res.status === 403 && !data.message) data.message = 'CSRF 校验失败';
    return data;
  }

  async function copyText(text) {
    const value = String(text ?? '');
    if (!value) return false;
    if (navigator.clipboard && window.isSecureContext) {
      try { await navigator.clipboard.writeText(value); return true; } catch {}
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      ta.style.top = '0';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      ta.setSelectionRange(0, value.length);
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      if (ok) return true;
    } catch {}
    return false;
  }

  function selectAddressText() {
    const el = document.querySelector('[data-source-address]');
    if (!el) return;
    el.classList.add('selecting');
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }

  // ---------- data ----------
  async function fetchSession() {
    if (state.csrf) return true;
    try {
      const res = await fetch('/api/admin/session');
      const data = await res.json();
      if (data.code === 0) {
        state.csrf = data.csrf || '';
        state.username = data.username || 'lxgateway';
        state.loggedIn = true;
        return true;
      }
    } catch {}
    state.loggedIn = false;
    return false;
  }

  async function refreshBase() {
    const [overview, sources, updates] = await Promise.all([
      apiFetch('/api/admin/overview'),
      apiFetch('/api/admin/sources'),
      apiFetch('/api/admin/updates'),
    ]);
    if (overview && overview.code === 0) {
      state.overview = overview;
      state.runtime = overview.config || {};
      state.sourceRoute = overview.sourceRoute || '';
      state.sourceUrl = overview.sourceUrl || '';
      state.lanSourceUrl = overview.lanSourceUrl || '';
      state.lanOrigin = overview.lanOrigin || '';
      state.sourceOrigin = (overview.config && overview.config.sourceOrigin) || '';
    }
    if (sources && sources.code === 0) {
      state.sources = sources.sources || [];
      state.health = sources.health || {};
    }
    if (updates && updates.code === 0) {
      state.updates = updates.records || [];
    }
  }

  async function refreshSelfUpdate() {
    const data = await apiFetch('/api/admin/system/update');
    if (data && data.code === 0) {
      state.selfUpdate = data;
      state.selfUpdateBusy = Boolean(data.running);
      return data;
    }
    return null;
  }

  function stopSelfUpdatePoll() {
    if (state.selfUpdatePoll) {
      clearTimeout(state.selfUpdatePoll);
      state.selfUpdatePoll = null;
    }
  }

  function scheduleSelfUpdatePoll(delay = 2500) {
    stopSelfUpdatePoll();
    state.selfUpdatePoll = setTimeout(async () => {
      state.selfUpdatePoll = null;
      const wasBusy = state.selfUpdateBusy;
      try {
        const data = await refreshSelfUpdate();
        if (state.route === '/updates') render();
        if (data && data.running) {
          state.selfUpdateBusy = true;
          scheduleSelfUpdatePoll();
        } else if (wasBusy) {
          // 本进程重启前发出的更新已完成
          state.selfUpdateBusy = false;
          toast('系统更新流程已结束，请刷新确认版本', 'success');
        }
      } catch {
        // 更新时服务会短暂中断，继续重试直到恢复
        scheduleSelfUpdatePoll(3000);
      }
    }, delay);
  }

  async function refreshRanking() {
    const query = new URLSearchParams({ platform: state.sourcesPlatform, quality: state.sourcesQuality });
    const data = await apiFetch('/api/admin/sources?' + query.toString());
    if (data && data.code === 0) {
      state.sources = data.sources || state.sources;
      state.health = data.health || state.health;
      state.ranking = data.ranking || null;
    }
  }

  async function refreshRecords() {
    const params = new URLSearchParams();
    if (state.recordsPlatform) params.set('platform', state.recordsPlatform);
    if (state.recordsResult) params.set('result', state.recordsResult);
    if (state.recordsKeyword) params.set('keyword', state.recordsKeyword);
    const data = await apiFetch('/api/admin/records?' + params.toString());
    if (data && data.code === 0) {
      state.records = data.records || [];
      state.recordStats = data.stats || null;
    }
  }

  async function loadConfigPage() {
    const data = await apiFetch('/api/admin/runtime');
    if (data && data.code === 0) {
      const cfg = Object.assign({}, data.config || {});
      // 留空表示按每次请求动态推断，不再用当前浏览器地址预填，避免把临时地址写进数据库。
      if (!cfg.sourceOrigin) cfg.sourceOrigin = '';
      state.configDraft = cfg;
      state.configMeta = {
        downloadProxyPresets: Array.isArray(data.downloadProxyPresets) ? data.downloadProxyPresets : [],
        defaults: data.defaults || {},
      };
      // 不自动静默保存：首次缺失时由全局弹窗引导确认；这里仅预填充。
    }
  }

  function availablePlatforms() {
    const present = new Set();
    for (const s of state.sources || []) for (const k of Object.keys(s.platforms || {})) present.add(k);
    return PLATFORM_ORDER.filter(p => present.has(p));
  }

  function ensureSourcesPlatform() {
    const avail = availablePlatforms();
    if (!avail.length) return;
    if (!avail.includes(state.sourcesPlatform)) {
      state.sourcesPlatform = avail.find(p => (state.sources||[]).some(s => s.platforms && s.platforms[p])) || avail[0];
    }
  }

  async function maybePromptSourceOrigin() {
    if (state.originPrompted) return;
    if (!state.loggedIn) return;
    if (state.route === '/login') return;
    if (state.sourceOrigin) return;
    state.originPrompted = true;
    const currentOrigin = window.location.origin;
    openModal({
      title: '设置对外访问地址',
      message: '系统未记录对外访问地址。已自动填入当前浏览器地址，请确认协议、域名和端口是否正确。',
      input: true,
      inputValue: currentOrigin,
      placeholder: 'https://example.com:8888',
      confirmText: '保存并使用',
      cancelText: '稍后设置',
      onConfirm: async (value) => {
        const v = String(value || '').trim().replace(/\/+$/, '');
        let ok = false;
        try { const u = new URL(v); ok = /^https?:$/.test(u.protocol) && !!u.host; } catch {}
        if (!ok) { toast('请输入合法的 http(s) 地址', 'error'); return false; }
        const data = await apiFetch('/api/admin/runtime', { method:'PUT', body: { sourceOrigin: v } });
        if (data.code === 0) {
          toast('对外访问地址已保存', 'success');
          await refreshBase();
          render();
          return true;
        }
        toast(data.message || '保存失败', 'error');
        return false;
      }
    });
  }

  // ---------- actions ----------
  async function doLogin(ev) {
    ev.preventDefault();
    const form = ev.target;
    const username = form.username.value.trim();
    const password = form.password.value;
    const errEl = $('#login-error');
    if (!username || !password) { errEl.textContent = '请输入用户名和密码'; errEl.style.display='block'; return; }
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true; btn.textContent = '登录中…';
    errEl.style.display='none';
    try {
      const res = await fetch('/api/admin/login', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ username, password }) });
      const data = await res.json().catch(() => ({ code:1, message:'登录请求失败' }));
      if (data.code === 0) {
        state.csrf = data.csrf || '';
        state.username = username;
        state.loggedIn = true;
        toast('登录成功', 'success');
        history.replaceState({}, '', '/admin/');
        state.route = '/';
        render();
        await loadRoute();
      } else {
        errEl.textContent = data.message || '登录失败';
        errEl.style.display = 'block';
      }
    } finally {
      btn.disabled = false; btn.textContent = '登录';
    }
  }

  async function doLogout() {
    await apiFetch('/api/admin/logout', { method:'POST' });
    state.csrf = '';
    state.loggedIn = false;
    state.overview = null;
    navigate('/login', true);
  }

  function doChangePassword() {
    openModal({
      title: '修改密码',
      message: '请输入新密码（至少 8 位）。',
      input: true,
      inputType: 'password',
      placeholder: '至少 8 位',
      confirmText: '确认修改',
      cancelText: '取消',
      onConfirm: async (value) => {
        const pw = String(value || '');
        if (pw.length < 8) { toast('密码至少 8 位', 'error'); return false; }
        const data = await apiFetch('/api/admin/password', { method:'POST', body:{ password: pw } });
        if (data.code === 0) { toast('密码已修改', 'success'); return true; }
        toast(data.message || '密码修改失败', 'error');
        return false;
      }
    });
  }

  async function doCopyAddress() {
    const addr = state.sourceUrl || '';
    if (!addr) return;
    const ok = await copyText(addr);
    if (ok) {
      toast('音源地址已复制', 'success');
    } else {
      selectAddressText();
      toast('复制失败，请手动复制地址', 'error');
    }
  }

  async function doCopyLanAddress() {
    const addr = state.lanSourceUrl || '';
    if (!addr) return;
    const ok = await copyText(addr);
    if (ok) {
      toast('局域网音源地址已复制', 'success');
    } else {
      const el = document.querySelector('[data-lan-source-address]');
      if (el) {
        el.classList.add('selecting');
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      }
      toast('复制失败，请手动复制地址', 'error');
    }
  }

  async function doSaveSourceName() {
    const input = document.getElementById('overview-source-name');
    if (!input) return;
    const value = String(input.value || '').trim();
    if (!value) { toast('音源名称不能为空', 'error'); input.focus(); return; }
    const btn = document.getElementById('btn-save-source-name');
    if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
    try {
      const result = await apiFetch('/api/admin/runtime', { method:'PUT', body:{ sourceName: value } });
      if (result.code === 0) {
        toast('音源名称已保存，重新下载或导入脚本后生效', 'success');
        await refreshBase();
        render();
      } else {
        toast(result.message || '保存失败', 'error');
        if (btn) { btn.disabled = false; btn.textContent = '保存'; }
      }
    } catch (e) {
      toast('保存失败：' + (e && e.message ? e.message : e), 'error');
      if (btn) { btn.disabled = false; btn.textContent = '保存'; }
    }
  }

  async function doDownloadSource() {
    if (!state.sourceUrl) return;
    try {
      const response = await fetch('/api/admin/source-script', {
        headers: state.csrf ? { 'X-CSRF-Token': state.csrf } : {}
      });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const blob = await response.blob();
      const disposition = response.headers.get('Content-Disposition') || '';
      const matched = /filename="?([^";]+)"?/.exec(disposition);
      const fallback = (state.sourceUrl.split('/').filter(Boolean).pop() || 'source') + '.js';
      const fileName = matched ? matched[1] : fallback;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = fileName;
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
      toast('音源 JS 已下载', 'success');
    } catch (e) {
      toast('下载失败，请刷新后重试', 'error');
    }
  }

  function doRotateRoute() {
    openModal({
      title: '更换音源路由',
      message: '更换后旧音源地址会立即失效，已导入的客户端需要重新导入新地址。',
      confirmText: '确认更换',
      cancelText: '取消',
      danger: true,
      onConfirm: async () => {
        const result = await apiFetch('/api/admin/source-route', { method:'POST', body:{ legacySourceRoute: false } });
        if (result.code === 0) {
          toast('路由已更换，请重新导入客户端音源', 'success');
          await refreshBase();
          render();
          return true;
        }
        toast(result.message || '更换失败', 'error');
        return false;
      }
    });
  }

  // sources actions
  async function doToggleSource(key) {
    const s = (state.sources||[]).find(x => x.key === key);
    if (!s) return;
    const res = await apiFetch('/api/admin/source', { method:'PATCH', body:{ key: s.key, enabled: !s.enabled } });
    if (res.code === 0) {
      toast(s.enabled ? '已停用' : '已启用', 'success');
      await refreshBase();
      await refreshRanking();
      render();
    } else {
      toast(res.message || '操作失败', 'error');
    }
  }

  function openTestModal(key) {
    const s = (state.sources||[]).find(x => x.key === key);
    if (!s) return;
    state.sourcesTesting = { key: s.key, name: s.name, quality: state.sourcesQuality || '128k', result: '', ok: null, info: defaultTestInfo(state.sourcesPlatform) };
    openModal({ kind: 'source-test' });
  }

  function defaultTestInfo(platform) {
    const samples = {
      kw: { songmid: '228908', name: '示例歌曲', singer: '示例歌手' },
      tx: { songmid: '0039MnYb0qxYhV', name: '晴天', singer: '周杰伦' },
      wy: { id: '186016', name: '晴天', singer: '周杰伦' },
    };
    if (samples[platform]) return JSON.stringify(samples[platform], null, 2);
    const fieldMap = { kw:'songmid', kg:'hash', tx:'songmid', wy:'id', mg:'songmid', xm:'songId', qs:'trackId', sd:'trackId', bili:'bvid', ytb:'videoId', joox:'songId' };
    const field = fieldMap[platform] || 'id';
    return JSON.stringify({ [field]: '', name:'', singer:'' }, null, 2);
  }

  async function fillRecentTestInfo() {
    const fieldMap = { kw:'songmid', kg:'hash', tx:'songmid', wy:'id', mg:'songmid', xm:'songId', qs:'trackId', sd:'trackId', bili:'bvid', ytb:'videoId', joox:'songId' };
    const field = fieldMap[state.sourcesPlatform] || 'id';
    try {
      const recent = await apiFetch(`/api/admin/records?platform=${encodeURIComponent(state.sourcesPlatform)}&result=success`);
      const record = (recent.records || [])[0];
      if (record && record.song) {
        state.sourcesTesting.info = JSON.stringify({ [field]: record.song, name: record.name || '', singer: '' }, null, 2);
        toast('已填入该平台最近一次成功的歌曲 ID', 'success');
        render();
        return;
      }
    } catch {}
    const samples = {
      kw: { songmid: '228908', name: '示例歌曲', singer: '示例歌手' },
      tx: { songmid: '0039MnYb0qxYhV', name: '晴天', singer: '周杰伦' },
      wy: { id: '186016', name: '晴天', singer: '周杰伦' },
    };
    if (samples[state.sourcesPlatform]) {
      state.sourcesTesting.info = JSON.stringify(samples[state.sourcesPlatform], null, 2);
      toast('已填入示例，可直接修改为真实歌曲信息', 'success');
    } else {
      state.sourcesTesting.info = JSON.stringify({ [field]: '' }, null, 2);
      toast(`请填写 ${field}，示例 ID 可能随平台变化`, 'info');
    }
    render();
  }

  async function runSourceTest() {
    const t = state.sourcesTesting;
    if (!t) return;
    let info;
    try { info = JSON.parse(t.info); } catch { toast('musicInfo JSON 格式错误', 'error'); return; }
    const btn = document.getElementById('test-run-btn');
    if (btn) { btn.disabled = true; btn.textContent = '测试中…'; }
    try {
      const res = await apiFetch('/api/admin/source/test', { method:'POST', body:{ key: t.key, platform: state.sourcesPlatform, quality: t.quality, info } });
      t.ok = res.code === 0;
      t.result = JSON.stringify(res, null, 2);
      await refreshRanking();
      render();
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '开始测试'; }
    }
  }

  function openUploadModal() {
    state.uploadDraft = { file: null, name: '', busy: false, dragging: false };
    openModal({ kind: 'upload-source' });
  }

  async function doUploadSource() {
    const d = state.uploadDraft;
    if (!d || !d.file) { toast('请选择 .js 音源脚本', 'error'); return; }
    d.busy = true; render();
    try {
      const code = await d.file.text();
      const result = await apiFetch('/api/admin/source/custom', { method:'POST', body:{ code, fileName: d.file.name } });
      if (result.code !== 0) { toast(result.message || '上传失败', 'error'); d.busy = false; render(); return; }
      toast(`已上传：${(result.source && result.source.name) || d.file.name}`, 'success');
      state.uploadDraft = null;
      closeModal();
      await refreshBase();
      await refreshRanking();
      render();
    } catch (e) {
      toast('上传失败：' + (e && e.message ? e.message : e), 'error');
      if (state.uploadDraft) state.uploadDraft.busy = false;
      render();
    }
  }

  function doRemoveCustom(key) {
    const s = (state.sources||[]).find(x => x.key === key);
    if (!s) return;
    openModal({
      title: '删除音源',
      message: `确认删除自定义音源「${s.name}」？`,
      confirmText: '删除',
      cancelText: '取消',
      danger: true,
      onConfirm: async () => {
        const result = await apiFetch('/api/admin/source/custom', { method:'DELETE', body:{ key: s.key } });
        if (result.code === 0) {
          toast('已删除', 'success');
          await refreshBase(); await refreshRanking(); render();
          return true;
        }
        toast(result.message || '删除失败', 'error');
        return false;
      }
    });
  }

  // updates actions
  async function doCheckSelfUpdate() {
    const btn = document.getElementById('btn-check-self-update');
    if (btn) { btn.disabled = true; btn.textContent = '检查中…'; }
    try {
      const result = await apiFetch('/api/admin/system/check', { method:'POST' });
      if (result.code === 0 && result.latest) {
        await refreshSelfUpdate();
        if (!result.latest.version) toast(result.latest.error || '检查更新失败', 'error');
        else if (result.latest.updateAvailable) toast(`发现新版本 ${result.latest.version}`, 'success');
        else toast('当前已是最新版本', 'info');
        render();
      } else {
        toast(result.message || '检查更新失败', 'error');
      }
    } catch (e) {
      toast('检查更新失败：' + (e && e.message ? e.message : e), 'error');
    } finally {
      const el = document.getElementById('btn-check-self-update');
      if (el) { el.disabled = false; el.textContent = '检查更新'; }
    }
  }

  function doApplySelfUpdate() {
    const latest = (state.selfUpdate && state.selfUpdate.latest) || {};
    openModal({
      title: '确认更新系统',
      message: `将从 ${(state.selfUpdate && state.selfUpdate.currentVersion) || '当前版本'} 升级到 ${latest.version || '最新版本'}。更新期间服务会短暂中断，容器会自动重建，数据与音源脚本保持不动。`,
      confirmText: '开始更新',
      cancelText: '取消',
      danger: true,
      onConfirm: async () => {
        try {
          const result = await apiFetch('/api/admin/system/update', { method:'POST' });
          if (result.code !== 0) {
            toast(result.message || '更新启动失败', 'error');
            return false;
          }
          if (result.ok === false) {
            toast(result.error || '更新启动失败', 'error');
            return false;
          }
          state.selfUpdateBusy = true;
          toast('更新助手已启动，服务即将重启', 'success');
          scheduleSelfUpdatePoll(2500);
          render();
          return true;
        } catch (e) {
          // 旧容器被停止时请求可能中断，只要已发出就按更新中处理。
          state.selfUpdateBusy = true;
          scheduleSelfUpdatePoll(2500);
          toast('更新已启动，等待服务恢复…', 'info');
          return true;
        }
      }
    });
  }

  function doRollbackSelfUpdate() {
    openModal({
      title: '确认回滚',
      message: '将停止当前容器并恢复上一个版本的容器。回滚期间服务会短暂中断。',
      confirmText: '回滚',
      cancelText: '取消',
      danger: true,
      onConfirm: async () => {
        try {
          const result = await apiFetch('/api/admin/system/update/rollback', { method:'POST' });
          if (result.code !== 0 || result.ok === false) {
            toast(result.message || result.error || '回滚启动失败', 'error');
            return false;
          }
          state.selfUpdateBusy = true;
          toast('回滚助手已启动，服务即将重启', 'success');
          scheduleSelfUpdatePoll(2500);
          render();
          return true;
        } catch (e) {
          state.selfUpdateBusy = true;
          scheduleSelfUpdatePoll(2500);
          toast('回滚已启动，等待服务恢复…', 'info');
          return true;
        }
      }
    });
  }

  async function doSyncNow() {
    const btn = document.getElementById('sync-now-btn');
    if (btn) { btn.disabled = true; btn.textContent = '同步中…'; }
    try {
      const result = await apiFetch('/api/admin/sync', { method:'POST' });
      if (result.code === 0) {
        const status = result.result && result.result.status;
        toast(status === 'skipped' ? '当前已是最新版本' : '同步完成', 'success');
        await refreshBase();
        render();
      } else {
        toast(result.message || '同步失败', 'error');
      }
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '立即同步'; }
    }
  }

  function doClearUpdates() {
    openModal({
      title: '清空同步日志',
      message: '确认清空全部同步日志？该操作不可恢复。',
      confirmText: '清空',
      cancelText: '取消',
      danger: true,
      onConfirm: async () => {
        const res = await apiFetch('/api/admin/updates/clear', { method:'POST' });
        if (res.code === 0) { toast('同步日志已清空', 'success'); await refreshBase(); render(); return true; }
        toast(res.message || '清空失败', 'error'); return false;
      }
    });
  }

  // records actions
  function doClearRecords() {
    openModal({
      title: '清空记录',
      message: '确认清空全部处理记录？该操作不可恢复。',
      confirmText: '清空',
      cancelText: '取消',
      danger: true,
      onConfirm: async () => {
        const res = await apiFetch('/api/admin/records', { method:'DELETE' });
        if (res.code === 0) { toast('记录已清空', 'success'); await refreshRecords(); render(); return true; }
        toast(res.message || '清空失败', 'error'); return false;
      }
    });
  }

  async function doPruneRecords() {
    const btn = document.getElementById('prune-records-btn');
    if (btn) btn.disabled = true;
    try {
      const res = await apiFetch('/api/admin/records/prune', { method:'POST' });
      if (res.code === 0) { toast('过期记录已清理', 'success'); await refreshRecords(); render(); }
      else toast(res.message || '清理失败', 'error');
    } finally { if (btn) btn.disabled = false; }
  }

  // config actions
  function getConfigDraftFromForm() {
    const g = id => document.getElementById(id);
    const num = (id, fallback=0) => { const v = Number(g(id).value); return Number.isFinite(v) ? v : fallback; };
    const bool = id => !!g(id).checked;
    const str = id => String(g(id).value ?? '');
    return {
      syncIntervalHours: num('cfg-syncIntervalHours', 6),
      syncOnStart: bool('cfg-syncOnStart'),
      sourceOrigin: str('cfg-sourceOrigin').trim(),
      lanOrigin: str('cfg-lanOrigin').trim(),
      obfuscateSource: bool('cfg-obfuscateSource'),
      cacheTtlSeconds: num('cfg-cacheTtlSeconds', 120),
      verifyPlayback: bool('cfg-verifyPlayback'),
      verifyTimeoutMs: num('cfg-verifyTimeoutMs', 5000),
      mediaProxy: bool('cfg-mediaProxy'),
      alwaysHighestQuality: bool('cfg-alwaysHighestQuality'),
      cooldownSeconds: num('cfg-cooldownSeconds', 300),
      failureThreshold: num('cfg-failureThreshold', 3),
      resolveBudgetMs: num('cfg-resolveBudgetMs', 22000),
      requestTimeoutMs: num('cfg-requestTimeoutMs', 15000),
      maxParallelCandidates: num('cfg-maxParallelCandidates', 2),
      hedgeDelayMs: num('cfg-hedgeDelayMs', 350),
      healthScoreHalfLifeHours: num('cfg-healthScoreHalfLifeHours', 72),
      maxRecordAgeDays: num('cfg-maxRecordAgeDays', 30),
      maxRecordRows: num('cfg-maxRecordRows', 50000),
      githubApiUrl: str('cfg-githubApiUrl').trim(),
      githubToken: str('cfg-githubToken'),
      downloadProxyTemplate: str('cfg-downloadProxyTemplate'),
    };
  }

  async function doSaveConfig() {
    const draft = getConfigDraftFromForm();
    const btn = document.getElementById('config-save-btn');
    if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
    try {
      const result = await apiFetch('/api/admin/runtime', { method:'PUT', body: draft });
      if (result.code === 0) {
        toast('配置已保存', 'success');
        await refreshBase();
        await loadConfigPage();
        render();
      } else {
        toast(result.message || '保存失败', 'error');
      }
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '保存'; }
    }
  }

  function doResetDefaults() {
    const defaults = (state.configMeta && state.configMeta.defaults) || {};
    if (!Object.keys(defaults).length) return;
    state.configDraft = Object.assign({}, state.configDraft || {}, defaults);
    toast('已填入数据库默认值，点击「保存」后生效', 'info');
    render();
  }

  function doUseCurrentOrigin() {
    if (!state.configDraft) state.configDraft = {};
    state.configDraft.sourceOrigin = window.location.origin;
    render();
  }
  function doUseSavedOrigin() {
    if (!state.configDraft) state.configDraft = {};
    state.configDraft.sourceOrigin = state.sourceOrigin || '';
    render();
  }
  function isLanLocation(value) {
    try {
      const name = new URL(value).hostname;
      return /^10\./.test(name) || /^192\.168\./.test(name) || /^172\.(1[6-9]|2\d|3[01])\./.test(name);
    } catch {
      return false;
    }
  }
  function doUseCurrentLan() {
    if (!state.configDraft) state.configDraft = {};
    const origin = window.location.origin;
    if (!isLanLocation(origin)) {
      toast('当前页面不是局域网地址，请先用 http://<宿主机IP>:<端口>/admin 打开后台', 'error');
      return;
    }
    state.configDraft.lanOrigin = origin;
    render();
  }
  function doClearLan() {
    if (!state.configDraft) state.configDraft = {};
    state.configDraft.lanOrigin = '';
    render();
  }
  function doFillProxyPresets() {
    const presets = (state.configMeta && state.configMeta.downloadProxyPresets) || [];
    if (!presets.length) return;
    const current = String((state.configDraft && state.configDraft.downloadProxyTemplate) || '').split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
    const set = new Set(current);
    const additions = presets.filter(p => !set.has(p));
    const merged = current.concat(additions);
    state.configDraft.downloadProxyTemplate = merged.join('\n');
    toast(additions.length ? `已追加 ${additions.length} 个常用代理` : '常用代理已全部存在', 'success');
    render();
  }

  // ---------- rendering ----------
  function icon(name) {
    const map = {
      home: '⌂', sources: '♫', updates: '⟳', records: '☰', config: '⚙', about: 'ⓘ', logout: '⎋', key: '⚿', menu: '☰'
    };
    return map[name] || '•';
  }

  function renderShell(content, title) {
    const route = state.route;
    const items = [
      { path:'/', label:'概览', icon:'home' },
      { path:'/sources', label:'音源管理', icon:'sources' },
      { path:'/updates', label:'更新管理', icon:'updates' },
      { path:'/records', label:'处理记录', icon:'records' },
      { path:'/config', label:'运行配置', icon:'config' },
      { path:'/about', label:'关于', icon:'about' },
    ];
    const nav = items.map(it => `
      <button class="menu-item ${route===it.path?'active':''}" data-nav="${it.path}">
        <span class="mi-icon">${icon(it.icon)}</span><span>${esc(it.label)}</span>
      </button>`).join('');
    const brand = `
      <div class="gateway-brand">
        <span class="gateway-logo">LX</span>
        <div><strong>音源聚合网关</strong><small>ADMIN CONSOLE</small></div>
      </div>`;
    return `
    <div class="gateway-shell">
      <aside class="gateway-aside">
        ${brand}
        <nav class="gateway-menu">${nav}</nav>
        <div class="gateway-aside-footer">
          <button class="aside-action" id="btn-change-password"><span class="mi-icon">${icon('key')}</span><span>修改密码</span></button>
          <button class="aside-action" id="btn-logout"><span class="mi-icon">${icon('logout')}</span><span>退出登录</span></button>
        </div>
      </aside>
      <div class="gateway-main">
        <header class="gateway-header">
          <div class="header-title">
            <button class="mobile-menu" id="btn-open-drawer" aria-label="菜单">☰</button>
            <div>
              <h1>${esc(title)}</h1>
              <p>服务端统一调度 · 客户端一次导入</p>
            </div>
          </div>
          <div class="header-actions">
            <a class="header-icon-link" href="${esc(PROJECT_LINKS.github)}" target="_blank" rel="noopener noreferrer" title="GitHub 仓库" aria-label="GitHub 仓库">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 .5C5.73.5.5 5.73.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.7-3.88-1.54-3.88-1.54-.52-1.33-1.28-1.68-1.28-1.68-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.23-1.28-5.23-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11.1 11.1 0 0 1 5.8 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.69 5.4-5.25 5.68.41.35.78 1.05.78 2.12 0 1.53-.01 2.76-.01 3.13 0 .31.21.67.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.73 18.27.5 12 .5z"/></svg>
            </a>
            <span class="tag tag-success header-status">服务运行中</span>
          </div>
        </header>
        <main class="gateway-content">${content}</main>
      </div>
    </div>
    <div class="drawer-mask ${state.drawer?'open':''}" id="drawer-mask"></div>
    <aside class="drawer ${state.drawer?'open':''}" aria-hidden="${state.drawer?'false':'true'}">
      <div class="drawer-head">
        <div class="gateway-brand" style="padding:0"><span class="gateway-logo">LX</span><div><strong>音源聚合网关</strong></div></div>
        <button class="drawer-close" id="btn-close-drawer" aria-label="关闭">×</button>
      </div>
      <nav class="gateway-menu">${nav}</nav>
      <div class="gateway-aside-footer">
        <button class="aside-action" id="btn-change-password-m"><span class="mi-icon">${icon('key')}</span><span>修改密码</span></button>
        <button class="aside-action" id="btn-logout-m"><span class="mi-icon">${icon('logout')}</span><span>退出登录</span></button>
      </div>
    </aside>
    ${renderModal()}`;
  }

  function renderLogin() {
    return `
    <div class="login-bg">
      <div class="login-card">
        <div class="login-brand">
          <span class="gateway-logo">LX</span>
          <h1>LX 音源聚合网关</h1>
        </div>
        <p class="login-subtitle">登录后台，管理音源、运行配置与解析记录</p>
        <form id="login-form" class="login-form">
          <div class="form-item">
            <label class="form-label" for="login-username">用户名</label>
            <input class="input" id="login-username" name="username" autocomplete="username" value="lxgateway" placeholder="lxgateway">
          </div>
          <div class="form-item">
            <label class="form-label" for="login-password">密码</label>
            <input class="input" id="login-password" name="password" type="password" autocomplete="current-password" placeholder="请输入密码">
          </div>
          <div id="login-error" class="login-alert" style="display:none"></div>
          <button class="login-submit" type="submit">登录</button>
        </form>
      </div>
    </div>
    ${renderModal()}`;
  }

  function renderOverview() {
    const o = state.overview || {};
    const cfg = o.config || {};
    const sync = o.sync || {};
    const source = state.sourceUrl || '';
    const lanSource = state.lanSourceUrl || '';
    const syncing = !!(sync.syncing || sync.running);
    const cacheEntries = (o.cache && o.cache.entries) != null ? o.cache.entries : 0;
    return `
    <div class="page-stack">
      <div class="gateway-card hero-card">
        <div class="hero-body">
          <span class="tag tag-success">运行中</span>
          <h2>一个固定地址，持续使用最新音源</h2>
          <p>客户端只需导入一次下方随机地址，服务端自动同步 release、动态排名并执行故障切换。</p>
          <div class="hero-name">
            <label for="overview-source-name">音源名称</label>
            <input id="overview-source-name" value="${esc(cfg.sourceName || 'LX 音源聚合网关')}" maxlength="80" placeholder="例如：家中网关">
            <button class="btn btn-sm" id="btn-save-source-name">保存</button>
          </div>
          <div class="hero-name-hint">部署多台网关时请分别改成不同名称，避免客户端把同名音源判为重复。</div>
          <div class="hero-url">
            <code data-source-address tabindex="0" title="点击可手动选择">${esc(source || '正在获取音源地址…')}</code>
            <button class="btn btn-primary btn-sm" id="btn-copy" ${!source?'disabled':''}>复制</button>
            <button class="btn btn-sm" id="btn-download-js" ${!source?'disabled':''}>下载音源 JS</button>
            <button class="btn btn-sm" id="btn-rotate">更换路由</button>
          </div>
          ${lanSource ? `
          <div class="hero-url hero-url-lan">
            <span class="hero-url-tag">局域网</span>
            <code data-lan-source-address tabindex="0" title="点击可手动选择">${esc(lanSource)}</code>
            <button class="btn btn-sm" id="btn-copy-lan">复制</button>
          </div>
          <div class="hero-name-hint">LX 网页版等由服务器/容器发起的在线导入请用这条局域网地址：容器默认只有 IPv4，公网 IPv6 域名无法访问。</div>` : `
          <div class="hero-name-hint">若要在 LX 网页版里在线导入，请先在局域网内用 <code>http://&lt;宿主机IP&gt;:&lt;映射端口&gt;/admin</code> 打开一次后台，系统会自动记录局域网导入地址。</div>`}
        </div>
      </div>

      <div class="grid-4">
        <div class="stat-card">
          <span class="stat-label">当前版本</span>
          <strong class="stat-value">${esc((o.release && o.release.tag) || '未同步')}</strong>
          <span class="stat-hint">最近一次 release</span>
        </div>
        <div class="stat-card">
          <span class="stat-label">音源总数</span>
          <strong class="stat-value">${Number(o.sources || 0)}</strong>
          <span class="stat-hint">启用 ${Number(o.enabled || 0)} 个</span>
        </div>
        <div class="stat-card">
          <span class="stat-label">同步间隔</span>
          <strong class="stat-value">${esc(String(cfg.syncIntervalHours ?? '-'))} 小时</strong>
          <span class="stat-hint">${cfg.syncOnStart ? '启动时自动检查' : '启动时跳过同步'}</span>
          <div class="stat-times">
            <div><span>上次同步</span><b>${esc(fmtTime(sync.lastSync, false))}</b></div>
            <div><span>下次预计</span><b>${esc(fmtTime(sync.nextSync, false))}</b></div>
          </div>
        </div>
        <div class="stat-card">
          <span class="stat-label">解析缓存</span>
          <strong class="stat-value">${Number(cacheEntries)}</strong>
          <span class="stat-hint">TTL ${Number(cfg.cacheTtlSeconds || 0)} 秒</span>
        </div>
      </div>

      <div class="grid-2">
        <div class="gateway-card">
          <div class="card-header"><div class="card-heading"><div><h2>快速开始</h2><p>导入一次即可，后续更新自动生效</p></div></div></div>
          <div class="card-body">
            <ol class="gateway-steps">
              <li>复制上方随机音源地址，在 LX Music 中在线导入。</li>
              <li>在「音源管理」中启用各平台需要的音源。</li>
              <li>在「音源管理」中上传额外脚本，与自动导入音源一起参与动态排名。</li>
              <li>在「处理记录」中查看每次解析与故障切换详情。</li>
            </ol>
          </div>
        </div>
        <div class="gateway-card">
          <div class="card-header"><div class="card-heading"><div><h2>运行状态</h2><p>调度、缓存与故障切换参数</p></div></div></div>
          <div class="card-body">
            <div class="status-list">
              <div class="status-row"><span>同步状态</span><span class="tag ${syncing?'tag-warning':'tag-success'}">${syncing?'同步中':'空闲'}</span></div>
              <div class="status-row"><span>上次检查</span><b class="small-text">${esc(fmtTime(sync.lastCheck, false))}</b></div>
              <div class="status-row"><span>请求超时</span><b>${esc(String(cfg.requestTimeoutMs ?? '-'))} ms</b></div>
              <div class="status-row"><span>故障冷却</span><b>${esc(String(cfg.cooldownSeconds ?? '-'))} 秒</b></div>
            </div>
          </div>
        </div>
      </div>
    </div>`;
  }

  function rankingMap() {
    const m = new Map();
    for (const it of ((state.ranking && state.ranking.items) || [])) m.set(it.key, it);
    return m;
  }
  function healthOf(key) {
    return (((state.health || {})[key] || {})[state.sourcesPlatform]) || null;
  }
  function rankOf(key) { return rankingMap().get(key); }

  function healthLabel(key) {
    const h = healthOf(key);
    if (!h) return { text:'正常', type:'success' };
    if (h.until && Date.parse(h.until) > Date.now()) return { text:'冷却中', type:'warning' };
    if (h.failures) return { text:`失败 ${h.failures}`, type:'danger' };
    return { text:'正常', type:'success' };
  }
  function rankLabel(key) {
    const r = rankOf(key);
    if (r && r.rank) return `#${r.rank}`;
    if (r && r.skipReason === 'disabled') return '停用';
    if (r && r.skipReason === 'action') return '不支持播放地址';
    if (r && r.skipReason === 'quality') return '音质不匹配';
    if (r && r.skipReason === 'cooldown') return '冷却中';
    return '未排名';
  }
  function successRateOf(key) {
    const h = healthOf(key) || {};
    const s = Number(h.successCount || 0), f = Number(h.failCount || 0), t = s+f;
    return t ? Math.round(s / t * 100) : null;
  }

  function orderedSources() {
    const needle = String(state.sourcesKeyword || '').trim().toLowerCase();
    const map = rankingMap();
    return (state.sources || []).filter(s => {
      if (!s.platforms || !s.platforms[state.sourcesPlatform]) return false;
      if (state.sourcesFilterType === 'auto' && s.type !== 'auto') return false;
      if (state.sourcesFilterType === 'custom' && s.type !== 'custom') return false;
      if (!needle) return true;
      return [s.name,s.author,s.category,s.fileName].join(' ').toLowerCase().includes(needle);
    }).sort((a,b) => {
      const ra = map.get(a.key); const rb = map.get(b.key);
      const la = ra && ra.rank != null ? ra.rank : null;
      const lb = rb && rb.rank != null ? rb.rank : null;
      if (la != null && lb != null) return la - lb;
      if (la != null) return -1;
      if (lb != null) return 1;
      return Number((rb && rb.score) ?? -999) - Number((ra && ra.score) ?? -999);
    });
  }

  function qualityOptions() {
    const values = new Set(QUALITYS);
    for (const s of (state.sources||[])) {
      const qs = (((s.platforms||{})[state.sourcesPlatform]||{}).qualitys) || [];
      for (const q of qs) values.add(q);
    }
    return Array.from(values);
  }

  function renderSources() {
    ensureSourcesPlatform();
    const avail = availablePlatforms();
    const list = orderedSources();
    const qOpts = qualityOptions();
    if (!qOpts.includes(state.sourcesQuality)) state.sourcesQuality = qOpts[0] || '128k';
    const alwaysHighest = state.runtime ? state.runtime.alwaysHighestQuality !== false : true;
    const parallelCount = Number((state.runtime && state.runtime.maxParallelCandidates) ?? 2);
    const parallelDelay = Number((state.runtime && state.runtime.hedgeDelayMs) ?? 350);
    const parallelLabel = parallelCount > 1 ? `并发竞争 ${parallelCount} · 延迟 ${parallelDelay}ms` : '严格串行';

    const rows = list.map(s => {
      const r = rankOf(s.key);
      const h = healthOf(s.key) || {};
      const hl = healthLabel(s.key);
      const rate = successRateOf(s.key);
      const sr = rate == null ? '-' : (rate + '%');
      const avg = h.avgMs ? Math.round(h.avgMs) + 'ms' : '-';
      const last = h.lastSuccess ? fmtTime(h.lastSuccess, false) : '-';
      const qs = (((s.platforms||{})[state.sourcesPlatform]||{}).qualitys) || [];
      const effectiveQuality = alwaysHighest && r && r.effectiveQuality
        ? `<div class="small-text muted" style="margin-top:4px">将使用 ${esc(r.effectiveQuality)}</div>`
        : '';
      const rankCell = (r && r.rank)
        ? `<span class="tag ${r.rank===1?'tag-success':'tag-info'}">${esc(rankLabel(s.key))}</span>`
        : `<span class="muted small-text" title="${esc(rankLabel(s.key))}">—</span>`;
      const enabledBadge = s.enabled ? '<span class="tag tag-success">启用</span>' : '<span class="tag tag-info">停用</span>';
      const typeBadge = (s.type === 'custom' || s.category === '自定义')
        ? '<span class="tag tag-warning">自定义</span>'
        : '<span class="tag tag-primary">自动导入</span>';
      const delBtn = (s.type === 'custom' || s.category === '自定义')
        ? `<button class="btn btn-danger btn-sm" data-del-source="${esc(s.key)}">删除</button>` : '';
      return `
        <tr>
          <td style="text-align:center">${rankCell}</td>
          <td>
            <div class="source-cell">
              <strong>${esc(s.name || '')}</strong>
              <span>${esc(s.version || '—')} · ${esc(s.author || '未知作者')}</span>
              <span>${esc(s.category || '')} / ${esc(s.fileName || '')}</span>
            </div>
          </td>
          <td><div class="tag-stack">${qs.length ? qs.map(q => `<span class="tag tag-info">${esc(q)}</span>`).join('') : '<span class="muted small-text">-</span>'}</div>${effectiveQuality}</td>
          <td class="small-text">${Number((r&&r.score)||0).toFixed ? Number((r&&r.score)||0).toFixed(1) : Number((r&&r.score)||0)}</td>
          <td class="small-text">${esc(sr)}</td>
          <td class="small-text">${Number(h.successCount||0)}</td>
          <td class="small-text">${Number(h.failCount||0)}</td>
          <td class="small-text">${esc(avg)}</td>
          <td class="small-text muted">${esc(last)}</td>
          <td><span class="tag ${hl.type==='success'?'tag-success':hl.type==='warning'?'tag-warning':'tag-danger'}">${esc(hl.text)}</span></td>
          <td>${typeBadge}</td>
          <td>${enabledBadge}</td>
          <td>
            <div class="toolbar-row" style="gap:6px">
              <button class="btn btn-sm" data-toggle-source="${esc(s.key)}">${s.enabled ? '停用' : '启用'}</button>
              <button class="btn btn-sm" data-test-source="${esc(s.key)}">测试</button>
              ${delBtn}
            </div>
          </td>
        </tr>`;
    }).join('');

    return `
    <div class="page-stack">
      <div class="gateway-card">
        <div class="card-body" style="padding-top:20px">
          <div class="platform-filter">
            <span class="filter-label">平台</span>
            <div class="platform-switch">
              ${avail.map(p => `<button class="platform-btn ${state.sourcesPlatform===p?'active':''}" data-platform="${esc(p)}">${esc(platformLabel(p))}</button>`).join('')}
            </div>
          </div>

          <div class="filter-grid">
            <select class="select" id="sources-quality" ${alwaysHighest ? 'disabled title="已开启始终返回最高可用音质"' : ''}>
              ${alwaysHighest
                ? '<option value="">始终最高可用</option>'
                : qOpts.map(q => `<option value="${esc(q)}" ${state.sourcesQuality===q?'selected':''}>按 ${esc(q)}</option>`).join('')}
            </select>
            <select class="select" id="sources-type">
              <option value="all" ${state.sourcesFilterType==='all'?'selected':''}>全部</option>
              <option value="auto" ${state.sourcesFilterType==='auto'?'selected':''}>自动导入</option>
              <option value="custom" ${state.sourcesFilterType==='custom'?'selected':''}>自定义</option>
            </select>
            <input class="input" id="sources-keyword" placeholder="搜索名称、作者、文件" value="${esc(state.sourcesKeyword)}">
            <button class="btn btn-primary" id="btn-open-upload">添加自定义音源</button>
          </div>
          <div class="muted small-text" style="margin-bottom:10px">共 ${list.length} 个音源 · 排名即实际尝试顺序 · ${alwaysHighest ? '始终返回最高可用音质' : `按 ${esc(state.sourcesQuality)} 请求音质匹配`} · ${esc(parallelLabel)}</div>

          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th style="width:78px;text-align:center">排名</th>
                  <th style="min-width:240px">音源</th>
                  <th style="min-width:140px">支持音质</th>
                  <th style="width:80px">评分</th>
                  <th style="width:80px">成功率</th>
                  <th style="width:70px">成功</th>
                  <th style="width:70px">失败</th>
                  <th style="width:90px">平均耗时</th>
                  <th style="width:150px">最近成功</th>
                  <th style="width:90px">健康</th>
                  <th style="width:90px">类型</th>
                  <th style="width:80px">状态</th>
                  <th style="width:180px">操作</th>
                </tr>
              </thead>
              <tbody>
                ${rows || '<tr><td class="empty-cell" colspan="13">暂无匹配音源</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>`;
  }

  function renderSelfUpdateCard() {
    const s = state.selfUpdate || {};
    const latest = s.latest || {};
    const history = Array.isArray(s.history) ? s.history.slice().reverse() : [];
    const logs = Array.isArray(s.logs) ? s.logs.slice(-40) : [];
    const busy = Boolean(s.running || state.selfUpdateBusy);
    const dockerOk = Boolean(s.dockerAvailable);
    const updateAvailable = Boolean(latest.updateAvailable);
    const versionText = s.currentVersion ? esc(s.currentVersion) : '-';
    const latestText = latest.version ? esc(latest.version) : (latest.checkedAt ? '已是最新' : '未检查');
    const latestHint = latest.checkedAt ? `检查于 ${esc(fmtTime(latest.checkedAt, false))}` : '点击「检查更新」获取最新版本';
    const logHtml = logs.length ? logs.map(item => {
      const tone = item.level === 'error' ? 'log-error' : (item.level === 'warn' ? 'log-warn' : '');
      return `<div class="log-line ${tone}"><span class="log-time">${esc(fmtTime(item.time))}</span><span>${esc(item.message)}</span></div>`;
    }).join('') : '<div class="log-empty">暂无自动更新执行日志</div>';
    const releaseBody = typeof latest.body === 'string' ? latest.body.trim() : '';
    const releaseUrl = safeLinkUrl(latest.url);
    const releaseTitle = latest.version ? `v${esc(latest.version)} 更新日志` : '版本更新日志';
    const releaseMeta = latest.publishedAt
      ? `发布于 ${esc(fmtTime(latest.publishedAt, false))}`
      : (latest.checkedAt ? `检查于 ${esc(fmtTime(latest.checkedAt, false))}` : '');
    const releaseNotesHtml = releaseBody
      ? `<div class="release-notes-body">${renderReleaseNotes(releaseBody)}</div>`
      : `<div class="release-notes-empty">${latest.version ? '该版本暂未提供发布说明' : '点击「检查更新」获取最新版本更新日志'}</div>`;
    const releasePanel = `
        <div class="release-notes-panel" style="margin-top:14px">
          <div class="release-notes-head">
            <div>
              <strong>${releaseTitle}</strong>
              ${releaseMeta ? `<span class="release-notes-meta">${releaseMeta}</span>` : ''}
            </div>
            ${releaseUrl ? `<a class="release-link" href="${esc(releaseUrl)}" target="_blank" rel="noopener noreferrer">查看 GitHub Release ↗</a>` : ''}
          </div>
          ${releaseNotesHtml}
        </div>`;
    const historyRows = history.length ? history.map(row => `
      <tr>
        <td>${esc(fmtTime(row.time))}</td>
        <td>${esc(row.fromVersion || '-')}</td>
        <td>${esc(row.toVersion || '-')}</td>
        <td><span class="tag ${row.ok ? 'tag-success' : 'tag-danger'}">${row.ok ? (row.rolledBack ? '已回滚' : '成功') : '失败'}</span></td>
        <td class="small-text muted">${esc(row.error || row.toImage || '-')}</td>
      </tr>`).join('') : '<tr><td class="empty-cell" colspan="5">暂无更新记录</td></tr>';
    return `
    <div class="gateway-card">
      <div class="card-header">
        <div class="card-heading">
          <div>
            <h2>系统更新</h2>
            <p>版本号随镜像构建自动注入，可直接在页面拉取新镜像并重建容器</p>
          </div>
          <div class="toolbar-row">
            <button class="btn" id="btn-check-self-update" ${busy ? 'disabled' : ''}>${busy ? '更新中…' : '检查更新'}</button>
            <button class="btn btn-primary" id="btn-apply-self-update" ${(!dockerOk || !updateAvailable || busy) ? 'disabled' : ''}>立即更新</button>
            <button class="btn btn-ghost" id="btn-rollback-self-update" ${(!dockerOk || busy) ? 'disabled' : ''}>回滚</button>
          </div>
        </div>
      </div>
      <div class="card-body">
        <div class="grid-4" style="grid-template-columns: repeat(4,minmax(0,1fr));">
          <div class="stat-card">
            <span class="stat-label">当前版本</span>
            <strong class="stat-value" style="font-size:20px">${versionText}</strong>
            <span class="stat-hint">运行中的镜像版本</span>
          </div>
          <div class="stat-card">
            <span class="stat-label">最新版本</span>
            <strong class="stat-value" style="font-size:20px">${latestText}</strong>
            <span class="stat-hint">${latestHint}</span>
          </div>
          <div class="stat-card">
            <span class="stat-label">更新状态</span>
            <strong class="stat-value" style="font-size:20px">${busy ? '更新中' : (updateAvailable ? '可更新' : '已最新')}</strong>
            <span class="stat-hint">${s.lastSuccess ? `上次成功：${esc(fmtTime(s.lastSuccess, false))}` : '尚未自动更新过'}</span>
          </div>
          <div class="stat-card">
            <span class="stat-label">Docker 权限</span>
            <strong class="stat-value" style="font-size:20px">${dockerOk ? '可自动更新' : '未挂载 socket'}</strong>
            <span class="stat-hint">${dockerOk ? '已挂载 Docker Socket' : '需挂载 /var/run/docker.sock'}</span>
          </div>
        </div>
        ${s.lastError ? `<div class="inline-alert danger" style="margin-top:14px">上次错误：${esc(s.lastError)}</div>` : ''}
        ${!dockerOk ? `<div class="inline-alert" style="margin-top:14px">未检测到 Docker Socket，自动更新不可用。请在部署时挂载 <code>/var/run/docker.sock:/var/run/docker.sock</code>。容器重建后仍保留数据库与音源脚本卷。</div>` : ''}
        ${busy ? `<div class="inline-alert" style="margin-top:14px"><span class="spin-inline dark"></span>更新助手正在执行，服务会短暂中断，页面会自动重连并刷新状态。</div>` : ''}
        ${releasePanel}
        <div class="section-caption" style="margin-top:14px">自动更新执行日志</div>
        <div class="log-block" style="margin-top:8px">${logHtml}</div>
      </div>
      <div class="card-header" style="border-top:1px solid #f0f2f7">
        <div class="card-heading"><div><h2 style="font-size:15px">更新记录</h2><p>保留最近 20 次自动更新与回滚结果</p></div></div>
      </div>
      <div class="card-body">
        <div class="table-wrap">
          <table>
            <thead><tr><th style="width:170px">时间</th><th style="width:120px">原版本</th><th style="width:120px">目标版本</th><th style="width:100px">结果</th><th>详情</th></tr></thead>
            <tbody>${historyRows}</tbody>
          </table>
        </div>
      </div>
    </div>`;
  }

  function renderUpdates() {
    const o = state.overview || {};
    const logs = state.updates || [];
    const statusTextMap = { success:'成功', failed:'失败', skipped:'已是最新', pending:'进行中' };
    const triggerTextMap = { auto:'自动任务', manual:'手动同步', startup:'项目启动' };
    const statusType = s => s === 'success' ? 'tag-success' : (s === 'failed' ? 'tag-danger' : 'tag-info');
    const triggerType = t => t === 'manual' ? 'tag-warning' : (t === 'startup' ? 'tag-info' : 'tag-primary');
    const rows = logs.map(row => `
      <tr>
        <td>${esc(fmtTime(row.time))}</td>
        <td><span class="tag ${triggerType(row.trigger)}">${esc(triggerTextMap[row.trigger] || '自动任务')}</span></td>
        <td><span class="tag ${statusType(row.status)}">${esc(statusTextMap[row.status] || row.status || '—')}</span></td>
        <td>${esc(row.release || '-')}</td>
        <td class="small-text muted">${row.status === 'success' ? `新增 ${Number(row.added||0)} · 移除 ${Number(row.removed||0)} · 共 ${Number(row.total||0)}` : esc(row.message || '—')}</td>
        <td class="small-text muted">${esc(row.error || row.message || '—')}</td>
      </tr>`).join('');

    return `
    <div class="page-stack">
      ${renderSelfUpdateCard()}
      <div class="gateway-card">
        <div class="card-header">
          <div class="card-heading">
            <div>
              <h2>Release 同步</h2>
              <p>上游仓库：https://github.com/guoyue2010/lxmusic-</p>
            </div>
            <button class="btn btn-primary" id="sync-now-btn">立即同步</button>
          </div>
        </div>
        <div class="card-body">
          <div class="grid-4" style="grid-template-columns: repeat(3,minmax(0,1fr));">
            <div class="stat-card">
              <span class="stat-label">当前版本</span>
              <strong class="stat-value">${esc((o.release && o.release.tag) || '-')}</strong>
              <span class="stat-hint">当前生效快照</span>
            </div>
            <div class="stat-card">
              <span class="stat-label">最后检查</span>
              <strong class="stat-value small-text" style="font-size:18px;margin-top:10px">${esc(fmtTime((o.sync && o.sync.lastCheck)))}</strong>
              <span class="stat-hint">最近成功同步：${esc(fmtTime((o.sync && o.sync.lastSuccessSync)))}</span>
            </div>
            <div class="stat-card">
              <span class="stat-label">下次检查</span>
              <strong class="stat-value small-text" style="font-size:18px;margin-top:10px">${esc(fmtTime((o.sync && o.sync.nextSync)))}</strong>
              <span class="stat-hint">每 ${esc(String((o.config && o.config.syncIntervalHours) ?? '-'))} 小时</span>
            </div>
          </div>
        </div>
      </div>

      <div class="gateway-card">
        <div class="card-header">
          <div class="card-heading">
            <div><h2>同步日志</h2><p>记录新增、移除、保留与失败原因</p></div>
            <div class="toolbar-row">
              <span class="tag tag-info">${logs.length} 条</span>
              <button class="btn btn-danger" id="btn-clear-updates">清空日志</button>
            </div>
          </div>
        </div>
        <div class="card-body">
          <div class="table-wrap">
            <table>
              <thead><tr><th style="width:180px">时间</th><th style="width:110px">同步类型</th><th style="width:100px">状态</th><th style="width:130px">版本</th><th style="width:220px">统计</th><th>详情</th></tr></thead>
              <tbody>${rows || '<tr><td class="empty-cell" colspan="6">暂无同步记录</td></tr>'}</tbody>
            </table>
          </div>
        </div>
      </div>
    </div>`;
  }

  function renderAbout() {
    const version = (state.selfUpdate && state.selfUpdate.currentVersion) || '-';
    const github = PROJECT_LINKS.github;
    const dockerhub = PROJECT_LINKS.dockerhub;
    const image = `${PROJECT_LINKS.image}:latest`;
    return `
    <div class="page-stack">
      <div class="gateway-card hero-card about-hero">
        <div class="hero-body">
          <div class="about-hero-head">
            <span class="gateway-logo about-logo">LX</span>
            <div class="about-title">
              <div class="about-title-row">
                <h2>LX 音源聚合网关</h2>
                <span class="tag tag-success">v${esc(version)}</span>
              </div>
              <p>面向 LX Music 的自定义音源聚合网关。服务端自动同步上游音源、动态排序并执行故障切换，客户端只需导入一次地址，后续无需手动维护音源。</p>
            </div>
          </div>
          <div class="about-badges">
            <span class="about-badge">服务端统一调度</span>
            <span class="about-badge">客户端直连播放</span>
            <span class="about-badge">Docker 一键部署</span>
          </div>
        </div>
      </div>

      <div class="grid-2">
        <div class="gateway-card">
          <div class="card-header">
            <div class="card-heading"><div><h2>项目仓库</h2><p>源码、版本发布与容器镜像地址</p></div></div>
          </div>
          <div class="card-body">
            <div class="about-links">
              <a class="about-link" href="${esc(github)}" target="_blank" rel="noopener noreferrer">
                <span class="about-link-icon">GH</span>
                <span class="about-link-text"><strong>GitHub 仓库</strong><small>${esc(github)}</small></span>
                <span class="about-link-arrow">↗</span>
              </a>
              <a class="about-link" href="${esc(dockerhub)}" target="_blank" rel="noopener noreferrer">
                <span class="about-link-icon">DH</span>
                <span class="about-link-text"><strong>Docker Hub</strong><small>${esc(dockerhub)}</small></span>
                <span class="about-link-arrow">↗</span>
              </a>
            </div>
            <div class="about-image-row">
              <code>docker pull ${esc(image)}</code>
              <button class="btn btn-sm" id="btn-copy-docker-image">复制</button>
            </div>
          </div>
        </div>

        <div class="gateway-card">
          <div class="card-header">
            <div class="card-heading"><div><h2>核心能力</h2><p>一次部署，持续获得可用的音源</p></div></div>
          </div>
          <div class="card-body">
            <ul class="about-features">
              <li><b>自动同步</b><span>定时拉取上游 release，音源更新无需重装客户端。</span></li>
              <li><b>动态排序</b><span>按成功率、响应速度和最近表现自动选择更优音源。</span></li>
              <li><b>故障切换</b><span>解析失败自动尝试下一个音源，并记录失败原因与耗时。</span></li>
              <li><b>在线更新</b><span>后台检测新版本，挂载 Docker Socket 后可直接拉取镜像重建容器。</span></li>
            </ul>
          </div>
        </div>
      </div>

      <div class="gateway-card">
        <div class="card-header">
          <div class="card-heading"><div><h2>项目信息</h2><p>运行版本与技术信息</p></div></div>
        </div>
        <div class="card-body">
          <div class="about-meta-grid">
            <div><span>当前版本</span><b>v${esc(version)}</b></div>
            <div><span>项目作者</span><b>jiangbkvir</b></div>
            <div><span>技术栈</span><b>Node.js · TypeScript · SQLite</b></div>
            <div><span>部署方式</span><b>Docker / Docker Compose</b></div>
          </div>
          <div class="about-related">
            <span>相关项目</span>
            <a href="${esc(PROJECT_LINKS.upstream)}" target="_blank" rel="noopener noreferrer">guoyue2010/lxmusic- 上游音源</a>
            <a href="${esc(PROJECT_LINKS.client)}" target="_blank" rel="noopener noreferrer">LX Music 客户端</a>
          </div>
        </div>
      </div>
    </div>`;
  }

  function attemptText(attempt) {
    const source = String(attempt.sourceKey || '').split('/').pop() || '未知音源';
    const quality = attempt.quality ? ` · ${attempt.quality}` : '';
    const duration = attempt.durationMs != null ? ` · ${attempt.durationMs}ms` : '';
    if (attempt.result === 'success') return `${source} · 成功${quality}${duration}`;
    if (attempt.result === 'cache') return `${source} · 缓存${quality}${duration}`;
    if (attempt.result === 'coalesced') return `${source} · 合并等待结果${duration}`;
    if (attempt.result === 'stale') return `${source} · 缓存失效${duration}`;
    if (attempt.result === 'cooldown') return `${source} · 冷却跳过`;
    return `${source} · ${attempt.error || '失败'}${duration}`;
  }
  function attemptTitle(attempt) {
    return [attempt.sourceKey || '未知音源', attempt.result, attempt.quality ? `音质 ${attempt.quality}` : '', attempt.error || '', attempt.durationMs != null ? `${attempt.durationMs}ms` : ''].filter(Boolean).join(' · ');
  }
  function shortKey(key) { const s = String(key ?? '').split('/').pop(); return s || '—'; }
  function recordQualityHtml(row) {
    const requested = String(row.quality || '');
    const actual = String(row.actualQuality || '');
    if (!requested && !actual) return '<span class="muted small-text">—</span>';
    const changed = requested && actual && requested !== actual;
    const label = changed ? `${requested} → ${actual}` : (actual || requested);
    const title = `请求音质：${requested || '—'} · 实际音质：${actual || '—'}`;
    return `<span class="tag ${changed ? 'tag-warning' : 'tag-info'}" title="${esc(title)}">${esc(label)}</span>`;
  }

  function renderRecords() {
    const records = state.records || [];
    const stats = state.recordStats;
    const clientTypeLabels = {
      'lx-music': 'LX Music',
      desktop: '桌面客户端',
      android: 'Android',
      ios: 'iOS',
      harmony: '鸿蒙',
      mobile: '移动客户端',
      browser: '浏览器',
      script: '脚本请求',
      other: '其他客户端',
      unknown: '未知客户端',
      'admin-test': '后台测试',
    };
    const statCards = stats ? `
      <div class="grid-4">
        <div class="stat-card">
          <span class="stat-label">服务请求</span>
          <strong class="stat-value">${Number(stats.total || 0)}</strong>
          <span class="stat-hint">成功 ${Number(stats.success || 0)} · 失败 ${Number(stats.failed || 0)}</span>
        </div>
        <div class="stat-card">
          <span class="stat-label">独立 IP</span>
          <strong class="stat-value">${Number(stats.uniqueIps || 0)}</strong>
          <span class="stat-hint">按当前记录中的客户端地址去重</span>
        </div>
        <div class="stat-card">
          <span class="stat-label">客户端用户</span>
          <strong class="stat-value">${Number(stats.uniqueUsers || 0)}</strong>
          <span class="stat-hint">按客户端类型 + IP 去重，不含后台测试</span>
        </div>
        <div class="stat-card">
          <span class="stat-label">使用音源</span>
          <strong class="stat-value">${Number(stats.sourceCount || 0)}</strong>
          <span class="stat-hint">实际使用的音源脚本数，不含后台测试</span>
        </div>
      </div>
      <div class="grid-2">
        <div class="gateway-card">
          <div class="card-header"><div class="card-heading"><div><h2>使用来源</h2><p>客户端类型与独立 IP 分布</p></div></div></div>
          <div class="card-body">
            <div class="status-list">
              ${(stats.clientTypes || []).map(item => `
                <div class="status-row">
                  <span>${esc(clientTypeLabels[item.name] || item.name)}</span>
                  <b>${Number(item.requests || 0)} 次 · ${Number(item.ips || 0)} IP · ${Number(item.users || 0)} 用户</b>
                </div>`).join('') || '<div class="status-row"><span>暂无客户端数据</span><b>0 次 · 0 IP · 0 用户</b></div>'}
            </div>
          </div>
        </div>
        <div class="gateway-card">
          <div class="card-header"><div class="card-heading"><div><h2>音源使用</h2><p>音源脚本请求次数与覆盖 IP</p></div></div></div>
          <div class="card-body">
            <div class="status-list">
              ${(stats.sourceKeys || []).slice(0, 6).map(item => `
                <div class="status-row">
                  <span title="${esc(item.name)}">${esc(shortKey(item.name))}</span>
                  <b>${Number(item.success || 0)}/${Number(item.requests || 0)} 成功 · ${Number(item.ips || 0)} IP</b>
                </div>`).join('') || '<div class="status-row"><span>暂无音源数据</span><b>0/0 成功 · 0 IP</b></div>'}
            </div>
          </div>
        </div>
      </div>` : '';
    const rows = records.map(row => {
      const attempts = (row.attempts || []).map(a => {
        const t = a.result === 'success' ? 'tag-success' : (a.result === 'cache' || a.result === 'coalesced') ? 'tag-info' : (a.result === 'cooldown' || a.result === 'stale') ? 'tag-warning' : 'tag-danger';
        return `<span class="tag ${t}" title="${esc(attemptTitle(a))}">${esc(attemptText(a))}</span>`;
      }).join('');
      return `
        <tr>
          <td class="small-text muted">${esc(fmtTime(row.time))}</td>
          <td><span class="tag tag-info">${esc(platformLabel(row.source))}</span></td>
          <td><div class="source-cell"><strong>${esc(row.name || row.song || '未命名')}</strong><span>${esc(row.song || row.id || '')}</span></div></td>
          <td class="small-text muted"><span class="tag tag-info">${esc(clientTypeLabels[row.clientType] || row.clientType || '未知')}</span><div style="margin-top:4px">${esc(row.clientIp || '—')}</div></td>
          <td>${recordQualityHtml(row)}</td>
          <td><div class="attempt-list">${attempts || '<span class="muted small-text">-</span>'}</div></td>
          <td>
            <span class="tag ${row.success ? 'tag-success' : 'tag-danger'}">${row.success ? '成功' : '失败'}</span>
            <div class="small-text muted" title="${esc(row.sourceKey || '—')}" style="margin-top:4px">${esc(shortKey(row.sourceKey))}</div>
            ${row.success ? `<div class="small-text muted">${esc(row.urlHost || '—')}${row.contentType ? ` · ${esc(row.contentType)}` : ''}${row.cached ? ' · 缓存' : ''}</div>` : ''}
          </td>
          <td class="small-text">${Number(row.durationMs || 0)} ms</td>
        </tr>`;
    }).join('');

    return `
    <div class="page-stack">
      ${statCards}
      <div class="gateway-card">
        <div class="card-header">
          <div class="card-heading">
            <div><h2>处理记录</h2><p>记录候选尝试、失败原因、最终成功源与耗时</p></div>
            <div class="toolbar-row">
              <button class="btn" id="prune-records-btn">清理过期</button>
              <button class="btn btn-danger" id="clear-records-btn">清空</button>
            </div>
          </div>
        </div>
        <div class="card-body">
          <div class="filter-grid compact">
            <select class="select" id="records-platform">
              <option value="">全部平台</option>
              ${PLATFORM_ORDER.map(p => `<option value="${p}" ${state.recordsPlatform===p?'selected':''}>${esc(platformLabel(p))}</option>`).join('')}
            </select>
            <select class="select" id="records-result">
              <option value="" ${state.recordsResult===''?'selected':''}>全部结果</option>
              <option value="success" ${state.recordsResult==='success'?'selected':''}>成功</option>
              <option value="failed" ${state.recordsResult==='failed'?'selected':''}>失败</option>
            </select>
            <input class="input" id="records-keyword" placeholder="歌曲、来源、错误关键词" value="${esc(state.recordsKeyword)}">
            <button class="btn btn-primary" id="btn-query-records">查询</button>
          </div>

          <div class="table-wrap">
            <table>
              <thead><tr><th style="width:180px">时间</th><th style="width:90px">平台</th><th style="min-width:190px">歌曲</th><th style="width:120px">来源</th><th style="width:150px">音质（请求 → 实际）</th><th style="min-width:320px">尝试链</th><th style="width:210px">结果</th><th style="width:90px">耗时</th></tr></thead>
              <tbody>${rows || '<tr><td class="empty-cell" colspan="8">暂无记录</td></tr>'}</tbody>
            </table>
          </div>
        </div>
      </div>
    </div>`;
  }

  const CONFIG_HELP = {
    syncIntervalHours: '每隔多少小时检查一次上游最新 release；只有版本变化才会重新下载和解压。',
    syncOnStart: '服务启动后立即检查一次上游版本；关闭则等到下一个定时周期。',
    cacheTtlSeconds: '同一平台、歌曲和音质的成功结果在此时长内优先复用，减少重复请求；0 表示关闭缓存。',
    maxRecordAgeDays: '处理记录和更新记录超过该天数后自动清理，避免 SQLite 持续膨胀。',
    maxRecordRows: '处理记录最多保留多少条；超过后自动删除最旧记录，0 表示仅按天数清理。',
    verifyPlayback: '已强制开启：返回地址前会读取真实音频字节，过滤网页/JSON 伪装的 audio/*、空响应、403/404 等“假成功”；历史配置开关仅保留兼容。',
    verifyTimeoutMs: '单个播放地址探测的最长等待时间，超时视为该候选失败并继续尝试下一个音源。',
    cacheRevalidate: '缓存地址返回前会再次轻量探测；地址失效时删除缓存并自动重新选择音源。',
    sourceOrigin: '可选兜底地址。留空时按实际访问的协议、域名和端口动态生成；反代未透传端口时，会从后台访问地址自动记住同域名端口。仅当网关只能通过容器内网或 127.0.0.1 被访问时才需要手动填写，例如 https://example.com:8888。',
    lanOrigin: '可选。供 LX 网页版等由服务器/容器发起导入的场景使用，例如 http://192.168.1.119:9530。留空时，用局域网 IP 打开一次后台会自动记录。容器默认没有 IPv6，因此公网 IPv6 域名在容器内无法导入。',
    obfuscateSource: '开启后音源 JS 主体会被混淆，LX 元数据注释仍保持明文；关闭后直接输出明文脚本，方便检查请求地址。',
    mediaProxy: '客户端播放网关短链，由服务端带 Range 和平台 Referer 转发；可解决防盗链、IP 绑定和地址过期。关闭后返回上游直链。',
    alwaysHighestQuality: '开启后忽略客户端请求音质，优先选择支持最高音质的音源并返回实际音质；关闭后按客户端请求的音质优先匹配，缺失时沿用就近降级逻辑。',
    autoRank: '服务端按音质匹配、成功率、最近成功时间和平均耗时实时决定尝试顺序。',
    maxParallelCandidates: '首个候选失败后最多同时启动多少个候选救场；数值越大恢复越快，但上游压力也越大，1 表示串行。',
    hedgeDelayMs: '并发救场时相邻候选的启动间隔，避免同时打满上游；0 表示同时发起。',
    healthScoreHalfLifeHours: '健康评分的半衰期；越小越偏向最近表现，越大越重视长期稳定。',
    cooldownSeconds: '音源连续失败达到阈值后暂停参与排序的时长；冷却结束后自动恢复试用。',
    failureThreshold: '连续失败多少次后进入冷却；期间任意一次成功会清零连续失败计数。',
    requestTimeoutMs: '单个音源脚本执行一次请求的最长等待时间，超时后切换到下一个候选。',
    resolveBudgetMs: '一次客户端解析的总时长上限；超过后不再启动新候选，尽快返回已有结果或失败。',
    githubApiUrl: '网关从这里查询 guoyue2010/lxmusic- 的最新 release，决定下载哪个版本；已固定以避免误配置。',
    githubToken: 'GitHub 个人访问令牌（PAT），用于提升 release API 配额；需具备 public_repo 或 repo 权限。保存后同步立即使用，已配置时接口只返回掩码，不会回显明文。',
    downloadProxyTemplate: '一行一个 GitHub 下载代理，支持 {url} 占位符；下载按“直连 → 第 1 行 → 第 2 行 …”轮询，单个代理 15 秒无响应即跳过。',
  };

  function renderConfig() {
    const c = state.configDraft || {};
    const meta = state.configMeta || { downloadProxyPresets: [], defaults: {} };
    const proxyLines = String(c.downloadProxyTemplate || '').split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
    const val = (k, d='') => (c[k] === undefined || c[k] === null) ? d : c[k];
    const checked = k => c[k] ? 'checked' : '';
    const alwaysHighest = c.alwaysHighestQuality !== false;
    return `
    <div class="page-stack">
      <div class="gateway-card">
        <div class="card-header">
          <div class="card-heading">
            <div>
              <h2>运行配置</h2>
              <p>以下值保存在 SQLite，服务启动和运行时优先读取数据库</p>
            </div>
            <div class="header-actions">
              <button class="btn" id="config-reset-btn">恢复默认</button>
              <button class="btn btn-primary" id="config-save-btn">保存</button>
            </div>
          </div>
        </div>
        <div class="card-body">
          <div class="form-grid">
            <div class="form-item full">
              <label class="form-label" for="cfg-sourceOrigin">访问来源地址</label>
              <input class="input" id="cfg-sourceOrigin" value="${esc(val('sourceOrigin',''))}" placeholder="留空自动识别，例如：https://example.com:8888">
              <div class="source-origin-actions">
                <button class="btn btn-sm" id="btn-use-current-origin" type="button">使用当前地址</button>
                <button class="btn btn-sm" id="btn-use-saved-origin" type="button">使用数据库值</button>
              </div>
              <div class="form-hint">${esc(CONFIG_HELP.sourceOrigin)}</div>
            </div>
            <div class="form-item full">
              <label class="form-label" for="cfg-lanOrigin">局域网访问地址（可选）</label>
              <input class="input" id="cfg-lanOrigin" value="${esc(val('lanOrigin',''))}" placeholder="留空自动记录，例如：http://192.168.1.119:9530">
              <div class="source-origin-actions">
                <button class="btn btn-sm" id="btn-use-current-lan" type="button">使用当前局域网地址</button>
                <button class="btn btn-sm" id="btn-clear-lan" type="button">清空</button>
              </div>
              <div class="form-hint">${esc(CONFIG_HELP.lanOrigin)}</div>
            </div>
          </div>

          <div class="config-alert">${alwaysHighest
            ? '始终返回最高可用音质：忽略客户端请求音质，优先选择支持最高音质的音源；解析响应、日志与处理记录会同步显示实际音质。'
            : '按客户端请求音质匹配：优先选择支持该音质的音源；请求音质不可用时自动选择最接近且可播放的音质，解析响应与处理记录会显示请求音质和实际音质。'}</div>

          <div class="form-grid">
            <div class="form-item">
              <label class="form-label">音源脚本加密（混淆）</label>
              <div class="switch-row">
                <label class="switch"><input type="checkbox" id="cfg-obfuscateSource" ${checked('obfuscateSource')}><span class="switch-slider"></span></label>
              </div>
              <div class="form-hint">${esc(CONFIG_HELP.obfuscateSource)}</div>
            </div>
          </div>

          <div class="form-grid cols-4" style="margin-top:14px">
            <div class="form-item">
              <label class="form-label" for="cfg-syncIntervalHours">定时同步间隔（小时）</label>
              <input class="input" id="cfg-syncIntervalHours" type="number" min="1" max="168" value="${esc(val('syncIntervalHours',6))}">
              <div class="form-hint">${esc(CONFIG_HELP.syncIntervalHours)}</div>
            </div>
            <div class="form-item">
              <label class="form-label">启动同步</label>
              <div class="switch-row"><label class="switch"><input type="checkbox" id="cfg-syncOnStart" ${checked('syncOnStart')}><span class="switch-slider"></span></label></div>
              <div class="form-hint">${esc(CONFIG_HELP.syncOnStart)}</div>
            </div>
            <div class="form-item">
              <label class="form-label" for="cfg-cacheTtlSeconds">解析缓存 TTL（秒）</label>
              <input class="input" id="cfg-cacheTtlSeconds" type="number" min="0" max="3600" value="${esc(val('cacheTtlSeconds',120))}">
              <div class="form-hint">${esc(CONFIG_HELP.cacheTtlSeconds)}</div>
            </div>
            <div class="form-item">
              <label class="form-label" for="cfg-maxRecordAgeDays">处理记录保留天数</label>
              <input class="input" id="cfg-maxRecordAgeDays" type="number" min="1" max="3650" value="${esc(val('maxRecordAgeDays',30))}">
              <div class="form-hint">${esc(CONFIG_HELP.maxRecordAgeDays)}</div>
            </div>
            <div class="form-item">
              <label class="form-label" for="cfg-maxRecordRows">处理记录最大条数</label>
              <input class="input" id="cfg-maxRecordRows" type="number" min="100" max="2000000" step="1000" value="${esc(val('maxRecordRows',50000))}">
              <div class="form-hint">${esc(CONFIG_HELP.maxRecordRows)}</div>
            </div>
          </div>

          <div class="form-grid cols-3" style="margin-top:14px">
            <div class="form-item">
              <label class="form-label">校验播放地址</label>
              <div class="switch-row"><label class="switch"><input type="checkbox" id="cfg-verifyPlayback" ${checked('verifyPlayback')} disabled><span class="switch-slider"></span></label></div>
              <div class="form-hint">${esc(CONFIG_HELP.verifyPlayback)}</div>
            </div>
            <div class="form-item">
              <label class="form-label" for="cfg-verifyTimeoutMs">播放校验超时（毫秒）</label>
              <input class="input" id="cfg-verifyTimeoutMs" type="number" min="500" max="20000" step="500" value="${esc(val('verifyTimeoutMs',5000))}">
              <div class="form-hint">${esc(CONFIG_HELP.verifyTimeoutMs)}</div>
            </div>
            <div class="form-item">
              <label class="form-label">缓存命中校验</label>
              <div class="switch-row"><span class="tag tag-info">自动执行</span></div>
              <div class="form-hint">${esc(CONFIG_HELP.cacheRevalidate)}</div>
            </div>
          </div>

          <div class="form-grid" style="margin-top:14px">
            <div class="form-item">
              <label class="form-label">媒体代理</label>
              <div class="switch-row"><label class="switch"><input type="checkbox" id="cfg-mediaProxy" ${checked('mediaProxy')}><span class="switch-slider"></span></label></div>
              <div class="form-hint">${esc(CONFIG_HELP.mediaProxy)}</div>
            </div>
            <div class="form-item">
              <label class="form-label">始终返回最高可用音质</label>
              <div class="switch-row"><label class="switch"><input type="checkbox" id="cfg-alwaysHighestQuality" ${alwaysHighest ? 'checked' : ''}><span class="switch-slider"></span></label></div>
              <div class="form-hint">${esc(CONFIG_HELP.alwaysHighestQuality)}</div>
            </div>
          </div>

          <div class="form-grid cols-3" style="margin-top:14px">
            <div class="form-item">
              <label class="form-label">自动排序</label>
              <div class="switch-row"><span class="tag tag-success">自动排序（固定）</span></div>
              <div class="form-hint">${esc(CONFIG_HELP.autoRank)}</div>
            </div>
            <div class="form-item">
              <label class="form-label" for="cfg-maxParallelCandidates">并发竞争候选数</label>
              <input class="input" id="cfg-maxParallelCandidates" type="number" min="1" max="8" value="${esc(val('maxParallelCandidates',2))}">
              <div class="form-hint">${esc(CONFIG_HELP.maxParallelCandidates)}</div>
            </div>
            <div class="form-item">
              <label class="form-label" for="cfg-hedgeDelayMs">后续候选延迟（毫秒）</label>
              <input class="input" id="cfg-hedgeDelayMs" type="number" min="0" max="10000" step="50" value="${esc(val('hedgeDelayMs',350))}">
              <div class="form-hint">${esc(CONFIG_HELP.hedgeDelayMs)}</div>
            </div>
          </div>

          <div class="form-grid" style="margin-top:14px">
            <div class="form-item full">
              <label class="form-label" for="cfg-healthScoreHalfLifeHours">健康评分半衰期（小时）</label>
              <input class="input" id="cfg-healthScoreHalfLifeHours" type="number" min="1" max="720" value="${esc(val('healthScoreHalfLifeHours',72))}">
              <div class="form-hint">${esc(CONFIG_HELP.healthScoreHalfLifeHours)}</div>
            </div>
          </div>

          <div class="form-grid cols-4" style="margin-top:14px">
            <div class="form-item">
              <label class="form-label" for="cfg-cooldownSeconds">故障冷却（秒）</label>
              <input class="input" id="cfg-cooldownSeconds" type="number" min="0" max="86400" value="${esc(val('cooldownSeconds',300))}">
              <div class="form-hint">${esc(CONFIG_HELP.cooldownSeconds)}</div>
            </div>
            <div class="form-item">
              <label class="form-label" for="cfg-failureThreshold">故障阈值</label>
              <input class="input" id="cfg-failureThreshold" type="number" min="1" max="20" value="${esc(val('failureThreshold',3))}">
              <div class="form-hint">${esc(CONFIG_HELP.failureThreshold)}</div>
            </div>
            <div class="form-item">
              <label class="form-label" for="cfg-requestTimeoutMs">音源请求超时（毫秒）</label>
              <input class="input" id="cfg-requestTimeoutMs" type="number" min="1000" max="120000" value="${esc(val('requestTimeoutMs',15000))}">
              <div class="form-hint">${esc(CONFIG_HELP.requestTimeoutMs)}</div>
            </div>
            <div class="form-item">
              <label class="form-label" for="cfg-resolveBudgetMs">单次解析总预算（毫秒）</label>
              <input class="input" id="cfg-resolveBudgetMs" type="number" min="3000" max="120000" step="1000" value="${esc(val('resolveBudgetMs',22000))}">
              <div class="form-hint">${esc(CONFIG_HELP.resolveBudgetMs)}</div>
            </div>
          </div>

          <div class="form-grid" style="margin-top:14px">
            <div class="form-item full">
              <label class="form-label" for="cfg-githubApiUrl">GitHub 仓库 API 地址</label>
              <div class="input-prefix-wrap">
                <span class="input-prefix tag tag-info">固定</span>
                <input class="input" id="cfg-githubApiUrl" value="${esc(val('githubApiUrl','https://api.github.com/repos/guoyue2010/lxmusic-'))}" readonly>
              </div>
              <div class="form-hint">${esc(CONFIG_HELP.githubApiUrl)}</div>
            </div>
          </div>

          <div class="form-grid" style="margin-top:14px">
            <div class="form-item full">
              <label class="form-label" for="cfg-githubToken">GitHub Token</label>
              <input class="input" id="cfg-githubToken" type="password" autocomplete="off" value="${esc(val('githubToken',''))}" placeholder="ghp_... 或 github_pat_...；留空表示清除 Token">
              <div class="form-hint">${esc(CONFIG_HELP.githubToken)}</div>
            </div>
          </div>

          <div class="form-grid" style="margin-top:14px">
            <div class="form-item full">
              <label class="form-label" for="cfg-downloadProxyTemplate">下载代理模板</label>
              <textarea class="textarea" id="cfg-downloadProxyTemplate" rows="6" placeholder="一行一个代理，例如：&#10;https://gh-proxy.com/{url}&#10;https://ghproxy.net/{url}">${esc(val('downloadProxyTemplate',''))}</textarea>
              <div class="form-hint">${esc(CONFIG_HELP.downloadProxyTemplate)}</div>
              <div class="toolbar-row" style="margin-top:8px">
                <button class="btn btn-sm" id="btn-fill-proxy-presets" type="button">追加常用代理</button>
                <span class="small-text muted">当前已配置 ${proxyLines.length} 个代理</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>`;
  }

  function renderModal() {
    const m = state.modal;
    if (!m) return '';
    if (m.kind === 'source-test') return renderTestModal();
    if (m.kind === 'upload-source') return renderUploadModal();
    const inputHtml = m.input ? `
      <div class="form-item" style="margin-top:12px">
        ${m.inputLabel ? `<label class="form-label">${esc(m.inputLabel)}</label>` : ''}
        <input class="input" id="modal-input" type="${esc(m.inputType || 'text')}" value="${esc(m.inputValue || '')}" placeholder="${esc(m.placeholder || '')}">
      </div>` : '';
    return `
    <div class="modal-mask" id="modal-mask">
      <div class="modal sm" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div><h3>${esc(m.title || '')}</h3>${m.message ? `<p>${esc(m.message)}</p>` : ''}</div>
          <button class="modal-close" id="modal-close" aria-label="关闭">×</button>
        </div>
        <div class="modal-body">
          ${!m.input && m.message ? '' : ''}
          ${inputHtml}
        </div>
        <div class="modal-footer">
          <button class="btn" id="modal-cancel">${esc(m.cancelText || '取消')}</button>
          <button class="btn ${m.danger ? 'btn-danger' : 'btn-primary'}" id="modal-confirm">${esc(m.confirmText || '确定')}</button>
        </div>
      </div>
    </div>`;
  }

  function renderTestModal() {
    const t = state.sourcesTesting || {};
    const qOpts = qualityOptions();
    return `
    <div class="modal-mask" id="modal-mask">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div><h3>测试音源：${esc(t.name || '')}</h3><p>平台 ${esc(platformLabel(state.sourcesPlatform))} · 可填写 musicInfo JSON 后执行测试</p></div>
          <button class="modal-close" id="modal-close" aria-label="关闭">×</button>
        </div>
        <div class="modal-body">
          <div class="form-grid cols-3">
            <div class="form-item">
              <label class="form-label" for="test-quality">音质</label>
              <select class="select" id="test-quality">
                ${qOpts.map(q => `<option value="${esc(q)}" ${t.quality===q?'selected':''}>${esc(q)}</option>`).join('')}
              </select>
            </div>
            <div class="form-item" style="justify-content:flex-end">
              <label class="form-label">&nbsp;</label>
              <button class="btn" id="test-fill-btn" type="button">填入最近成功/示例</button>
            </div>
          </div>
          <div class="form-item" style="margin-top:12px">
            <label class="form-label" for="test-info">musicInfo JSON</label>
            <textarea class="textarea" id="test-info" rows="8" style="min-height:180px;font-family:SFMono-Regular,Consolas,monospace;font-size:12px">${esc(t.info || '')}</textarea>
          </div>
          ${t.result ? `<pre class="json-block">${esc(t.result)}</pre>` : ''}
        </div>
        <div class="modal-footer">
          <button class="btn" id="modal-cancel">关闭</button>
          <button class="btn btn-primary" id="test-run-btn">开始测试</button>
        </div>
      </div>
    </div>`;
  }

  function renderUploadModal() {
    const d = state.uploadDraft || { file:null, name:'', busy:false };
    const name = d.file ? d.file.name : '';
    return `
    <div class="modal-mask" id="modal-mask">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div><h3>添加自定义音源</h3><p>上传 LX 音源 .js 脚本，系统将自动识别平台与音质</p></div>
          <button class="modal-close" id="modal-close" aria-label="关闭">×</button>
        </div>
        <div class="modal-body">
          <div class="upload-panel ${d.dragging?'dragging':''}" id="upload-dropzone">
            <div class="upload-icon">⬆</div>
            <strong>拖拽脚本到这里，或点击选择文件</strong>
            <p>仅支持 .js 格式的 LX 音源脚本</p>
            <button class="btn btn-primary btn-sm" id="btn-pick-file" type="button">选择文件</button>
            <input type="file" id="upload-file-input" accept=".js" style="display:none">
          </div>
          ${name ? `<div class="selected-file"><span>已选择：<b>${esc(name)}</b></span><button class="btn btn-ghost btn-sm" id="btn-clear-file" type="button">移除</button></div>` : ''}
        </div>
        <div class="modal-footer">
          <button class="btn" id="modal-cancel">取消</button>
          <button class="btn btn-primary" id="btn-do-upload" ${d.busy?'disabled':''}>${d.busy?'上传中…':'上传'}</button>
        </div>
      </div>
    </div>`;
  }

  function currentTitle() {
    const map = { '/':'概览', '/sources':'音源管理', '/updates':'更新管理', '/records':'处理记录', '/config':'运行配置', '/about':'关于', '/login':'登录' };
    return map[state.route] || 'LX 音源聚合网关';
  }

  function render() {
    const app = document.getElementById('app');
    if (state.route === '/login') {
      app.innerHTML = renderLogin();
      bindEvents();
      return;
    }
    if (!state.loggedIn) {
      // loading / redirect placeholder
      app.innerHTML = `<div class="boot-loading"><div class="boot-spinner"></div><p>正在加载后台…</p></div>`;
      return;
    }
    let content = '';
    switch (state.route) {
      case '/': content = renderOverview(); break;
      case '/sources': content = renderSources(); break;
      case '/updates': content = renderUpdates(); break;
      case '/records': content = renderRecords(); break;
      case '/config': content = renderConfig(); break;
      case '/about': content = renderAbout(); break;
      default: content = renderOverview();
    }
    if (state.pageLoading) {
      content = `<div class="gateway-card"><div class="loading-block"><span class="spin-inline dark"></span>加载中…</div></div>`;
    }
    app.innerHTML = renderShell(content, currentTitle());
    bindEvents();
  }

  function bindEvents() {
    // login
    const loginForm = document.getElementById('login-form');
    if (loginForm) loginForm.addEventListener('submit', doLogin);

    // nav
    $$('#app [data-nav]').forEach(btn => btn.addEventListener('click', () => {
      const path = btn.getAttribute('data-nav');
      state.drawer = false;
      navigate(path);
    }));

    const openDrawer = document.getElementById('btn-open-drawer');
    if (openDrawer) openDrawer.addEventListener('click', () => { state.drawer = true; render(); });
    const closeDrawer = document.getElementById('btn-close-drawer');
    if (closeDrawer) closeDrawer.addEventListener('click', () => { state.drawer = false; render(); });
    const mask = document.getElementById('drawer-mask');
    if (mask) mask.addEventListener('click', () => { state.drawer = false; render(); });

    const logout = document.getElementById('btn-logout');
    if (logout) logout.addEventListener('click', doLogout);
    const logoutM = document.getElementById('btn-logout-m');
    if (logoutM) logoutM.addEventListener('click', doLogout);
    const cp = document.getElementById('btn-change-password');
    if (cp) cp.addEventListener('click', doChangePassword);
    const cpM = document.getElementById('btn-change-password-m');
    if (cpM) cpM.addEventListener('click', doChangePassword);

    // overview
    const saveNameBtn = document.getElementById('btn-save-source-name');
    if (saveNameBtn) saveNameBtn.addEventListener('click', doSaveSourceName);
    const nameInput = document.getElementById('overview-source-name');
    if (nameInput) nameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); void doSaveSourceName(); }
    });
    const copyBtn = document.getElementById('btn-copy');
    if (copyBtn) copyBtn.addEventListener('click', doCopyAddress);
    const copyLanBtn = document.getElementById('btn-copy-lan');
    if (copyLanBtn) copyLanBtn.addEventListener('click', doCopyLanAddress);
    const copyImageBtn = document.getElementById('btn-copy-docker-image');
    if (copyImageBtn) copyImageBtn.addEventListener('click', async () => {
      const ok = await copyText(`${PROJECT_LINKS.image}:latest`);
      toast(ok ? '镜像地址已复制' : '复制失败，请手动复制', ok ? 'success' : 'error');
    });
    const dlBtn = document.getElementById('btn-download-js');
    if (dlBtn) dlBtn.addEventListener('click', doDownloadSource);
    const rotateBtn = document.getElementById('btn-rotate');
    if (rotateBtn) rotateBtn.addEventListener('click', doRotateRoute);
    const addr = document.querySelector('[data-source-address]');
    if (addr) addr.addEventListener('click', () => { selectAddressText(); });

    // sources
    $$('#app [data-platform]').forEach(btn => btn.addEventListener('click', async () => {
      state.sourcesPlatform = btn.getAttribute('data-platform');
      await refreshRanking();
      render();
    }));
    const sq = document.getElementById('sources-quality');
    if (sq) sq.addEventListener('change', async (e) => { state.sourcesQuality = e.target.value; await refreshRanking(); render(); });
    const st = document.getElementById('sources-type');
    if (st) st.addEventListener('change', (e) => { state.sourcesFilterType = e.target.value; render(); });
    const sk = document.getElementById('sources-keyword');
    if (sk) sk.addEventListener('input', (e) => { state.sourcesKeyword = e.target.value; render(); const el = document.getElementById('sources-keyword'); if (el) { el.focus(); el.selectionStart = el.selectionEnd = el.value.length; } });
    const uploadBtn = document.getElementById('btn-open-upload');
    if (uploadBtn) uploadBtn.addEventListener('click', openUploadModal);
    $$('#app [data-toggle-source]').forEach(btn => btn.addEventListener('click', () => doToggleSource(btn.getAttribute('data-toggle-source'))));
    $$('#app [data-test-source]').forEach(btn => btn.addEventListener('click', () => openTestModal(btn.getAttribute('data-test-source'))));
    $$('#app [data-del-source]').forEach(btn => btn.addEventListener('click', () => doRemoveCustom(btn.getAttribute('data-del-source'))));

    // updates
    const syncBtn = document.getElementById('sync-now-btn');
    if (syncBtn) syncBtn.addEventListener('click', doSyncNow);
    const checkUpdateBtn = document.getElementById('btn-check-self-update');
    if (checkUpdateBtn) checkUpdateBtn.addEventListener('click', doCheckSelfUpdate);
    const applyUpdateBtn = document.getElementById('btn-apply-self-update');
    if (applyUpdateBtn) applyUpdateBtn.addEventListener('click', doApplySelfUpdate);
    const rollbackUpdateBtn = document.getElementById('btn-rollback-self-update');
    if (rollbackUpdateBtn) rollbackUpdateBtn.addEventListener('click', doRollbackSelfUpdate);
    const clearUpdates = document.getElementById('btn-clear-updates');
    if (clearUpdates) clearUpdates.addEventListener('click', doClearUpdates);

    // records
    const rp = document.getElementById('records-platform');
    if (rp) rp.addEventListener('change', async (e) => { state.recordsPlatform = e.target.value; await refreshRecords(); render(); });
    const rr = document.getElementById('records-result');
    if (rr) rr.addEventListener('change', async (e) => { state.recordsResult = e.target.value; await refreshRecords(); render(); });
    const rk = document.getElementById('records-keyword');
    if (rk) rk.addEventListener('input', (e) => { state.recordsKeyword = e.target.value; });
    if (rk) rk.addEventListener('keyup', async (e) => { if (e.key === 'Enter') { await refreshRecords(); render(); } });
    const rq = document.getElementById('btn-query-records');
    if (rq) rq.addEventListener('click', async () => { await refreshRecords(); render(); });
    const pruneBtn = document.getElementById('prune-records-btn');
    if (pruneBtn) pruneBtn.addEventListener('click', doPruneRecords);
    const clearRecBtn = document.getElementById('clear-records-btn');
    if (clearRecBtn) clearRecBtn.addEventListener('click', doClearRecords);

    // config
    const saveCfg = document.getElementById('config-save-btn');
    if (saveCfg) saveCfg.addEventListener('click', doSaveConfig);
    const resetCfg = document.getElementById('config-reset-btn');
    if (resetCfg) resetCfg.addEventListener('click', doResetDefaults);
    const useCur = document.getElementById('btn-use-current-origin');
    if (useCur) useCur.addEventListener('click', doUseCurrentOrigin);
    const useSaved = document.getElementById('btn-use-saved-origin');
    if (useSaved) useSaved.addEventListener('click', doUseSavedOrigin);
    const useCurLan = document.getElementById('btn-use-current-lan');
    if (useCurLan) useCurLan.addEventListener('click', doUseCurrentLan);
    const clearLan = document.getElementById('btn-clear-lan');
    if (clearLan) clearLan.addEventListener('click', doClearLan);
    const fillProxy = document.getElementById('btn-fill-proxy-presets');
    if (fillProxy) fillProxy.addEventListener('click', doFillProxyPresets);

    bindModalEvents();
  }

  function bindModalEvents() {
    const m = state.modal;
    if (!m) return;
    const close = () => { if (m.kind === 'source-test') state.sourcesTesting = null; closeModal(); };
    const mask = document.getElementById('modal-mask');
    if (mask) mask.addEventListener('click', (e) => { if (e.target === mask) close(); });
    const x = document.getElementById('modal-close');
    if (x) x.addEventListener('click', close);
    const cancel = document.getElementById('modal-cancel');
    if (cancel) cancel.addEventListener('click', close);

    if (m.kind === 'source-test') {
      const q = document.getElementById('test-quality');
      if (q) q.addEventListener('change', (e) => { state.sourcesTesting.quality = e.target.value; });
      const info = document.getElementById('test-info');
      if (info) info.addEventListener('input', (e) => { state.sourcesTesting.info = e.target.value; });
      const fill = document.getElementById('test-fill-btn');
      if (fill) fill.addEventListener('click', fillRecentTestInfo);
      const run = document.getElementById('test-run-btn');
      if (run) run.addEventListener('click', runSourceTest);
      return;
    }

    if (m.kind === 'upload-source') {
      const pick = document.getElementById('btn-pick-file');
      const input = document.getElementById('upload-file-input');
      const dz = document.getElementById('upload-dropzone');
      const clear = document.getElementById('btn-clear-file');
      const go = document.getElementById('btn-do-upload');
      if (pick && input) pick.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); input.click(); });
      if (dz && input) dz.addEventListener('click', (e) => { if (e.target.id !== 'btn-pick-file') input.click(); });
      if (input) input.addEventListener('change', (e) => {
        const f = e.target.files && e.target.files[0];
        if (!f) return;
        if (!f.name.toLowerCase().endsWith('.js')) { toast('请选择 .js 音源脚本', 'error'); return; }
        state.uploadDraft.file = f; state.uploadDraft.name = f.name; render();
      });
      if (dz) {
        dz.addEventListener('dragover', (e) => { e.preventDefault(); state.uploadDraft.dragging = true; dz.classList.add('dragging'); });
        dz.addEventListener('dragleave', () => { state.uploadDraft.dragging = false; dz.classList.remove('dragging'); });
        dz.addEventListener('drop', (e) => {
          e.preventDefault(); state.uploadDraft.dragging = false;
          const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
          if (!f) return;
          if (!f.name.toLowerCase().endsWith('.js')) { toast('请选择 .js 音源脚本', 'error'); return; }
          state.uploadDraft.file = f; state.uploadDraft.name = f.name; render();
        });
      }
      if (clear) clear.addEventListener('click', () => { state.uploadDraft.file = null; state.uploadDraft.name=''; render(); });
      if (go) go.addEventListener('click', doUploadSource);
      return;
    }

    const confirm = document.getElementById('modal-confirm');
    if (confirm) confirm.addEventListener('click', async () => {
      const input = document.getElementById('modal-input');
      const value = input ? input.value : undefined;
      if (typeof m.onConfirm === 'function') {
        confirm.disabled = true;
        try {
          const ok = await m.onConfirm(value);
          if (ok !== false) closeModal();
        } finally {
          confirm.disabled = false;
        }
      } else {
        closeModal();
      }
    });
    const input = document.getElementById('modal-input');
    if (input) input.addEventListener('keyup', (e) => { if (e.key === 'Enter') confirm && confirm.click(); });
  }

  async function loadRoute() {
    if (state.route === '/login') {
      if (state.loggedIn) { navigate('/', true); return; }
      render();
      return;
    }
    const ok = await fetchSession();
    if (!ok) { navigate('/login', true); return; }
    state.pageLoading = true; render();
    try {
      if (state.route === '/') {
        await refreshBase();
      } else if (state.route === '/sources') {
        if (!state.overview) await refreshBase();
        ensureSourcesPlatform();
        await refreshRanking();
      } else if (state.route === '/updates') {
        await refreshBase();
        await refreshSelfUpdate();
        if (state.selfUpdateBusy) scheduleSelfUpdatePoll();
      } else if (state.route === '/records') {
        if (!state.overview) await refreshBase();
        await refreshRecords();
      } else if (state.route === '/config') {
        if (!state.overview) await refreshBase();
        await loadConfigPage();
      } else if (state.route === '/about') {
        await refreshSelfUpdate();
      } else {
        await refreshBase();
      }
    } catch (e) {
      console.error(e);
      toast('页面加载失败：' + (e && e.message ? e.message : e), 'error');
    } finally {
      state.pageLoading = false;
      render();
    }
  }

  window.addEventListener('popstate', () => {
    state.route = normalizePath(location.pathname);
    render();
    void loadRoute();
  });

  // boot
  (async function boot() {
    state.route = normalizePath(location.pathname);
    const loggedIn = await fetchSession();
    if (state.route === '/login') {
      if (loggedIn) { state.route = '/'; history.replaceState({}, '', '/admin/'); }
      render();
      if (state.route !== '/login') await loadRoute();
      return;
    }
    if (!loggedIn) { state.route = '/login'; history.replaceState({}, '', '/admin/login'); render(); return; }
    render();
    await loadRoute();
  })();
})();
