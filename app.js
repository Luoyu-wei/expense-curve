/* 消费账本 · 前端逻辑 */
'use strict';

const $ = (id) => document.getElementById(id);

const CATEGORY_COLORS = {
  '餐饮': '#f97316',
  '交通': '#3b82f6',
  '购物': '#8b5cf6',
  '居住': '#10b981',
  '娱乐': '#ec4899',
  '医疗': '#ef4444',
  '教育': '#eab308',
  '其他': '#64748b',
};
const FALLBACK_COLORS = ['#4f46e5', '#0891b2', '#db2777', '#65a30d', '#d97706', '#7c3aed', '#0d9488'];

const moneyFmt = new Intl.NumberFormat('zh-CN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const money = (v) => '¥' + moneyFmt.format(Number(v) || 0);
const pad2 = (n) => String(n).padStart(2, '0');
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};
const monthOf = (dateStr) => (dateStr || '').slice(0, 7);
const md = (dateStr) => (dateStr || '').slice(5).replace('-', '/');

const state = {
  records: [],
  filtered: [],
  filters: { month: '', category: '', q: '' },
  chart: 'trend',
  editingId: null,
  readonly: false,
  viaTunnel: false,
  authenticated: false,
  canEdit: false,
  serverReadonly: false,
  user: null,
  inviteCode: '',
};

const initialChart = new URLSearchParams(location.search).get('chart');
if (['trend', 'month', 'category'].includes(initialChart)) {
  state.chart = initialChart;
}

let chart = null;
let searchTimer = null;

Chart.defaults.font.family = '"PingFang SC", "Microsoft YaHei", "Noto Sans SC", system-ui, sans-serif';
Chart.defaults.color = '#64748b';

/* ------------------------------------------------------------ 基础 */

const SUPABASE_CONFIG = window.EXPENSE_CONFIG || {};
const SUPABASE_READY = Boolean(
  window.supabase &&
    SUPABASE_CONFIG.supabaseUrl &&
    SUPABASE_CONFIG.supabaseAnonKey &&
    !String(SUPABASE_CONFIG.supabaseUrl).includes('YOUR_')
);
const sb = SUPABASE_READY
  ? window.supabase.createClient(SUPABASE_CONFIG.supabaseUrl, SUPABASE_CONFIG.supabaseAnonKey)
  : null;

function requireClient() {
  if (!sb) throw new Error('云端配置缺失，请先完成 Supabase 配置');
  return sb;
}

async function currentAuthUser() {
  const { data, error } = await requireClient().auth.getSession();
  if (error) throw new Error(error.message);
  return data.session?.user || null;
}

function publicUser(user) {
  return user ? { id: user.id, email: user.email, username: user.email } : null;
}

function rowToRecord(row) {
  return {
    id: row.id,
    name: row.name,
    amount: Number(row.amount),
    category: row.category || '其他',
    date: row.expense_date,
    note: row.note || '',
    created_at: row.created_at,
  };
}

async function api(url, options = {}) {
  const client = requireClient();
  const method = (options.method || 'GET').toUpperCase();
  const path = url.split('?')[0];
  let body = {};
  if (options.body && typeof options.body === 'string') {
    try {
      body = JSON.parse(options.body);
    } catch {
      body = {};
    }
  }

  if (path === '/api/info') {
    const user = await currentAuthUser();
    return {
      ok: true,
      authenticated: Boolean(user),
      can_edit: Boolean(user),
      readonly: !user,
      server_readonly: false,
      user: publicUser(user),
      via_tunnel: false,
    };
  }

  if (path === '/api/auth/login') {
    const email = String(body.email || body.username || '').trim();
    const password = String(body.password || '');
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error) throw new Error(error.message);
    return { ok: true, user: publicUser(data.user) };
  }

  if (path === '/api/auth/register') {
    const email = String(body.email || body.username || '').trim();
    const password = String(body.password || '');
    const { data, error } = await client.auth.signUp({ email, password });
    if (error) throw new Error(error.message);
    if (!data.session) {
      throw new Error('注册已提交，但当前 Supabase 项目要求邮箱确认；请先关闭 Confirm email 或检查邮箱');
    }
    return { ok: true, user: publicUser(data.user) };
  }

  if (path === '/api/auth/logout') {
    const { error } = await client.auth.signOut();
    if (error) throw new Error(error.message);
    return { ok: true };
  }

  const user = await currentAuthUser();
  if (!user) throw new Error('请先登录');

  if (path === '/api/records' && method === 'GET') {
    const { data, error } = await client
      .from('expenses')
      .select('id,name,amount,category,expense_date,note,created_at')
      .eq('user_id', user.id)
      .order('expense_date', { ascending: true })
      .order('created_at', { ascending: true });
    if (error) throw new Error(error.message);
    return { ok: true, records: data.map(rowToRecord) };
  }

  if (path === '/api/records' && method === 'POST') {
    const { error } = await client.from('expenses').insert({
      user_id: user.id,
      name: body.name,
      amount: Number(body.amount),
      category: body.category || '其他',
      expense_date: body.date,
      note: body.note || '',
    });
    if (error) throw new Error(error.message);
    return { ok: true };
  }

  if (path === '/api/records' && method === 'DELETE') {
    const { error } = await client.from('expenses').delete().eq('user_id', user.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  }

  const recordMatch = path.match(/^\/api\/records\/([^/]+)$/);
  if (recordMatch && method === 'PUT') {
    const patch = {};
    if ('name' in body) patch.name = body.name;
    if ('amount' in body) patch.amount = Number(body.amount);
    if ('category' in body) patch.category = body.category || '其他';
    if ('date' in body) patch.expense_date = body.date;
    if ('note' in body) patch.note = body.note || '';
    const { error } = await client
      .from('expenses')
      .update(patch)
      .eq('id', recordMatch[1])
      .eq('user_id', user.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  }

  if (recordMatch && method === 'DELETE') {
    const { error } = await client
      .from('expenses')
      .delete()
      .eq('id', recordMatch[1])
      .eq('user_id', user.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  }

  throw new Error('不支持的云端操作');
}

function toast(message, kind = 'ok') {
  const wrap = $('toasts');
  const el = document.createElement('div');
  el.className = 'toast' + (kind === 'error' ? ' error' : '');
  el.textContent = message;
  wrap.appendChild(el);
  setTimeout(() => {
    el.classList.add('leaving');
    el.addEventListener('animationend', () => el.remove(), { once: true });
    setTimeout(() => el.remove(), 400);
  }, 3600);
}

function categoryColor(cat, index = 0) {
  return CATEGORY_COLORS[cat] || FALLBACK_COLORS[index % FALLBACK_COLORS.length];
}

/* ------------------------------------------------------------ 数据 */

async function loadRecords(notify = false) {
  if (!state.authenticated) return;
  try {
    const data = await api('/api/records');
    state.records = Array.isArray(data.records) ? data.records : [];
    applyFilters();
    renderAll();
    if (notify) toast('数据已刷新');
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function loadInfo() {
  try {
    const info = await api('/api/info');
    state.authenticated = Boolean(info && info.authenticated);
    state.canEdit = Boolean(info && info.can_edit);
    state.user = (info && info.user) || null;
    state.serverReadonly = false;
    state.viaTunnel = false;
  } catch {
    state.authenticated = false;
    state.canEdit = false;
    state.serverReadonly = false;
    state.user = null;
    state.viaTunnel = false;
  }
  state.readonly = !state.canEdit;
  applyReadonlyMode();
}

function applyReadonlyMode() {
  const guest = !state.authenticated;
  document.body.classList.toggle('guest', guest);
  document.body.classList.toggle('readonly', state.readonly);
  $('guestView').hidden = !guest;
  $('readonlyBadge').hidden = !guest;
  if (guest) $('readonlyBadge').textContent = '未登录';
  renderAuthUI();
}

function applyFilters() {
  const { month, category, q } = state.filters;
  const keyword = q.trim().toLowerCase();

  state.filtered = state.records
    .filter((r) => {
      if (month && !r.date.startsWith(month)) return false;
      if (category && r.category !== category) return false;
      if (keyword) {
        const haystack = `${r.name} ${r.note || ''} ${r.category}`.toLowerCase();
        if (!haystack.includes(keyword)) return false;
      }
      return true;
    })
    .sort((a, b) => (a.date === b.date ? b.id - a.id : a.date < b.date ? 1 : -1));
}

function renderAll() {
  renderCategoryFilter();
  renderStats();
  renderList();
  renderChart();
  updateResetVisibility();
}

function updateResetVisibility() {
  const active = Boolean(state.filters.month || state.filters.category || state.filters.q);
  $('btnResetFilter').hidden = !active;
}

/* ------------------------------------------------------------ 汇总 */

function renderStats() {
  const rows = state.filtered;
  const total = rows.reduce((sum, r) => sum + Number(r.amount), 0);
  const days = new Set(rows.map((r) => r.date)).size;
  const avg = days ? total / days : 0;

  const monthKey = state.filters.month || monthOf(todayStr());
  const monthRows = rows.filter((r) => r.date.startsWith(monthKey));
  const monthTotal = monthRows.reduce((sum, r) => sum + Number(r.amount), 0);

  const byDate = new Map();
  rows.forEach((r) => byDate.set(r.date, (byDate.get(r.date) || 0) + Number(r.amount)));
  let maxDate = '';
  let maxValue = 0;
  byDate.forEach((value, date) => {
    if (value > maxValue) {
      maxValue = value;
      maxDate = date;
    }
  });

  $('statTotal').textContent = money(total);
  $('statTotalSub').textContent = rows.length
    ? `${rows.length} 笔 · 覆盖 ${days} 天`
    : '暂无记录';

  $('statAvg').textContent = money(avg);
  $('statAvgSub').textContent = days ? `按 ${days} 天有记录计` : '暂无数据';

  $('statMonthLabel').textContent = state.filters.month ? `${monthKey} 消费` : '本月消费';
  $('statMonth').textContent = money(monthTotal);
  $('statMonthSub').textContent = monthRows.length
    ? `共 ${monthRows.length} 笔`
    : (state.records.length ? '该时段还没有记录' : '还没有记录');

  $('statMax').textContent = money(maxValue);
  $('statMaxSub').textContent = maxDate ? `${md(maxDate)} 单日最高` : '暂无数据';
}

/* ------------------------------------------------------------ 列表 */

function renderList() {
  const rows = state.filtered;
  const list = $('recordList');
  list.innerHTML = '';

  $('listCount').textContent = `${rows.length} 笔`;
  $('listEmpty').classList.toggle('show', rows.length === 0);

  const frag = document.createDocumentFragment();
  rows.forEach((r) => {
    const li = document.createElement('li');
    li.className = 'record';
    li.dataset.id = String(r.id);

    const [year, month, day] = (r.date || '---- -- --').split('-');
    const dateCell = document.createElement('div');
    dateCell.className = 'rec-date';
    const b = document.createElement('b');
    b.textContent = `${month || '--'}-${day || '--'}`;
    const small = document.createElement('small');
    small.textContent = year || '';
    dateCell.append(b, small);

    const main = document.createElement('div');
    main.className = 'rec-main';
    const title = document.createElement('div');
    title.className = 'rec-title';
    const titleText = document.createElement('span');
    titleText.textContent = r.name;
    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = r.category || '其他';
    const color = categoryColor(r.category || '其他');
    tag.style.setProperty('--c', color);
    tag.style.setProperty('--c-soft', color + '1f');
    title.append(titleText, tag);
    main.append(title);

    if (r.note) {
      const note = document.createElement('div');
      note.className = 'rec-note';
      note.textContent = r.note;
      main.append(note);
    }

    const amount = document.createElement('div');
    amount.className = 'rec-amount';
    amount.textContent = money(r.amount);

    li.append(dateCell, main, amount);

    if (!state.readonly) {
      const actions = document.createElement('div');
      actions.className = 'rec-actions';
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'record-btn';
      editBtn.dataset.act = 'edit';
      editBtn.textContent = '编辑';
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'record-btn del';
      delBtn.dataset.act = 'del';
      delBtn.textContent = '删除';
      actions.append(editBtn, delBtn);
      li.append(actions);
    }
    frag.appendChild(li);
  });

  list.appendChild(frag);
}

function renderCategoryFilter() {
  const select = $('fFilterCategory');
  const current = select.value;
  const categories = [...new Set(state.records.map((r) => r.category).filter(Boolean))];
  const extras = categories.filter((c) => ![...select.options].some((o) => o.value === c));
  extras.forEach((c) => {
    const option = document.createElement('option');
    option.value = c;
    option.textContent = c;
    select.appendChild(option);
  });
  select.value = current;
}

/* ------------------------------------------------------------ 图表 */

function renderChart() {
  const rows = state.filtered;
  const empty = $('chartEmpty');
  const canvas = $('chart');

  if (chart) {
    chart.destroy();
    chart = null;
  }

  if (!rows.length) {
    empty.classList.add('show');
    empty.querySelector('p').textContent = state.records.length ? '当前筛选下没有数据' : '还没有数据';
    empty.querySelector('small').textContent = state.records.length
      ? '换个月份或分类试试'
      : '在上面记一笔，或导入已有的 CSV / JSON';
    canvas.style.display = 'none';
    $('chartHint').textContent = '';
    return;
  }

  empty.classList.remove('show');
  canvas.style.display = 'block';

  const descriptions = {
    trend: '按天看消费起伏，虚线为 7 日均线',
    month: '每个月的消费总额对比',
    category: '各类消费的金额与占比',
  };
  $('chartDesc').textContent = descriptions[state.chart];

  if (state.chart === 'trend') renderTrendChart(rows);
  else if (state.chart === 'month') renderMonthChart(rows);
  else renderCategoryChart(rows);
}

function chartBaseOptions() {
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: { duration: 280 },
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: {
        display: false,
        labels: { usePointStyle: true, boxWidth: 6, boxHeight: 6, padding: 16 },
      },
      tooltip: {
        backgroundColor: 'rgba(15, 23, 42, .92)',
        padding: 10,
        cornerRadius: 9,
        titleFont: { size: 12, weight: '600' },
        bodyFont: { size: 12 },
        displayColors: true,
        boxPadding: 4,
      },
    },
  };
}

function renderTrendChart(rows) {
  const sums = new Map();
  rows.forEach((r) => sums.set(r.date, (sums.get(r.date) || 0) + Number(r.amount)));
  const dates = [...sums.keys()].sort();

  // 补全中间没有消费的日期，曲线不会「跳日」
  const series = [];
  const start = new Date(dates[0] + 'T00:00:00');
  const end = new Date(dates[dates.length - 1] + 'T00:00:00');
  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const key = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    series.push({ date: key, value: Number((sums.get(key) || 0).toFixed(2)) });
  }

  const values = series.map((p) => p.value);
  const moving = values.map((_, i) => {
    const slice = values.slice(Math.max(0, i - 6), i + 1);
    return Number((slice.reduce((a, b) => a + b, 0) / slice.length).toFixed(2));
  });
  const total = values.reduce((a, b) => a + b, 0);
  const peak = Math.max(...values);

  const ctx = $('chart').getContext('2d');
  const gradient = ctx.createLinearGradient(0, 0, 0, 320);
  gradient.addColorStop(0, 'rgba(79, 70, 229, .28)');
  gradient.addColorStop(1, 'rgba(79, 70, 229, 0)');

  const options = chartBaseOptions();
  options.plugins.legend.display = true;
  options.plugins.legend.position = 'top';
  options.plugins.legend.align = 'end';
  options.plugins.legend.labels.sort = (a, b) => {
    if (a.text === '每日消费') return -1;
    if (b.text === '每日消费') return 1;
    return 0;
  };
  options.plugins.tooltip.callbacks = {
    title: (items) => (items.length ? items[0].label : ''),
    label: (item) => `${item.dataset.label}：${money(item.parsed.y)}`,
  };
  options.scales = {
    x: {
      grid: { display: false },
      border: { display: false },
      ticks: {
        maxTicksLimit: 11,
        maxRotation: 0,
        autoSkip: true,
        callback: (value, index) => (series[index] ? md(series[index].date) : ''),
      },
    },
    y: {
      beginAtZero: true,
      grid: { color: 'rgba(226, 232, 240, .75)' },
      border: { display: false },
      ticks: { maxTicksLimit: 6, callback: (v) => '¥' + v },
    },
  };

  chart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: series.map((p) => p.date),
      datasets: [
        {
          label: '每日消费',
          data: values,
          borderColor: '#4f46e5',
          backgroundColor: gradient,
          borderWidth: 2.2,
          fill: true,
          tension: 0.34,
          pointRadius: series.length > 60 ? 0 : 2.5,
          pointHoverRadius: 5,
          pointBackgroundColor: '#4f46e5',
          pointBorderColor: '#fff',
          pointBorderWidth: 1.5,
          order: 1,
        },
        {
          label: '7 日均线',
          data: moving,
          borderColor: '#f59e0b',
          borderWidth: 1.6,
          borderDash: [5, 4],
          fill: false,
          tension: 0.3,
          pointRadius: 0,
          pointHoverRadius: 0,
          order: 0,
        },
      ],
    },
    options,
  });

  const peakDate = series.find((p) => p.value === peak);
  $('chartHint').textContent =
    `共 ${series.length} 天 · 合计 ${money(total)} · 日均 ${money(total / series.length)}` +
    (peakDate ? ` · 峰值 ${money(peak)}（${md(peakDate.date)}）` : '');
}

function renderMonthChart(rows) {
  const sums = new Map();
  rows.forEach((r) => {
    const key = monthOf(r.date);
    sums.set(key, (sums.get(key) || 0) + Number(r.amount));
  });
  const labels = [...sums.keys()].sort();
  const values = labels.map((k) => Number(sums.get(k).toFixed(2)));
  const total = values.reduce((a, b) => a + b, 0);

  const options = chartBaseOptions();
  options.plugins.tooltip.callbacks = {
    label: (item) => `消费：${money(item.parsed.y)}`,
  };
  options.scales = {
    x: {
      grid: { display: false },
      border: { display: false },
      ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 12 },
    },
    y: {
      beginAtZero: true,
      grid: { color: 'rgba(226, 232, 240, .75)' },
      border: { display: false },
      ticks: { maxTicksLimit: 6, callback: (v) => '¥' + v },
    },
  };

  chart = new Chart($('chart').getContext('2d'), {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          label: '月消费',
          data: values,
          backgroundColor: 'rgba(79, 70, 229, .82)',
          hoverBackgroundColor: '#4338ca',
          borderRadius: 7,
          maxBarThickness: 46,
        },
      ],
    },
    options,
  });

  const best = labels.length ? labels[values.indexOf(Math.max(...values))] : '';
  $('chartHint').textContent = labels.length
    ? `共 ${labels.length} 个月 · 合计 ${money(total)} · 月均 ${money(total / labels.length)}` +
      (best ? ` · 最高 ${best}（${money(Math.max(...values))}）` : '')
    : '';
}

function renderCategoryChart(rows) {
  const sums = new Map();
  rows.forEach((r) => {
    const key = r.category || '其他';
    sums.set(key, (sums.get(key) || 0) + Number(r.amount));
  });
  const labels = [...sums.keys()].sort((a, b) => sums.get(b) - sums.get(a));
  const values = labels.map((k) => Number(sums.get(k).toFixed(2)));
  const total = values.reduce((a, b) => a + b, 0);
  const colors = labels.map((label, i) => categoryColor(label, i));

  const centerText = {
    id: 'centerText',
    afterDraw(c) {
      if (c.config.type !== 'doughnut' || !c.chartArea) return;
      const { ctx, chartArea } = c;
      const x = (chartArea.left + chartArea.right) / 2;
      const y = (chartArea.top + chartArea.bottom) / 2;
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#94a3b8';
      ctx.font = '600 11px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.fillText('总消费', x, y - 14);
      ctx.fillStyle = '#0f172a';
      ctx.font = '800 18px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.fillText(money(total), x, y + 8);
      ctx.restore();
    },
  };

  const options = chartBaseOptions();
  options.cutout = '62%';
  options.plugins.legend.display = true;
  options.plugins.legend.position = 'bottom';
  options.plugins.tooltip.callbacks = {
    label: (item) => {
      const pct = total ? (Number(item.raw) / total) * 100 : 0;
      return ` ${item.label}：${money(item.raw)}（${pct.toFixed(1)}%）`;
    },
  };

  chart = new Chart($('chart').getContext('2d'), {
    type: 'doughnut',
    data: {
      labels,
      datasets: [
        {
          data: values,
          backgroundColor: colors,
          borderColor: '#fff',
          borderWidth: 3,
          hoverOffset: 8,
        },
      ],
    },
    options,
    plugins: [centerText],
  });

  const top = labels[0];
  $('chartHint').textContent = top
    ? `占比最高：${top} ${((values[0] / total) * 100).toFixed(1)}%（${money(values[0])}）· 共 ${labels.length} 类`
    : '';
}

/* ------------------------------------------------------------ 记账 */

function bindForm() {
  $('addForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (state.readonly) return;
    const payload = {
      name: $('fName').value.trim(),
      amount: $('fAmount').value,
      category: $('fCategory').value,
      date: $('fDate').value || todayStr(),
      note: $('fNote').value.trim(),
    };
    if (!payload.name) return toast('请填写消费项目', 'error');
    if (!(Number(payload.amount) > 0)) return toast('金额要大于 0', 'error');

    const btn = $('addBtn');
    btn.disabled = true;
    try {
      await api('/api/records', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      $('fName').value = '';
      $('fAmount').value = '';
      $('fNote').value = '';
      $('fName').focus();
      await loadRecords();
      toast('已记下这一笔');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  });
}

function bindFilters() {
  $('fMonth').addEventListener('change', () => {
    state.filters.month = $('fMonth').value;
    applyFilters();
    renderAll();
  });
  $('fFilterCategory').addEventListener('change', () => {
    state.filters.category = $('fFilterCategory').value;
    applyFilters();
    renderAll();
  });
  $('fSearch').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.filters.q = $('fSearch').value;
      applyFilters();
      renderAll();
    }, 160);
  });
  $('btnResetFilter').addEventListener('click', () => {
    state.filters = { month: '', category: '', q: '' };
    $('fMonth').value = '';
    $('fFilterCategory').value = '';
    $('fSearch').value = '';
    applyFilters();
    renderAll();
  });
}

/* ------------------------------------------------------------ 导入导出 */

const HEADER_ALIASES = {
  name: ['项目', '名称', '消费项目', '用途', '内容', 'name', 'item', 'title', 'description'],
  amount: ['金额', '价格', '费用', '支出', 'amount', 'price', 'cost', 'money'],
  category: ['分类', '类别', '类型', 'category', 'type', 'tag'],
  date: ['日期', '时间', '消费日期', 'date', 'day', 'time'],
  note: ['备注', '说明', '注释', 'note', 'memo', 'remark', 'comment'],
};

function normalizeHeader(value) {
  return String(value)
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[：:]/g, '');
}

function parseCSV(text) {
  const rows = [];
  let row = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      row.push(current);
      current = '';
    } else if (c === '\n') {
      row.push(current);
      rows.push(row);
      row = [];
      current = '';
    } else if (c !== '\r') {
      current += c;
    }
  }
  if (current !== '' || row.length) {
    row.push(current);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
}

function parseCSVText(text) {
  const firstLine = text.split(/\r?\n/)[0] || '';
  const delimiter = firstLine.includes('\t') ? '\t' : firstLine.includes(';') ? ';' : ',';
  let rows = parseCSV(text);
  if (delimiter !== ',') {
    // The simple parser above is comma-based; for tabs/semicolons fall back to a tiny splitter.
    rows = text
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '')
      .map((line) => line.split(delimiter));
  }
  if (!rows.length) return { records: [], errors: ['文件为空'] };

  const header = rows[0].map(normalizeHeader);
  const index = {};
  Object.entries(HEADER_ALIASES).forEach(([field, aliases]) => {
    const normalized = aliases.map(normalizeHeader);
    const found = header.findIndex((h) => normalized.includes(h));
    if (found >= 0) index[field] = found;
  });
  const hasHeader = index.name !== undefined && index.amount !== undefined && index.date !== undefined;
  const dataRows = hasHeader ? rows.slice(1) : rows;
  if (!hasHeader) {
    index.name = 0;
    index.amount = 1;
    index.category = 2;
    index.date = 3;
  }

  const records = [];
  const errors = [];
  dataRows.forEach((row, i) => {
    const line = i + (hasHeader ? 2 : 1);
    const name = String(row[index.name] ?? '').trim();
    const amount = parseAmount(row[index.amount]);
    const date = parseImportDate(row[index.date]);
    const category = index.category !== undefined ? String(row[index.category] ?? '').trim() : '';
    const note = index.note !== undefined ? String(row[index.note] ?? '').trim() : '';
    if (!name || amount === null || !date) {
      errors.push(`第 ${line} 行缺少项目/金额/日期或格式不对，已跳过`);
      return;
    }
    records.push({ name: name.slice(0, 60), amount, category: category.slice(0, 20) || '其他', date, note: note.slice(0, 200) });
  });
  return { records, errors };
}

function parseAmount(value) {
  if (value === null || value === undefined) return null;
  const cleaned = String(value).replace(/[,，¥￥元\s]/g, '');
  const amount = Number(cleaned);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 10000000) return null;
  return Math.round(amount * 100) / 100;
}

function parseImportDate(value) {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  if (!s) return null;
  const normalized = s.replace(/年|月/g, '-').replace(/日/g, '');
  let match = normalized.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (!match) match = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (match) {
    const y = Number(match[1]);
    const m = Number(match[2]);
    const d = Number(match[3]);
    const date = new Date(y, m - 1, d);
    if (date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d) {
      return `${y}-${pad2(m)}-${pad2(d)}`;
    }
    return null;
  }
  if (/^\d{5}(?:\.\d+)?$/.test(s)) {
    const date = new Date(Date.UTC(1899, 11, 30) + Number(s) * 86400000);
    if (!Number.isNaN(date.getTime())) {
      return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
    }
  }
  return null;
}

function recordImportKey(record) {
  return [record.date, record.name, Number(record.amount).toFixed(2), record.category, record.note || ''].join('|');
}

function parseJsonImport(text) {
  let parsed = JSON.parse(text);
  if (parsed && !Array.isArray(parsed)) {
    const listKey = ['records', 'data', 'expenses', 'items', 'list'].find((k) => Array.isArray(parsed[k]));
    parsed = listKey ? parsed[listKey] : [parsed];
  }
  if (!Array.isArray(parsed)) throw new Error('JSON 应为记录数组，或包含 records 数组的对象');
  const records = [];
  const errors = [];
  parsed.forEach((item, i) => {
    if (!item || typeof item !== 'object') {
      errors.push(`第 ${i + 1} 条不是对象，已跳过`);
      return;
    }
    const normalized = {};
    Object.entries(item).forEach(([k, v]) => {
      normalized[normalizeHeader(k)] = v;
    });
    const pick = (field) => {
      for (const alias of HEADER_ALIASES[field]) {
        const key = normalizeHeader(alias);
        if (Object.prototype.hasOwnProperty.call(normalized, key)) return normalized[key];
      }
      return undefined;
    };
    const name = String(pick('name') ?? '').trim();
    const amount = parseAmount(pick('amount'));
    const date = parseImportDate(pick('date'));
    const category = String(pick('category') ?? '').trim();
    const note = String(pick('note') ?? '').trim();
    if (!name || amount === null || !date) {
      errors.push(`第 ${i + 1} 条缺少项目/金额/日期或格式不对，已跳过`);
      return;
    }
    records.push({ name: name.slice(0, 60), amount, category: category.slice(0, 20) || '其他', date, note: note.slice(0, 200) });
  });
  return { records, errors };
}

async function parseImportFile(file) {
  const text = await file.text();
  const trimmed = text.trim();
  if (/\.json$/i.test(file.name) || trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      return parseJsonImport(trimmed);
    } catch (err) {
      if (/\.json$/i.test(file.name)) throw err;
    }
  }
  return parseCSVText(text);
}

async function importRecords(file) {
  const client = requireClient();
  const user = await currentAuthUser();
  if (!user) throw new Error('请先登录');
  const { records, errors } = await parseImportFile(file);
  if (!records.length) throw new Error('没有解析到有效记录');

  const existing = new Set(state.records.map(recordImportKey));
  const toInsert = [];
  let duplicates = 0;
  records.forEach((record) => {
    const key = recordImportKey(record);
    if (existing.has(key)) {
      duplicates++;
      return;
    }
    existing.add(key);
    toInsert.push(record);
  });

  for (let i = 0; i < toInsert.length; i += 500) {
    const chunk = toInsert.slice(i, i + 500).map((record) => ({
      user_id: user.id,
      name: record.name,
      amount: record.amount,
      category: record.category,
      expense_date: record.date,
      note: record.note,
    }));
    const { error } = await client.from('expenses').insert(chunk);
    if (error) throw new Error(error.message);
  }
  return { imported: toInsert.length, duplicates, errors };
}

function exportRecords(kind) {
  if (!state.records.length) return toast('暂无数据');
  const stamp = new Date();
  const stampStr = `${stamp.getFullYear()}${pad2(stamp.getMonth() + 1)}${pad2(stamp.getDate())}-${pad2(stamp.getHours())}${pad2(stamp.getMinutes())}`;
  if (kind === 'csv') {
    let csv = '\uFEFF项目,金额,分类,日期,备注\n';
    state.records.forEach((r) => {
      const quote = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      csv += `${quote(r.name)},${Number(r.amount).toFixed(2)},${quote(r.category)},${r.date},${quote(r.note)}\n`;
    });
    downloadFile(`expenses-${stampStr}.csv`, csv, 'text/csv');
  } else {
    const payload = {
      app: '消费账本',
      version: 1,
      exported_at: new Date().toLocaleString('zh-CN'),
      count: state.records.length,
      records: state.records.map((r) => ({ ...r, date: r.date })),
    };
    downloadFile(`expenses-${stampStr}.json`, JSON.stringify(payload, null, 2), 'application/json');
  }
  toast(`正在导出 ${kind.toUpperCase()} …`);
}

function downloadFile(filename, content, type) {
  const blob = new Blob([content], { type: `${type};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function bindImportExport() {
  let importing = false;
  $('btnImport').addEventListener('click', () => $('fileInput').click());

  $('fileInput').addEventListener('change', async () => {
    if (state.readonly) return;
    const file = $('fileInput').files[0];
    if (!file) return;
    if (file.size > 25 * 1024 * 1024) {
      toast('文件超过 25MB，请拆分后导入', 'error');
      $('fileInput').value = '';
      return;
    }
    if (importing) return;
    importing = true;

    toast(`正在导入 ${file.name} …`);
    try {
      const data = await importRecords(file);

      let message = `导入成功 ${data.imported} 条`;
      if (data.duplicates) message += `，跳过重复 ${data.duplicates} 条`;
      if (data.errors && data.errors.length) message += `，${data.errors.length} 行未识别`;
      toast(message, data.imported ? 'ok' : 'error');
      await loadRecords();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      importing = false;
      $('fileInput').value = '';
    }
  });

  const menu = $('exportMenu');
  const exportBtn = $('btnExport');
  exportBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    const open = menu.classList.toggle('open');
    exportBtn.setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('click', () => {
    menu.classList.remove('open');
    exportBtn.setAttribute('aria-expanded', 'false');
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') menu.classList.remove('open');
  });
  menu.addEventListener('click', (event) => {
    const item = event.target.closest('[data-export]');
    if (!item) return;
    const kind = item.dataset.export;
    exportRecords(kind);
    menu.classList.remove('open');
  });

  $('btnRefresh').addEventListener('click', () => loadRecords(true));

  $('btnClear').addEventListener('click', async () => {
    if (state.readonly) return;
    if (!state.records.length) return toast('现在没有记录可清空');
    const ok = confirm('确定清空全部消费记录吗？此操作不可恢复。\n\n建议先「导出 → JSON」备份。');
    if (!ok) return;
    try {
      await api('/api/records', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: 'CLEAR' }),
      });
      toast('已清空全部记录');
      await loadRecords();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

/* ------------------------------------------------------------ 编辑 / 删除 */

function findRecord(id) {
  return state.records.find((r) => String(r.id) === String(id));
}

function openEdit(id) {
  if (state.readonly) return;
  const record = findRecord(id);
  if (!record) return;
  if ($('editDialog').open) return;
  state.editingId = record.id;

  $('eName').value = record.name;
  $('eAmount').value = record.amount;
  $('eDate').value = record.date;
  $('eNote').value = record.note || '';

  const select = $('eCategory');
  if (![...select.options].some((o) => o.value === record.category)) {
    const option = document.createElement('option');
    option.value = record.category;
    option.textContent = record.category;
    select.appendChild(option);
  }
  select.value = record.category;

  $('editDialog').showModal();
}

function closeEdit() {
  state.editingId = null;
  $('editDialog').close();
}

async function saveEdit() {
  if (!state.editingId) return;
  const payload = {
    name: $('eName').value.trim(),
    amount: $('eAmount').value,
    category: $('eCategory').value,
    date: $('eDate').value,
    note: $('eNote').value.trim(),
  };
  if (!payload.name) return toast('请填写消费项目', 'error');
  if (!(Number(payload.amount) > 0)) return toast('金额要大于 0', 'error');

  $('editSave').disabled = true;
  try {
    await api(`/api/records/${state.editingId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    closeEdit();
    await loadRecords();
    toast('修改已保存');
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    $('editSave').disabled = false;
  }
}

async function removeRecord(id) {
  const record = findRecord(id);
  if (!record) return;
  if (!confirm(`删除「${record.name}」${money(record.amount)} 这笔记录？`)) return;
  try {
    await api(`/api/records/${id}`, { method: 'DELETE' });
    await loadRecords();
    toast('已删除');
  } catch (err) {
    toast(err.message, 'error');
  }
}

function bindEdit() {
  $('recordList').addEventListener('click', (event) => {
    if (state.readonly) return;
    const button = event.target.closest('button[data-act]');
    if (!button) return;
    const row = button.closest('.record');
    if (!row) return;
    const id = row.dataset.id;
    if (button.dataset.act === 'edit') openEdit(id);
    else if (button.dataset.act === 'del') removeRecord(id);
  });

  $('editForm').addEventListener('submit', (event) => {
    event.preventDefault();
    saveEdit();
  });
  $('editClose').addEventListener('click', closeEdit);
  $('editCancel').addEventListener('click', closeEdit);
  $('editDialog').addEventListener('click', (event) => {
    if (event.target === $('editDialog')) closeEdit();
  });
  $('editDialog').addEventListener('close', () => {
    state.editingId = null;
  });
  $('editDelete').addEventListener('click', async () => {
    const id = state.editingId;
    if (!id) return;
    if (!confirm('删除这条记录？')) return;
    try {
      await api(`/api/records/${id}`, { method: 'DELETE' });
      closeEdit();
      await loadRecords();
      toast('已删除');
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

/* ------------------------------------------------------------ 图表切换 */

function bindChartTabs() {
  syncChartTabs();
  $('chartTabs').addEventListener('click', (event) => {
    const button = event.target.closest('[data-chart]');
    if (!button) return;
    state.chart = button.dataset.chart;
    syncChartTabs();
    renderChart();
  });
}

function syncChartTabs() {
  [...$('chartTabs').querySelectorAll('[data-chart]')].forEach((btn) => {
    const active = btn.dataset.chart === state.chart;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
}

/* ------------------------------------------------------------ 登录 / 注册 */

function renderAuthUI() {
  const area = $('authArea');
  if (!area) return;
  area.innerHTML = '';

  const button = document.createElement('button');
  button.type = 'button';
  button.id = 'btnAuth';
  button.className = 'btn btn-auth ' + (state.authenticated ? 'btn-ghost' : 'btn-primary');
  button.textContent = state.authenticated ? '👤' : '登录';
  button.title = state.authenticated ? `已登录：${state.user?.email || state.user?.username || ''}` : '登录 / 注册';
  button.setAttribute('aria-label', state.authenticated ? '账户' : '登录或注册');
  button.addEventListener('click', () => openAuth(state.authenticated ? 'account' : 'login'));
  area.appendChild(button);
}

function switchAuthTab(tab) {
  const isLogin = tab === 'login';
  $('authTitle').textContent = isLogin ? '登录' : '注册';
  [...$('authTabs').querySelectorAll('[data-auth-tab]')].forEach((button) => {
    button.classList.toggle('active', button.dataset.authTab === tab);
  });
  $('loginForm').hidden = !isLogin;
  $('registerForm').hidden = isLogin;
  $('loginMsg').textContent = '';
  $('regMsg').textContent = '';
}

function openAuth(mode = 'login') {
  const dialog = $('authDialog');
  if (!dialog) return;

  $('authTitle').textContent = state.authenticated ? '账户' : (mode === 'register' ? '注册' : '登录');
  $('authTabs').hidden = state.authenticated;
  $('loginForm').hidden = state.authenticated || mode === 'register';
  $('registerForm').hidden = state.authenticated || mode !== 'register';
  $('accountPanel').hidden = !state.authenticated;
  $('loginMsg').textContent = '';
  $('regMsg').textContent = '';
  if (state.authenticated) {
    $('accountName').textContent = state.user?.email || state.user?.username || '';
  } else {
    const tab = mode === 'register' ? 'register' : 'login';
    [...$('authTabs').querySelectorAll('[data-auth-tab]')].forEach((button) => {
      button.classList.toggle('active', button.dataset.authTab === tab);
    });
  }
  if (!dialog.open) dialog.showModal();
}

async function afterAuth(user) {
  $('authDialog').close();
  toast(`已登录：${user.email || user.username}`);
  await loadInfo();
  await loadRecords();
}

function bindAuth() {
  $('authTabs').addEventListener('click', (event) => {
    const button = event.target.closest('[data-auth-tab]');
    if (button) switchAuthTab(button.dataset.authTab);
  });

  $('authClose').addEventListener('click', () => $('authDialog').close());
  $('authDialog').addEventListener('click', (event) => {
    if (event.target === $('authDialog')) $('authDialog').close();
  });
  $('authDialog').addEventListener('close', () => {
    $('loginMsg').textContent = '';
    $('regMsg').textContent = '';
  });

  $('loginForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = $('loginUser').value.trim();
    const password = $('loginPass').value;
    if (!email || !password) {
      $('loginMsg').textContent = '请输入邮箱和密码';
      return;
    }
    $('loginBtn').disabled = true;
    $('loginMsg').textContent = '登录中…';
    try {
      const data = await api('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      $('loginPass').value = '';
      await afterAuth(data.user);
    } catch (err) {
      $('loginMsg').textContent = err.message;
    } finally {
      $('loginBtn').disabled = false;
    }
  });

  $('registerForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = $('regUser').value.trim();
    const password = $('regPass').value;
    const confirm = $('regPass2').value;
    if (password.length < 6) {
      $('regMsg').textContent = '密码至少 6 位';
      return;
    }
    if (password !== confirm) {
      $('regMsg').textContent = '两次输入的密码不一致';
      return;
    }
    $('registerBtn').disabled = true;
    $('regMsg').textContent = '注册中…';
    try {
      const data = await api('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      $('regPass').value = '';
      $('regPass2').value = '';
      await afterAuth(data.user);
    } catch (err) {
      $('regMsg').textContent = err.message;
    } finally {
      $('registerBtn').disabled = false;
    }
  });

  $('btnLogout').addEventListener('click', async () => {
    try {
      await api('/api/auth/logout', { method: 'POST' });
      $('authDialog').close();
      toast('已退出登录');
      await loadInfo();
      state.records = [];
      state.filtered = [];
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  $('guestLogin').addEventListener('click', () => openAuth('login'));
  $('guestRegister').addEventListener('click', () => openAuth('register'));
}

/* ------------------------------------------------------------ 分享 */

async function openShare() {
  if ($('shareDialog').open) return;
  try {
    const list = $('shareList');
    list.innerHTML = '';

    const entries = [['网址', location.origin + location.pathname]];
    const note = $('shareNote');
    note.textContent = '每个账号只能看到自己的消费记录，数据保存在云端。';

    entries.forEach(([label, url]) => {
      const row = document.createElement('div');
      row.className = 'share-row';

      const tag = document.createElement('span');
      tag.className = 'share-label';
      tag.textContent = label;

      const code = document.createElement('code');
      code.className = 'share-url';
      code.textContent = url;

      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'share-copy';
      copy.textContent = '复制';
      copy.addEventListener('click', () => copyText(url, copy));

      row.append(tag, code, copy);
      list.appendChild(row);
    });

    $('shareDialog').showModal();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function copyText(text, button) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    document.execCommand('copy');
    area.remove();
  }
  button.textContent = '已复制';
  setTimeout(() => {
    button.textContent = '复制';
  }, 1500);
}

function bindShare() {
  $('btnShare').addEventListener('click', openShare);
  $('shareClose').addEventListener('click', () => $('shareDialog').close());
  $('shareDialog').addEventListener('click', (event) => {
    if (event.target === $('shareDialog')) $('shareDialog').close();
  });
}

/* ------------------------------------------------------------ 启动 */

async function init() {
  $('fDate').value = todayStr();
  const now = new Date();
  $('todayHint').textContent = new Intl.DateTimeFormat('zh-CN', {
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  }).format(now);

  bindForm();
  bindFilters();
  bindImportExport();
  bindEdit();
  bindChartTabs();
  bindShare();
  bindAuth();
  await loadInfo();
  if (state.authenticated) {
    loadRecords();
  } else {
    state.records = [];
    state.filtered = [];
  }
}

init();
