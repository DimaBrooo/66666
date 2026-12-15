let currentUser = null;
let clubsCache = [];
let clientsCache = [];
let activeView = 'dashboard';
let lastDashboard = null;
let scheduleClubId = null;

const DAY_NAMES = ['', 'Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье'];
const DAY_SHORT = ['', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const MONTHS_SHORT = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const MEMBERSHIP_LABELS = { monthly: 'Месячный', quarterly: 'Квартальный', yearly: 'Годовой' };
const MEMBERSHIP_PRICES = { monthly: 5000, quarterly: 13500, yearly: 48000 };
const MEMBERSHIP_MONTHS = { monthly: 1, quarterly: 3, yearly: 12 };
const PAYMENT_LABELS = { cash: 'Наличные', card: 'Карта', transfer: 'Перевод' };
const STATUS_LABELS = { active: 'Активен', frozen: 'Заморожен', expired: 'Истёк', inactive: 'Неактивен' };
const ROLE_LABELS = { admin: 'Администратор сети', manager: 'Менеджер клуба' };

const VIEW_META = {
    dashboard: ['Дашборд', 'Ключевые показатели и динамика'],
    clubs: ['Клубы', 'Клубы сети и расписание групповых тренировок'],
    clients: ['Клиенты', 'База клиентов, абонементы и статусы'],
    payments: ['Платежи', 'История оплат по клиентам'],
    visits: ['Посещения', 'Журнал визитов в клубы'],
    schedule: ['Расписание', 'Групповые тренировки по дням недели'],
    users: ['Сотрудники', 'Учётные записи и права доступа']
};

document.addEventListener('DOMContentLoaded', () => {
    setupEventListeners();
    checkAuth();
    window.addEventListener('resize', debounce(() => {
        if (activeView === 'dashboard' && lastDashboard) renderDashboardCharts(lastDashboard);
    }, 200));
});

// ==================== УТИЛИТЫ ====================

function debounce(fn, ms) {
    let t;
    return (...args) => {
        clearTimeout(t);
        t = setTimeout(() => fn(...args), ms);
    };
}

function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function toDateStr(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function todayStr() {
    return toDateStr(new Date());
}

function parseDate(s) {
    const [y, m, d] = String(s).split('-').map(Number);
    return new Date(y, m - 1, d);
}

function addDays(dateStr, days) {
    const d = parseDate(dateStr);
    d.setDate(d.getDate() + days);
    return toDateStr(d);
}

function addMonths(dateStr, months) {
    const [y, m, d] = String(dateStr).split('-').map(Number);
    const target = new Date(y, m - 1 + months, 1);
    const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
    target.setDate(Math.min(d, lastDay));
    return toDateStr(target);
}

function daysBetween(fromStr, toStr) {
    const a = parseDate(fromStr);
    const b = parseDate(toStr);
    return Math.round((b - a) / 86400000);
}

function fmtDate(s) {
    if (!s) return '—';
    const [y, m, d] = String(s).slice(0, 10).split('-');
    return `${d}.${m}.${y}`;
}

function fmtMoney(n) {
    return `${Math.round(Number(n) || 0).toLocaleString('ru-RU')} ₽`;
}

function fmtCompact(n) {
    const v = Number(n) || 0;
    if (Math.abs(v) >= 1000000) return (v / 1000000).toFixed(v % 1000000 ? 1 : 0).replace('.', ',') + ' млн';
    if (Math.abs(v) >= 1000) return (v / 1000).toFixed(v % 1000 ? 1 : 0).replace('.', ',') + ' тыс';
    return String(v);
}

function plural(n, one, few, many) {
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return one;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
    return many;
}

function statusLabel(status) {
    return STATUS_LABELS[status] || status;
}

function statusClass(status) {
    if (status === 'active') return 'badge badge-green';
    if (status === 'frozen') return 'badge badge-frozen';
    if (status === 'expired') return 'badge badge-danger';
    return 'badge badge-muted';
}

function showNotification(message, type = 'info') {
    document.querySelectorAll('.notification').forEach(el => el.remove());
    const el = document.createElement('div');
    el.className = `notification notification-${type}`;
    el.textContent = message;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 3200);
}

async function api(url, options = {}) {
    const opts = { ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } };
    if (opts.body && typeof opts.body !== 'string') opts.body = JSON.stringify(opts.body);
    const res = await fetch(url, opts);
    let data = null;
    try { data = await res.json(); } catch { /* пустой ответ */ }
    if (res.status === 401 && !url.includes('/api/login')) {
        currentUser = null;
        showAuthScreen();
        throw new Error('Сессия истекла, войдите заново');
    }
    if (!res.ok) throw new Error((data && data.error) || 'Ошибка запроса');
    return data;
}

function isAdmin() {
    return currentUser && currentUser.role === 'admin';
}

function getSelectedClubId() {
    if (!isAdmin()) return currentUser ? currentUser.club_id : null;
    const val = document.getElementById('clubFilter').value;
    return val ? Number(val) : null;
}

function clubQuery() {
    const id = getSelectedClubId();
    return id ? `?club_id=${id}` : '';
}

function currentClubName() {
    const id = getSelectedClubId();
    const club = clubsCache.find(c => c.id === Number(id));
    return club ? club.name : null;
}

// ==================== АВТОРИЗАЦИЯ ====================

function setupEventListeners() {
    document.getElementById('loginForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const username = document.getElementById('loginUsername').value.trim();
        const password = document.getElementById('loginPassword').value;
        try {
            const data = await api('/api/login', { method: 'POST', body: { username, password } });
            currentUser = data.user;
            await enterApp();
            showNotification('Вход выполнен', 'success');
        } catch (err) {
            showNotification(err.message || 'Ошибка соединения с сервером', 'error');
        }
    });

    document.getElementById('searchInput').addEventListener('input', debounce(renderClientsTable, 200));
    document.getElementById('statusFilter').addEventListener('change', renderClientsTable);
    document.getElementById('clubFilter').addEventListener('change', () => {
        loadClubs().then(() => switchView(activeView, true));
    });
    document.getElementById('scheduleClub').addEventListener('change', (e) => {
        scheduleClubId = Number(e.target.value) || null;
        loadSchedule();
    });

    document.getElementById('userForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
            await api('/api/users', {
                method: 'POST',
                body: {
                    username: document.getElementById('newUsername').value.trim(),
                    password: document.getElementById('newPassword').value,
                    role: document.getElementById('newRole').value,
                    club_id: Number(document.getElementById('newUserClub').value) || null
                }
            });
            showNotification('Сотрудник добавлен', 'success');
            e.target.reset();
            toggleUserClubSelect();
            loadUsers();
        } catch (err) {
            showNotification(err.message, 'error');
        }
    });
    document.getElementById('newRole').addEventListener('change', toggleUserClubSelect);

    document.getElementById('modal').addEventListener('click', (e) => {
        if (e.target.id === 'modal') closeModal();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { closeModal(); hideTip(); }
    });
}

function toggleUserClubSelect() {
    const role = document.getElementById('newRole').value;
    const sel = document.getElementById('newUserClub');
    sel.disabled = role === 'admin';
    if (role === 'admin') sel.value = '';
}

async function checkAuth() {
    try {
        const res = await fetch('/api/current-user');
        if (res.ok) {
            currentUser = await res.json();
            await enterApp();
        } else {
            showAuthScreen();
        }
    } catch {
        showAuthScreen();
    }
}

function showAuthScreen() {
    document.getElementById('authScreen').style.display = 'flex';
    document.getElementById('appShell').style.display = 'none';
}

async function enterApp() {
    document.getElementById('authScreen').style.display = 'none';
    document.getElementById('appShell').style.display = 'flex';

    document.getElementById('userName').textContent = currentUser.username;
    document.getElementById('userRole').textContent = ROLE_LABELS[currentUser.role] || currentUser.role;
    document.getElementById('userAvatar').textContent = (currentUser.username || '?').slice(0, 1).toUpperCase();

    document.querySelectorAll('.admin-only').forEach(el => {
        el.style.display = isAdmin() ? '' : 'none';
    });

    await loadClubs();
    switchView('dashboard');
}

async function logout() {
    try {
        await fetch('/api/logout', { method: 'POST' });
    } catch { /* игнорируем */ }
    currentUser = null;
    lastDashboard = null;
    showAuthScreen();
    showNotification('Вы вышли из системы', 'info');
}

// ==================== НАВИГАЦИЯ ====================

async function switchView(view, force = false) {
    if (!VIEW_META[view]) view = 'dashboard';
    if (view === 'users' && !isAdmin()) view = 'dashboard';
    if (!force && view === activeView && document.querySelector(`#view-${view}`).classList.contains('loaded')) return;

    activeView = view;
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === view));
    document.getElementById(`view-${view}`).classList.add('active');

    const [title, subtitle] = VIEW_META[view];
    document.getElementById('viewTitle').textContent = title;
    document.getElementById('viewSubtitle').textContent = subtitle;

    const filter = document.getElementById('clubFilter');
    filter.style.display = isAdmin() ? '' : 'none';

    try {
        if (view === 'dashboard') await loadDashboard();
        else if (view === 'clubs') await loadClubsView();
        else if (view === 'clients') await loadClients();
        else if (view === 'payments') await loadPayments();
        else if (view === 'visits') await loadVisits();
        else if (view === 'schedule') await initScheduleView();
        else if (view === 'users') await loadUsers();
        document.getElementById(`view-${view}`).classList.add('loaded');
    } catch (err) {
        showNotification(err.message, 'error');
    }
}

async function refreshCurrentView() {
    document.getElementById(`view-${activeView}`).classList.remove('loaded');
    await switchView(activeView, true);
}

// ==================== КЛУБЫ (кэш) ====================

async function loadClubs() {
    clubsCache = await api('/api/clubs');

    const filter = document.getElementById('clubFilter');
    const currentVal = filter.value;
    if (isAdmin()) {
        filter.innerHTML = '<option value="">Все клубы</option>' +
            clubsCache.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
        filter.value = clubsCache.some(c => String(c.id) === currentVal) ? currentVal : '';
    } else {
        filter.innerHTML = '';
    }

    const clientClub = document.getElementById('clientClub');
    if (clientClub) {
        clientClub.innerHTML = '<option value="">Выберите клуб</option>' +
            clubsCache.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
    }

    const newUserClub = document.getElementById('newUserClub');
    if (newUserClub) {
        newUserClub.innerHTML = '<option value="">Не выбран</option>' +
            clubsCache.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
    }

    const scheduleClub = document.getElementById('scheduleClub');
    if (scheduleClub) {
        const prev = scheduleClub.value;
        scheduleClub.innerHTML = clubsCache.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
        if (prev && clubsCache.some(c => String(c.id) === prev)) scheduleClub.value = prev;
    }
}

function renderClubCards() {
    const list = document.getElementById('clubsList');
    if (!clubsCache.length) {
        list.innerHTML = '<p class="muted">Клубы не найдены</p>';
        return;
    }
    list.innerHTML = clubsCache.map(c => `
        <div class="club-card" onclick="openClubDetails(${c.id})">
            <div class="club-card-head">
                <h3>${escapeHtml(c.name)}</h3>
                ${isAdmin() ? `<button class="icon-btn" title="Редактировать клуб" onclick="event.stopPropagation(); openClubForm(${c.id})">
                    <svg viewBox="0 0 24 24"><path d="M4 20h4l10.5-10.5-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></svg>
                </button>` : ''}
            </div>
            <div class="club-meta">${escapeHtml(c.address || 'Адрес не указан')}</div>
            <div class="club-meta">${escapeHtml(c.phone || '')}${c.email ? ' · ' + escapeHtml(c.email) : ''}</div>
            <div class="club-hours">${escapeHtml(c.working_hours || 'Часы работы не указаны')}</div>
            <div class="club-stats">
                <span class="badge">${c.clients_count || 0} ${plural(c.clients_count || 0, 'клиент', 'клиента', 'клиентов')}</span>
                <span class="badge badge-green">${c.active_clients || 0} активных</span>
            </div>
        </div>
    `).join('');
}

async function loadClubsView() {
    await loadClubs();
    renderClubCards();
}

async function openClubDetails(id) {
    try {
        const [club, schedule] = await Promise.all([
            api(`/api/clubs/${id}`),
            api(`/api/clubs/${id}/schedule`)
        ]);
        const byDay = {};
        for (let d = 1; d <= 7; d++) byDay[d] = [];
        (schedule || []).forEach(item => { if (byDay[item.day_of_week]) byDay[item.day_of_week].push(item); });

        const scheduleHtml = [1, 2, 3, 4, 5, 6, 7].map(day => {
            const items = byDay[day];
            const body = items.length
                ? items.map(i => `
                    <div class="schedule-item">
                        <div class="time">${i.start_time}–${i.end_time}</div>
                        <div class="title">${escapeHtml(i.title)}</div>
                        <div class="trainer">${escapeHtml(i.trainer || '')}${i.room ? ' · ' + escapeHtml(i.room) : ''}</div>
                    </div>`).join('')
                : '<div class="schedule-empty">Нет занятий</div>';
            return `<div class="schedule-day"><h4>${DAY_NAMES[day]}</h4>${body}</div>`;
        }).join('');

        openModal(`
            <div class="club-detail-header">
                <h2>${escapeHtml(club.name)}</h2>
                <div class="club-detail-meta">${escapeHtml(club.address || '')}</div>
                <div class="club-detail-meta">${escapeHtml(club.phone || '')}${club.email ? ' · ' + escapeHtml(club.email) : ''}</div>
                <div class="club-detail-meta accent-text">${escapeHtml(club.working_hours || '')}</div>
                <p class="club-detail-desc">${escapeHtml(club.description || '')}</p>
                <div class="club-stats">
                    <span class="badge">${club.clients_count || 0} клиентов</span>
                    <span class="badge badge-green">${club.active_clients || 0} активных</span>
                </div>
                <div class="modal-actions">
                    <button class="btn btn-primary btn-sm" onclick="closeModal(); openScheduleForClub(${club.id})">Расписание клуба</button>
                    ${isAdmin() ? `<button class="btn btn-ghost btn-sm" onclick="openClubForm(${club.id})">Редактировать</button>
                    <button class="btn btn-danger btn-sm" onclick="deleteClub(${club.id})">Закрыть клуб</button>` : ''}
                </div>
            </div>
            <div class="schedule-title">Расписание групповых тренировок на неделю</div>
            <div class="schedule-week">${scheduleHtml}</div>
        `, { wide: true });
    } catch (err) {
        showNotification(err.message, 'error');
    }
}

function openClubForm(id = null) {
    const club = id ? clubsCache.find(c => c.id === id) : null;
    openModal(`
        <h2>${club ? 'Редактировать клуб' : 'Новый клуб'}</h2>
        <form id="clubForm" class="modal-form">
            <div class="form-group">
                <label for="clubName">Название *</label>
                <input type="text" id="clubName" required value="${club ? escapeHtml(club.name) : ''}">
            </div>
            <div class="form-grid form-grid-2">
                <div class="form-group">
                    <label for="clubAddress">Адрес</label>
                    <input type="text" id="clubAddress" value="${club ? escapeHtml(club.address || '') : ''}">
                </div>
                <div class="form-group">
                    <label for="clubPhone">Телефон</label>
                    <input type="tel" id="clubPhone" value="${club ? escapeHtml(club.phone || '') : ''}">
                </div>
                <div class="form-group">
                    <label for="clubEmail">Email</label>
                    <input type="email" id="clubEmail" value="${club ? escapeHtml(club.email || '') : ''}">
                </div>
                <div class="form-group">
                    <label for="clubHours">Часы работы</label>
                    <input type="text" id="clubHours" value="${club ? escapeHtml(club.working_hours || '') : 'Пн–Пт 07:00–23:00, Сб–Вс 09:00–21:00'}">
                </div>
            </div>
            <div class="form-group">
                <label for="clubDescription">Описание</label>
                <textarea id="clubDescription" rows="2">${club ? escapeHtml(club.description || '') : ''}</textarea>
            </div>
            <div class="modal-actions">
                <button type="submit" class="btn btn-primary">${club ? 'Сохранить' : 'Создать клуб'}</button>
                <button type="button" class="btn btn-ghost" onclick="closeModal()">Отмена</button>
            </div>
        </form>
    `);
    document.getElementById('clubForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const body = {
            name: document.getElementById('clubName').value.trim(),
            address: document.getElementById('clubAddress').value.trim(),
            phone: document.getElementById('clubPhone').value.trim(),
            email: document.getElementById('clubEmail').value.trim(),
            working_hours: document.getElementById('clubHours').value.trim(),
            description: document.getElementById('clubDescription').value.trim()
        };
        try {
            if (club) await api(`/api/clubs/${club.id}`, { method: 'PUT', body });
            else await api('/api/clubs', { method: 'POST', body });
            showNotification(club ? 'Клуб обновлён' : 'Клуб создан', 'success');
            closeModal();
            await loadClubs();
            refreshCurrentView();
        } catch (err) {
            showNotification(err.message, 'error');
        }
    });
}

async function deleteClub(id) {
    if (!confirm('Закрыть клуб? Он перестанет отображаться в списке (если в нём нет активных клиентов).')) return;
    try {
        await api(`/api/clubs/${id}`, { method: 'DELETE' });
        showNotification('Клуб закрыт', 'success');
        closeModal();
        await loadClubs();
        refreshCurrentView();
    } catch (err) {
        showNotification(err.message, 'error');
    }
}

function openScheduleForClub(clubId) {
    scheduleClubId = clubId;
    switchView('schedule');
}

// ==================== ДАШБОРД ====================

async function loadDashboard() {
    const data = await api('/api/dashboard' + clubQuery());
    lastDashboard = data;
    renderKpis(data);
    renderDashboardCharts(data);
    renderReminders(data.expiring);
    renderActivity(data.activity);
}

function renderKpis(d) {
    const visitDelta = d.visits.today - d.visits.yesterday;
    const visitDeltaHtml = visitDelta === 0
        ? '<span class="kpi-delta flat">= столько же, что вчера</span>'
        : `<span class="kpi-delta ${visitDelta > 0 ? 'up' : 'down'}">${visitDelta > 0 ? '↑' : '↓'} ${visitDelta > 0 ? '+' : '−'}${Math.abs(visitDelta)} к вчера</span>`;

    let revDeltaHtml = '<span class="kpi-delta flat">нет данных за прошлый месяц</span>';
    if (d.revenue.prev_month > 0) {
        const pct = Math.round((d.revenue.this_month - d.revenue.prev_month) / d.revenue.prev_month * 100);
        if (pct === 0) revDeltaHtml = '<span class="kpi-delta flat">= на уровне прошлого месяца</span>';
        else revDeltaHtml = `<span class="kpi-delta ${pct > 0 ? 'up' : 'down'}">${pct > 0 ? '↑' : '↓'} ${pct > 0 ? '+' : '−'}${Math.abs(pct)}% к прошлому месяцу</span>`;
    } else if (d.revenue.this_month > 0) {
        revDeltaHtml = `<span class="kpi-delta flat">${d.revenue.payments_this_month} ${plural(d.revenue.payments_this_month, 'платёж', 'платежа', 'платежей')} за месяц</span>`;
    }

    const c = d.clients;
    const expiringText = d.expiring_count > 0
        ? `<span class="kpi-delta warn">${d.expiring_count} ${plural(d.expiring_count, 'клиент требует', 'клиента требуют', 'клиентов требуют')} продления</span>`
        : '<span class="kpi-delta flat">всё под контролем</span>';

    document.getElementById('kpiGrid').innerHTML = `
        <div class="kpi-card">
            <div class="kpi-label">Клиентов всего</div>
            <div class="kpi-value">${c.total_clients}</div>
            <span class="kpi-delta flat">+${c.new_this_month} за этот месяц</span>
        </div>
        <div class="kpi-card">
            <div class="kpi-label">Активные абонементы</div>
            <div class="kpi-value">${c.active_clients}</div>
            <span class="kpi-delta flat">${c.expired_clients} истекли · ${c.frozen_clients} заморожены</span>
        </div>
        <div class="kpi-card">
            <div class="kpi-label">Посещений сегодня</div>
            <div class="kpi-value">${d.visits.today}</div>
            ${visitDeltaHtml}
        </div>
        <div class="kpi-card">
            <div class="kpi-label">Доход за месяц</div>
            <div class="kpi-value">${fmtMoney(d.revenue.this_month)}</div>
            ${revDeltaHtml}
        </div>
        <div class="kpi-card">
            <div class="kpi-label">Истекают за 7 дней</div>
            <div class="kpi-value">${d.expiring_count}</div>
            ${expiringText}
        </div>
        <div class="kpi-card">
            <div class="kpi-label">Клубов в сети</div>
            <div class="kpi-value">${d.clients_by_club.length}</div>
            <span class="kpi-delta flat">${getSelectedClubId() ? 'фильтр по клубу' : 'все клубы'}</span>
        </div>
    `;
}

function renderDashboardCharts(d) {
    renderColumnChart(document.getElementById('chartRevenue'), {
        data: d.revenue_by_month,
        labelKey: 'month',
        valueKey: 'revenue',
        formatLabel: (m) => MONTHS_SHORT[Number(String(m).split('-')[1]) - 1],
        formatValue: fmtMoney,
        formatTick: fmtCompact,
        tooltipTitle: (m) => {
            const [y, mo] = String(m).split('-');
            return `${MONTHS_SHORT[Number(mo) - 1]} ${y}`;
        }
    });

    renderColumnChart(document.getElementById('chartVisits'), {
        data: d.visits_by_day,
        labelKey: 'date',
        valueKey: 'count',
        formatLabel: (s) => { const [, m, dd] = String(s).split('-'); return `${Number(dd)}.${m}`; },
        formatValue: (v) => `${v} ${plural(v, 'визит', 'визита', 'визитов')}`,
        formatTick: (v) => String(v),
        tooltipTitle: (s) => fmtDate(s)
    });

    renderHBarChart(document.getElementById('chartClubs'), d.clients_by_club.map(c => ({
        label: c.name,
        value: c.clients_count,
        sub: `${c.active_count} активных`
    })), {
        formatValue: (v) => `${v} ${plural(v, 'клиент', 'клиента', 'клиентов')}`
    });

    const methodColors = { cash: 'var(--series-1)', card: 'var(--series-2)', transfer: 'var(--series-3)' };
    renderSegmentedBar(document.getElementById('chartMethods'),
        d.payment_methods.map(m => ({
            key: m.method,
            label: PAYMENT_LABELS[m.method] || m.method,
            value: Number(m.total),
            count: m.count,
            color: methodColors[m.method] || 'var(--text-muted)'
        })),
        { formatValue: fmtMoney, emptyText: 'За этот месяц платежей ещё нет' });
}

function renderReminders(reminders) {
    const list = document.getElementById('remindersList');
    if (!reminders || !reminders.length) {
        list.innerHTML = '<div class="empty-state">Нет абонементов, истекающих в ближайшие 7 дней</div>';
        return;
    }
    list.innerHTML = reminders.map(r => {
        const days = Number(r.days_left);
        const when = days <= 0 ? 'сегодня' : days === 1 ? 'завтра' : `через ${days} ${plural(days, 'день', 'дня', 'дней')}`;
        return `
        <div class="reminder-item">
            <div>
                <strong class="link" onclick="openClientCard(${r.client_id})">${escapeHtml(r.full_name)}</strong>
                <div class="reminder-sub">${escapeHtml(r.club_name || '—')} · ${escapeHtml(r.phone)} · ${escapeHtml(MEMBERSHIP_LABELS[r.type] || r.type)}</div>
            </div>
            <div class="reminder-right">
                <span class="reminder-when">до ${fmtDate(r.end_date)} · ${when}</span>
                <button class="btn btn-primary btn-sm" onclick="openRenew(${r.client_id}, '${escapeHtml(r.full_name)}', '${r.end_date}', '${r.type}')">Продлить</button>
            </div>
        </div>`;
    }).join('');
}

function renderActivity(items) {
    const list = document.getElementById('activityList');
    if (!items || !items.length) {
        list.innerHTML = '<div class="empty-state">Пока нет событий</div>';
        return;
    }
    list.innerHTML = items.map(a => {
        const isVisit = a.type === 'visit';
        const time = a.time ? ` в ${String(a.time).slice(0, 5)}` : '';
        const main = isVisit
            ? `Визит${time}`
            : `Платёж ${fmtMoney(a.amount)}${a.description ? ' · ' + escapeHtml(a.description) : ''}`;
        return `
        <div class="activity-item" onclick="openClientCard(${a.client_id})">
            <span class="activity-dot ${isVisit ? 'visit' : 'payment'}"></span>
            <div class="activity-body">
                <strong>${escapeHtml(a.full_name)}</strong>
                <span class="activity-sub">${main}${a.club_name ? ' · ' + escapeHtml(a.club_name) : ''}</span>
            </div>
            <span class="activity-date">${fmtDate(a.date)}</span>
        </div>`;
    }).join('');
}

// ==================== КЛИЕНТЫ ====================

async function loadClients() {
    clientsCache = await api('/api/clients' + clubQuery());
    renderClientsTable();
}

function renderClientsTable() {
    const query = document.getElementById('searchInput').value.trim().toLowerCase();
    const status = document.getElementById('statusFilter').value;
    const tbody = document.getElementById('clientsTableBody');

    const list = clientsCache.filter(c => {
        if (status && c.status !== status) return false;
        if (!query) return true;
        return [c.full_name, c.phone, c.email].some(v => String(v || '').toLowerCase().includes(query));
    });

    if (!list.length) {
        tbody.innerHTML = `<tr><td colspan="8" class="table-empty">${clientsCache.length ? 'Ничего не найдено' : 'Клиентов пока нет — добавьте первого'}</td></tr>`;
        return;
    }

    tbody.innerHTML = list.map(c => {
        const end = c.membership_end_date;
        const left = end ? daysBetween(todayStr(), end) : null;
        let endHtml = '—';
        if (end) {
            const cls = left < 0 ? 'end-expired' : left <= 7 ? 'end-soon' : '';
            const note = left < 0 ? `просрочен на ${Math.abs(left)} дн.` : left === 0 ? 'сегодня' : `${left} дн.`;
            endHtml = `<div class="${cls}">${fmtDate(end)}</div><div class="cell-sub">${note}</div>`;
        }
        return `
        <tr>
            <td>
                <div class="cell-main">${escapeHtml(c.full_name)}</div>
                <div class="cell-sub">${escapeHtml(c.phone)}</div>
            </td>
            <td><span class="club-tag">${escapeHtml(c.club_name || '—')}</span></td>
            <td>${escapeHtml(MEMBERSHIP_LABELS[c.membership_type] || c.membership_type)}</td>
            <td>${endHtml}</td>
            <td><span class="${statusClass(c.status)}">${statusLabel(c.status)}</span></td>
            <td>${c.visits_count || 0}</td>
            <td>${fmtMoney(c.total_paid)}</td>
            <td>
                <div class="actions">
                    <button class="btn btn-success btn-sm" onclick="openClientCard(${c.id})">Открыть</button>
                    <button class="btn btn-primary btn-sm" onclick="registerVisit(${c.id})" ${c.status !== 'active' ? `disabled title="${statusLabel(c.status)}"` : ''}>Визит</button>
                </div>
            </td>
        </tr>`;
    }).join('');
}

function openClientForm(client = null) {
    const isEdit = !!client;
    const selectedClub = client ? client.club_id : (getSelectedClubId() || '');
    const clubOptions = clubsCache.map(c =>
        `<option value="${c.id}" ${Number(selectedClub) === c.id ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('');
    const type = client ? client.membership_type : 'monthly';

    openModal(`
        <h2>${isEdit ? 'Редактировать клиента' : 'Новый клиент'}</h2>
        <form id="clientForm" class="modal-form">
            <div class="form-grid form-grid-2">
                <div class="form-group">
                    <label for="clientClub">Клуб *</label>
                    <select id="clientClub" required ${isAdmin() ? '' : 'disabled'}>${clubOptions}</select>
                </div>
                <div class="form-group">
                    <label for="fullName">ФИО *</label>
                    <input type="text" id="fullName" required value="${client ? escapeHtml(client.full_name) : ''}">
                </div>
                <div class="form-group">
                    <label for="phone">Телефон *</label>
                    <input type="tel" id="phone" required value="${client ? escapeHtml(client.phone) : ''}">
                </div>
                <div class="form-group">
                    <label for="email">Email</label>
                    <input type="email" id="email" value="${client ? escapeHtml(client.email || '') : ''}">
                </div>
                <div class="form-group">
                    <label for="birthDate">Дата рождения</label>
                    <input type="date" id="birthDate" value="${client ? (client.birth_date || '') : ''}">
                </div>
                <div class="form-group">
                    <label for="address">Адрес</label>
                    <input type="text" id="address" value="${client ? escapeHtml(client.address || '') : ''}">
                </div>
                <div class="form-group">
                    <label for="membershipType">Тип абонемента</label>
                    <select id="membershipType">
                        ${Object.keys(MEMBERSHIP_LABELS).map(k =>
                            `<option value="${k}" ${type === k ? 'selected' : ''}>${MEMBERSHIP_LABELS[k]} — ${MEMBERSHIP_PRICES[k].toLocaleString('ru-RU')} ₽</option>`).join('')}
                    </select>
                </div>
                <div class="form-group">
                    <label for="startDate">Дата начала</label>
                    <input type="date" id="startDate" value="${client ? (client.start_date || todayStr()) : todayStr()}">
                </div>
                <div class="form-group">
                    <label for="price">Стоимость, ₽</label>
                    <input type="number" id="price" min="0" value="${client ? client.price : MEMBERSHIP_PRICES[type]}">
                </div>
                <div class="form-group">
                    <label for="notes">Примечания</label>
                    <input type="text" id="notes" value="${client ? escapeHtml(client.notes || '') : ''}">
                </div>
            </div>
            ${!isEdit ? '<p class="form-hint">Абонемент и срок окончания будут созданы автоматически.</p>' : ''}
            <div class="modal-actions">
                <button type="submit" class="btn btn-primary">${isEdit ? 'Сохранить' : 'Добавить клиента'}</button>
                <button type="button" class="btn btn-ghost" onclick="closeModal()">Отмена</button>
            </div>
        </form>
    `);

    const typeSelect = document.getElementById('membershipType');
    const priceInput = document.getElementById('price');
    typeSelect.addEventListener('change', () => { priceInput.value = MEMBERSHIP_PRICES[typeSelect.value]; });

    document.getElementById('clientForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const body = {
            club_id: Number(document.getElementById('clientClub').value),
            full_name: document.getElementById('fullName').value.trim(),
            phone: document.getElementById('phone').value.trim(),
            email: document.getElementById('email').value.trim(),
            birth_date: document.getElementById('birthDate').value || null,
            address: document.getElementById('address').value.trim(),
            membership_type: typeSelect.value,
            start_date: document.getElementById('startDate').value || todayStr(),
            price: parseFloat(priceInput.value) || MEMBERSHIP_PRICES[typeSelect.value],
            notes: document.getElementById('notes').value.trim()
        };
        if (!body.club_id) { showNotification('Выберите клуб', 'error'); return; }
        try {
            if (isEdit) {
                await api(`/api/clients/${client.id}`, { method: 'PUT', body });
                showNotification('Клиент обновлён', 'success');
            } else {
                const res = await api('/api/clients', { method: 'POST', body });
                showNotification(`Клиент добавлен, абонемент действует до ${fmtDate(res.membership_end)}`, 'success');
            }
            closeModal();
            await refreshCurrentView();
        } catch (err) {
            showNotification(err.message, 'error');
        }
    });
}

async function openClientCard(id) {
    try {
        const [client, memberships, payments, visits] = await Promise.all([
            api(`/api/clients/${id}`),
            api(`/api/clients/${id}/memberships`),
            api(`/api/clients/${id}/payments`),
            api(`/api/clients/${id}/visits`)
        ]);

        const end = client.membership_end_date;
        const left = end ? daysBetween(todayStr(), end) : null;
        let endNote = '—';
        if (end) {
            endNote = left < 0 ? `истёк ${Math.abs(left)} дн. назад` : left === 0 ? 'истекает сегодня' : `осталось ${left} ${plural(left, 'день', 'дня', 'дней')}`;
        }
        const frozen = client.status === 'frozen';

        const payRows = payments.length
            ? payments.slice(0, 8).map(p => `
                <tr>
                    <td>${fmtDate(p.payment_date)}</td>
                    <td>${fmtMoney(p.amount)}</td>
                    <td>${escapeHtml(PAYMENT_LABELS[p.payment_method] || p.payment_method)}</td>
                    <td>${escapeHtml(p.description || '—')}</td>
                </tr>`).join('')
            : '<tr><td colspan="4" class="table-empty">Платежей нет</td></tr>';

        const visitRows = visits.length
            ? visits.slice(0, 8).map(v => `
                <tr>
                    <td>${fmtDate(v.visit_date)}</td>
                    <td>${String(v.check_in_time || '').slice(0, 5)}</td>
                    <td>${escapeHtml(v.created_by_name || '—')}</td>
                </tr>`).join('')
            : '<tr><td colspan="3" class="table-empty">Посещений нет</td></tr>';

        const membershipRows = memberships.length
            ? memberships.slice(0, 6).map(m => `
                <tr>
                    <td>${escapeHtml(MEMBERSHIP_LABELS[m.type] || m.type)}</td>
                    <td>${fmtDate(m.start_date)} — ${fmtDate(m.end_date)}</td>
                    <td>${fmtMoney(m.price)}</td>
                    <td><span class="${statusClass(m.status)}">${statusLabel(m.status)}</span></td>
                </tr>`).join('')
            : '<tr><td colspan="4" class="table-empty">Нет данных</td></tr>';

        openModal(`
            <div class="client-head">
                <div>
                    <h2>${escapeHtml(client.full_name)}</h2>
                    <div class="client-head-meta">
                        <span class="club-tag">${escapeHtml(client.club_name || '—')}</span>
                        <span class="${statusClass(client.status)}">${statusLabel(client.status)}</span>
                    </div>
                </div>
                <div class="client-head-actions">
                    <button class="btn btn-primary btn-sm" onclick="openClientForm(${JSON.stringify(client).replace(/"/g, '&quot;')})">Редактировать</button>
                </div>
            </div>

            <div class="info-grid">
                <div><span>Телефон</span><strong>${escapeHtml(client.phone)}</strong></div>
                <div><span>Email</span><strong>${escapeHtml(client.email || '—')}</strong></div>
                <div><span>Дата рождения</span><strong>${client.birth_date ? fmtDate(client.birth_date) : '—'}</strong></div>
                <div><span>Адрес</span><strong>${escapeHtml(client.address || '—')}</strong></div>
                <div><span>Абонемент</span><strong>${escapeHtml(MEMBERSHIP_LABELS[client.membership_type] || client.membership_type)} · ${fmtMoney(client.price)}</strong></div>
                <div><span>Окончание</span><strong>${end ? fmtDate(end) : '—'} <em class="cell-sub">(${endNote})</em></strong></div>
                <div><span>Оплачено всего</span><strong>${fmtMoney(client.total_paid)}</strong></div>
                <div><span>Посещений</span><strong>${client.visits_count || 0}</strong></div>
                ${client.notes ? `<div class="span-2"><span>Примечания</span><strong>${escapeHtml(client.notes)}</strong></div>` : ''}
            </div>

            <div class="card-actions">
                <button class="btn btn-primary" onclick="registerVisit(${client.id})" ${client.status !== 'active' ? 'disabled' : ''}>Отметить визит</button>
                <button class="btn btn-success" onclick="openPaymentForm(${client.id})">Добавить платёж</button>
                <button class="btn btn-accent" onclick="openRenew(${client.id}, '${escapeHtml(client.full_name)}', '${end || ''}', '${client.membership_type}')">Продлить абонемент</button>
                ${frozen
                    ? `<button class="btn btn-frozen" onclick="unfreezeClient(${client.id})">Разморозить</button>`
                    : `<button class="btn btn-frozen" onclick="openFreeze(${client.id}, '${escapeHtml(client.full_name)}')">Заморозить</button>`}
                <button class="btn btn-danger" onclick="deleteClient(${client.id}, '${escapeHtml(client.full_name)}')">Удалить</button>
            </div>

            <div class="card-section">
                <h3>История абонементов</h3>
                <div class="table-wrap"><table>
                    <thead><tr><th>Тип</th><th>Период</th><th>Стоимость</th><th>Статус</th></tr></thead>
                    <tbody>${membershipRows}</tbody>
                </table></div>
            </div>

            <div class="card-two-col">
                <div class="card-section">
                    <h3>Последние платежи</h3>
                    <div class="table-wrap"><table>
                        <thead><tr><th>Дата</th><th>Сумма</th><th>Способ</th><th>Описание</th></tr></thead>
                        <tbody>${payRows}</tbody>
                    </table></div>
                </div>
                <div class="card-section">
                    <h3>Последние посещения</h3>
                    <div class="table-wrap"><table>
                        <thead><tr><th>Дата</th><th>Время</th><th>Сотрудник</th></tr></thead>
                        <tbody>${visitRows}</tbody>
                    </table></div>
                </div>
            </div>
        `, { wide: true });
    } catch (err) {
        showNotification(err.message, 'error');
    }
}

async function registerVisit(clientId) {
    try {
        await api('/api/visits', { method: 'POST', body: { client_id: clientId } });
        showNotification('Посещение зарегистрировано', 'success');
        closeModal();
        await refreshCurrentView();
    } catch (err) {
        showNotification(err.message, 'error');
    }
}

function openQuickVisit() {
    if (!clientsCache.length) {
        showNotification('Сначала загрузите список клиентов', 'info');
    }
    const activeClients = clientsCache.filter(c => c.status === 'active');
    const rows = activeClients.length
        ? activeClients.map(c => `
            <button type="button" class="pick-item" onclick="registerVisit(${c.id})">
                <span>
                    <strong>${escapeHtml(c.full_name)}</strong>
                    <em>${escapeHtml(c.phone)} · ${escapeHtml(c.club_name || '')}</em>
                </span>
                <span class="pick-plus">+ Визит</span>
            </button>`).join('')
        : '<div class="empty-state">Нет клиентов с активным абонементом</div>';

    openModal(`
        <h2>Отметить визит</h2>
        <p class="muted modal-sub">Выберите клиента с активным абонементом</p>
        <input type="text" id="quickVisitSearch" placeholder="Поиск по имени или телефону..." oninput="filterPickList(this.value)">
        <div class="pick-list" id="pickList">${rows}</div>
    `);
    setTimeout(() => { const el = document.getElementById('quickVisitSearch'); if (el) el.focus(); }, 50);
}

function filterPickList(query) {
    const q = query.trim().toLowerCase();
    document.querySelectorAll('#pickList .pick-item').forEach(el => {
        el.style.display = el.textContent.toLowerCase().includes(q) ? '' : 'none';
    });
}

function openPaymentForm(clientId) {
    openModal(`
        <h2>Добавить платёж</h2>
        <form id="paymentForm" class="modal-form">
            <div class="form-grid form-grid-2">
                <div class="form-group">
                    <label for="payAmount">Сумма, ₽ *</label>
                    <input type="number" id="payAmount" min="1" required placeholder="5000">
                </div>
                <div class="form-group">
                    <label for="payMethod">Способ оплаты</label>
                    <select id="payMethod">
                        <option value="cash">Наличные</option>
                        <option value="card">Карта</option>
                        <option value="transfer">Перевод</option>
                    </select>
                </div>
                <div class="form-group">
                    <label for="payDate">Дата</label>
                    <input type="date" id="payDate" value="${todayStr()}">
                </div>
                <div class="form-group">
                    <label for="payDesc">Описание</label>
                    <input type="text" id="payDesc" placeholder="Оплата абонемента">
                </div>
            </div>
            <div class="modal-actions">
                <button type="submit" class="btn btn-primary">Добавить платёж</button>
                <button type="button" class="btn btn-ghost" onclick="closeModal()">Отмена</button>
            </div>
        </form>
    `);
    document.getElementById('paymentForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
            await api('/api/payments', {
                method: 'POST',
                body: {
                    client_id: clientId,
                    amount: parseFloat(document.getElementById('payAmount').value),
                    payment_method: document.getElementById('payMethod').value,
                    payment_date: document.getElementById('payDate').value || todayStr(),
                    description: document.getElementById('payDesc').value.trim() || 'Оплата абонемента'
                }
            });
            showNotification('Платёж добавлен', 'success');
            closeModal();
            await refreshCurrentView();
        } catch (err) {
            showNotification(err.message, 'error');
        }
    });
}

function openFreeze(clientId, name) {
    openModal(`
        <h2>Заморозить абонемент</h2>
        <p class="muted modal-sub">${escapeHtml(name)}</p>
        <form id="freezeForm" class="modal-form">
            <div class="form-group">
                <label for="freezeUntil">Заморозить до (необязательно)</label>
                <input type="date" id="freezeUntil" min="${todayStr()}">
            </div>
            <p class="form-hint">Пока абонемент заморожен, визиты недоступны. После разморозки срок действия продлится на число дней заморозки.</p>
            <div class="modal-actions">
                <button type="submit" class="btn btn-frozen">Заморозить</button>
                <button type="button" class="btn btn-ghost" onclick="closeModal()">Отмена</button>
            </div>
        </form>
    `);
    document.getElementById('freezeForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
            await api(`/api/clients/${clientId}/freeze`, {
                method: 'POST',
                body: { until: document.getElementById('freezeUntil').value || null }
            });
            showNotification('Абонемент заморожен', 'success');
            closeModal();
            await refreshCurrentView();
        } catch (err) {
            showNotification(err.message, 'error');
        }
    });
}

async function unfreezeClient(clientId) {
    if (!confirm('Разморозить абонемент клиента? Срок действия продлится на дни заморозки.')) return;
    try {
        const res = await api(`/api/clients/${clientId}/unfreeze`, { method: 'POST' });
        showNotification(res.message || 'Абонемент разморожен', 'success');
        closeModal();
        await refreshCurrentView();
    } catch (err) {
        showNotification(err.message, 'error');
    }
}

function openRenew(clientId, name, endDate, currentType) {
    const type = MEMBERSHIP_MONTHS[currentType] ? currentType : 'monthly';
    openModal(`
        <h2>Продлить абонемент</h2>
        <p class="muted modal-sub">${escapeHtml(name)}${endDate ? ` · текущий действует до ${fmtDate(endDate)}` : ''}</p>
        <form id="renewForm" class="modal-form">
            <div class="form-grid form-grid-2">
                <div class="form-group">
                    <label for="renewType">Тип абонемента</label>
                    <select id="renewType">
                        ${Object.keys(MEMBERSHIP_LABELS).map(k =>
                            `<option value="${k}" ${k === type ? 'selected' : ''}>${MEMBERSHIP_LABELS[k]} — ${MEMBERSHIP_PRICES[k].toLocaleString('ru-RU')} ₽</option>`).join('')}
                    </select>
                </div>
                <div class="form-group">
                    <label for="renewPrice">Стоимость, ₽</label>
                    <input type="number" id="renewPrice" min="0" value="${MEMBERSHIP_PRICES[type]}">
                </div>
            </div>
            <div class="renew-preview" id="renewPreview"></div>
            <label class="checkbox-row">
                <input type="checkbox" id="renewPay" checked>
                <span>Принять оплату сейчас</span>
            </label>
            <div class="form-grid form-grid-2" id="renewPayFields">
                <div class="form-group">
                    <label for="renewMethod">Способ оплаты</label>
                    <select id="renewMethod">
                        <option value="cash">Наличные</option>
                        <option value="card">Карта</option>
                        <option value="transfer">Перевод</option>
                    </select>
                </div>
            </div>
            <div class="modal-actions">
                <button type="submit" class="btn btn-primary">Продлить</button>
                <button type="button" class="btn btn-ghost" onclick="closeModal()">Отмена</button>
            </div>
        </form>
    `);

    const typeSel = document.getElementById('renewType');
    const priceInput = document.getElementById('renewPrice');
    const payCheck = document.getElementById('renewPay');
    const payFields = document.getElementById('renewPayFields');

    const updatePreview = () => {
        const t = typeSel.value;
        const start = endDate && endDate >= todayStr() ? addDays(endDate, 1) : todayStr();
        const end = addMonths(start, MEMBERSHIP_MONTHS[t]);
        document.getElementById('renewPreview').innerHTML =
            `Новый период: <strong>${fmtDate(start)} — ${fmtDate(end)}</strong> (${MEMBERSHIP_MONTHS[t]} ${plural(MEMBERSHIP_MONTHS[t], 'месяц', 'месяца', 'месяцев')})`;
    };
    typeSel.addEventListener('change', () => { priceInput.value = MEMBERSHIP_PRICES[typeSel.value]; updatePreview(); });
    payCheck.addEventListener('change', () => { payFields.style.display = payCheck.checked ? '' : 'none'; });
    updatePreview();

    document.getElementById('renewForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
            const res = await api(`/api/clients/${clientId}/renew`, {
                method: 'POST',
                body: {
                    membership_type: typeSel.value,
                    price: parseFloat(priceInput.value) || MEMBERSHIP_PRICES[typeSel.value],
                    payment_method: payCheck.checked ? document.getElementById('renewMethod').value : null,
                    description: 'Продление абонемента'
                }
            });
            showNotification(`Абонемент продлён до ${fmtDate(res.end_date)}`, 'success');
            closeModal();
            await refreshCurrentView();
        } catch (err) {
            showNotification(err.message, 'error');
        }
    });
}

async function deleteClient(id, name) {
    if (!confirm(`Удалить клиента ${name || ''}? Все его платежи и посещения также будут удалены.`)) return;
    try {
        await api(`/api/clients/${id}`, { method: 'DELETE' });
        showNotification('Клиент удалён', 'success');
        closeModal();
        await refreshCurrentView();
    } catch (err) {
        showNotification(err.message, 'error');
    }
}

// ==================== ПЛАТЕЖИ / ПОСЕЩЕНИЯ ====================

async function loadPayments() {
    const payments = await api('/api/payments' + clubQuery());
    document.getElementById('paymentsCount').textContent = payments.length;
    const tbody = document.getElementById('paymentsTableBody');
    if (!payments.length) {
        tbody.innerHTML = '<tr><td colspan="7" class="table-empty">Платежей пока нет</td></tr>';
        return;
    }
    tbody.innerHTML = payments.map(p => `
        <tr>
            <td>${fmtDate(p.payment_date)}</td>
            <td><span class="link" onclick="openClientCard(${p.client_id})">${escapeHtml(p.full_name)}</span></td>
            <td><span class="club-tag">${escapeHtml(p.club_name || '—')}</span></td>
            <td class="cell-money">${fmtMoney(p.amount)}</td>
            <td>${escapeHtml(PAYMENT_LABELS[p.payment_method] || p.payment_method)}</td>
            <td>${escapeHtml(p.description || '—')}</td>
            <td>${escapeHtml(p.created_by_name || '—')}</td>
        </tr>`).join('');
}

async function loadVisits() {
    const visits = await api('/api/visits' + clubQuery());
    document.getElementById('visitsCount').textContent = visits.length;
    const tbody = document.getElementById('visitsTableBody');
    if (!visits.length) {
        tbody.innerHTML = '<tr><td colspan="5" class="table-empty">Посещений пока нет</td></tr>';
        return;
    }
    tbody.innerHTML = visits.map(v => `
        <tr>
            <td>${fmtDate(v.visit_date)}</td>
            <td>${String(v.check_in_time || '').slice(0, 5)}</td>
            <td><span class="link" onclick="openClientCard(${v.client_id})">${escapeHtml(v.full_name)}</span></td>
            <td><span class="club-tag">${escapeHtml(v.club_name || '—')}</span></td>
            <td>${escapeHtml(v.created_by_name || '—')}</td>
        </tr>`).join('');
}

function exportCsv(kind) {
    window.location.href = `/api/export/${kind}.csv${clubQuery()}`;
}

// ==================== РАСПИСАНИЕ ====================

async function initScheduleView() {
    await loadClubs();
    const sel = document.getElementById('scheduleClub');
    if (!clubsCache.length) {
        document.getElementById('scheduleWeek').innerHTML = '<div class="empty-state">Нет доступных клубов</div>';
        return;
    }
    if (!scheduleClubId || !clubsCache.some(c => c.id === scheduleClubId)) {
        const filterClub = getSelectedClubId();
        scheduleClubId = filterClub || clubsCache[0].id;
    }
    sel.value = String(scheduleClubId);
    await loadSchedule();
}

async function loadSchedule() {
    if (!scheduleClubId) return;
    const schedule = await api(`/api/clubs/${scheduleClubId}/schedule`);
    const byDay = {};
    for (let d = 1; d <= 7; d++) byDay[d] = [];
    schedule.forEach(item => { if (byDay[item.day_of_week]) byDay[item.day_of_week].push(item); });

    const todayDow = ((new Date().getDay() + 6) % 7) + 1;
    document.getElementById('scheduleWeek').innerHTML = [1, 2, 3, 4, 5, 6, 7].map(day => {
        const items = byDay[day];
        const body = items.length
            ? items.map(i => `
                <div class="schedule-item">
                    <div class="schedule-item-head">
                        <div class="time">${i.start_time}–${i.end_time}</div>
                        <div class="schedule-item-actions">
                            <button class="icon-btn" title="Редактировать" onclick="openClassForm(${i.id})">
                                <svg viewBox="0 0 24 24"><path d="M4 20h4l10.5-10.5-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></svg>
                            </button>
                            <button class="icon-btn danger" title="Удалить" onclick="deleteClass(${i.id})">
                                <svg viewBox="0 0 24 24"><path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13h10l1-13"/></svg>
                            </button>
                        </div>
                    </div>
                    <div class="title">${escapeHtml(i.title)}</div>
                    <div class="trainer">${escapeHtml(i.trainer || '')}${i.room ? ' · ' + escapeHtml(i.room) : ''} · до ${i.capacity} чел.</div>
                </div>`).join('')
            : '<div class="schedule-empty">Нет занятий</div>';
        return `<div class="schedule-day ${day === todayDow ? 'today' : ''}">
            <h4>${DAY_NAMES[day]}${day === todayDow ? ' <span class="today-tag">сегодня</span>' : ''}</h4>${body}
        </div>`;
    }).join('');
}

async function openClassForm(classId = null) {
    if (!scheduleClubId) { showNotification('Выберите клуб', 'error'); return; }
    let cls = null;
    if (classId) {
        const schedule = await api(`/api/clubs/${scheduleClubId}/schedule`);
        cls = schedule.find(c => c.id === classId);
        if (!cls) { showNotification('Занятие не найдено', 'error'); return; }
    }
    openModal(`
        <h2>${cls ? 'Редактировать занятие' : 'Новое занятие'}</h2>
        <form id="classForm" class="modal-form">
            <div class="form-grid form-grid-2">
                <div class="form-group">
                    <label for="classTitle">Название *</label>
                    <input type="text" id="classTitle" required value="${cls ? escapeHtml(cls.title) : ''}">
                </div>
                <div class="form-group">
                    <label for="classTrainer">Тренер</label>
                    <input type="text" id="classTrainer" value="${cls ? escapeHtml(cls.trainer || '') : ''}">
                </div>
                <div class="form-group">
                    <label for="classDay">День недели</label>
                    <select id="classDay">
                        ${[1, 2, 3, 4, 5, 6, 7].map(d => `<option value="${d}" ${cls && cls.day_of_week === d ? 'selected' : ''}>${DAY_NAMES[d]}</option>`).join('')}
                    </select>
                </div>
                <div class="form-group">
                    <label for="classRoom">Зал</label>
                    <input type="text" id="classRoom" value="${cls ? escapeHtml(cls.room || '') : ''}">
                </div>
                <div class="form-group">
                    <label for="classStart">Начало *</label>
                    <input type="time" id="classStart" required value="${cls ? cls.start_time : '18:00'}">
                </div>
                <div class="form-group">
                    <label for="classEnd">Окончание *</label>
                    <input type="time" id="classEnd" required value="${cls ? cls.end_time : '19:00'}">
                </div>
                <div class="form-group">
                    <label for="classCapacity">Мест</label>
                    <input type="number" id="classCapacity" min="1" value="${cls ? cls.capacity : 20}">
                </div>
            </div>
            <div class="modal-actions">
                <button type="submit" class="btn btn-primary">${cls ? 'Сохранить' : 'Добавить занятие'}</button>
                <button type="button" class="btn btn-ghost" onclick="closeModal()">Отмена</button>
            </div>
        </form>
    `);
    document.getElementById('classForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const body = {
            club_id: scheduleClubId,
            title: document.getElementById('classTitle').value.trim(),
            trainer: document.getElementById('classTrainer').value.trim(),
            day_of_week: Number(document.getElementById('classDay').value),
            room: document.getElementById('classRoom').value.trim(),
            start_time: document.getElementById('classStart').value,
            end_time: document.getElementById('classEnd').value,
            capacity: Number(document.getElementById('classCapacity').value) || 20
        };
        if (body.end_time <= body.start_time) {
            showNotification('Время окончания должно быть позже начала', 'error');
            return;
        }
        try {
            if (cls) await api(`/api/schedule/${cls.id}`, { method: 'PUT', body });
            else await api('/api/schedule', { method: 'POST', body });
            showNotification(cls ? 'Занятие обновлено' : 'Занятие добавлено', 'success');
            closeModal();
            await loadSchedule();
        } catch (err) {
            showNotification(err.message, 'error');
        }
    });
}

async function deleteClass(id) {
    if (!confirm('Удалить занятие из расписания?')) return;
    try {
        await api(`/api/schedule/${id}`, { method: 'DELETE' });
        showNotification('Занятие удалено', 'success');
        await loadSchedule();
    } catch (err) {
        showNotification(err.message, 'error');
    }
}

// ==================== СОТРУДНИКИ ====================

async function loadUsers() {
    const users = await api('/api/users');
    const tbody = document.getElementById('usersTableBody');
    tbody.innerHTML = users.map(u => `
        <tr>
            <td>
                <div class="cell-main">${escapeHtml(u.username)}${u.id === currentUser.id ? ' <span class="badge badge-muted">это вы</span>' : ''}</div>
            </td>
            <td><span class="badge ${u.role === 'admin' ? 'badge-accent' : 'badge-green'}">${ROLE_LABELS[u.role] || u.role}</span></td>
            <td>${u.role === 'admin' ? '<span class="muted">вся сеть</span>' : escapeHtml(u.club_name || '—')}</td>
            <td>${fmtDate(u.created_at)}</td>
            <td>
                ${u.id === currentUser.id ? '' : `<button class="btn btn-danger btn-sm" onclick="deleteUser(${u.id}, '${escapeHtml(u.username)}')">Удалить</button>`}
            </td>
        </tr>`).join('');
    toggleUserClubSelect();
}

async function deleteUser(id, name) {
    if (!confirm(`Удалить сотрудника ${name}?`)) return;
    try {
        await api(`/api/users/${id}`, { method: 'DELETE' });
        showNotification('Сотрудник удалён', 'success');
        await loadUsers();
    } catch (err) {
        showNotification(err.message, 'error');
    }
}

// ==================== МОДАЛЬНОЕ ОКНО ====================

function openModal(html, { wide = false } = {}) {
    const dialog = document.getElementById('modalDialog');
    dialog.classList.toggle('modal-wide', wide);
    document.getElementById('modalBody').innerHTML = html;
    document.getElementById('modal').classList.add('open');
}

function closeModal() {
    document.getElementById('modal').classList.remove('open');
    document.getElementById('modalBody').innerHTML = '';
}

// ==================== ГРАФИКИ (SVG) ====================

const tipEl = () => document.getElementById('chartTip');

function showTip(html, clientX, clientY) {
    const tip = tipEl();
    tip.innerHTML = html;
    tip.classList.add('show');
    const rect = tip.getBoundingClientRect();
    let x = clientX + 14;
    let y = clientY - rect.height - 12;
    if (x + rect.width > window.innerWidth - 8) x = clientX - rect.width - 14;
    if (y < 8) y = clientY + 16;
    tip.style.left = x + 'px';
    tip.style.top = y + 'px';
}

function hideTip() {
    tipEl().classList.remove('show');
}

function niceScale(max, tickCount = 4) {
    if (max <= 0) return { max: tickCount, step: 1 };
    const raw = max / tickCount;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const norm = raw / mag;
    const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
    return { max: Math.ceil(max / step) * step, step };
}

function truncate(str, n) {
    const s = String(str || '');
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function renderColumnChart(el, opts) {
    const { data, labelKey, valueKey, formatLabel, formatValue, formatTick, tooltipTitle } = opts;
    if (!el || !data || !data.length) { el.innerHTML = '<div class="empty-state">Нет данных</div>'; return; }

    const W = Math.max(el.clientWidth, 280);
    const H = 240;
    const pad = { l: 52, r: 14, t: 22, b: 28 };
    const plotW = W - pad.l - pad.r;
    const plotH = H - pad.t - pad.b;
    const values = data.map(d => Number(d[valueKey]) || 0);
    const scale = niceScale(Math.max(...values, 1));
    const y = (v) => pad.t + plotH * (1 - v / scale.max);
    const band = plotW / data.length;
    const barW = Math.min(24, Math.max(6, band * 0.56));
    const labelEvery = band < 36 ? 2 : 1;
    const last = data.length - 1;
    const maxIdx = values.indexOf(Math.max(...values));

    let svg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img">`;

    // Сетка и подписи оси Y
    for (let v = 0; v <= scale.max + 0.0001; v += scale.step) {
        const gy = y(v);
        svg += `<line x1="${pad.l}" y1="${gy}" x2="${W - pad.r}" y2="${gy}" class="${v === 0 ? 'chart-axis' : 'chart-grid'}"/>`;
        svg += `<text x="${pad.l - 8}" y="${gy + 4}" text-anchor="end" class="chart-tick">${formatTick(v)}</text>`;
    }

    data.forEach((d, i) => {
        const v = values[i];
        const cx = pad.l + band * i + band / 2;
        const x = cx - barW / 2;
        const top = y(v);
        const h = pad.t + plotH - top;
        if (v > 0) {
            const r = Math.min(4, barW / 2, h);
            svg += `<path class="chart-bar" d="M${x},${top + h} L${x},${top + r} Q${x},${top} ${x + r},${top} L${x + barW - r},${top} Q${x + barW},${top} ${x + barW},${top + r} L${x + barW},${top + h} Z"/>`;
        }
        if (i % labelEvery === 0 || i === last) {
            svg += `<text x="${cx}" y="${H - 8}" text-anchor="middle" class="chart-tick">${escapeHtml(formatLabel(d[labelKey]))}</text>`;
        }
        svg += `<rect x="${pad.l + band * i}" y="${pad.t}" width="${band}" height="${plotH}" fill="transparent" class="chart-hit" data-i="${i}"/>`;
    });

    // Прямая подпись только у последнего столбца (текущий период)
    if (values[last] > 0) {
        const cx = pad.l + band * last + band / 2;
        const top = y(values[last]);
        const labelText = formatTick(values[last]);
        const anchor = cx > W - pad.r - 40 ? 'end' : 'middle';
        const lx = anchor === 'end' ? Math.min(cx + barW / 2, W - pad.r) : cx;
        svg += `<text x="${lx}" y="${Math.max(top - 7, 11)}" text-anchor="${anchor}" class="chart-label">${escapeHtml(labelText)}</text>`;
    }

    svg += '</svg>';
    el.innerHTML = svg;

    el.querySelectorAll('.chart-hit').forEach(hit => {
        const i = Number(hit.dataset.i);
        const d = data[i];
        hit.addEventListener('mousemove', (e) => {
            showTip(`<div class="tip-title">${escapeHtml(tooltipTitle(d[labelKey]))}</div>
                     <div class="tip-value">${escapeHtml(formatValue(values[i]))}</div>`, e.clientX, e.clientY);
        });
        hit.addEventListener('mouseleave', hideTip);
    });
}

function renderLineChart(el, opts) {
    const { data, labelKey, valueKey, formatLabel, formatValue, formatTick, tooltipTitle } = opts;
    if (!el || !data || !data.length) { el.innerHTML = '<div class="empty-state">Нет данных</div>'; return; }

    const W = Math.max(el.clientWidth, 280);
    const H = 240;
    const pad = { l: 44, r: 18, t: 22, b: 28 };
    const plotW = W - pad.l - pad.r;
    const plotH = H - pad.t - pad.b;
    const values = data.map(d => Number(d[valueKey]) || 0);
    const scale = niceScale(Math.max(...values, 1));
    const n = data.length;
    const x = (i) => pad.l + (n === 1 ? plotW / 2 : (i / (n - 1)) * plotW);
    const y = (v) => pad.t + plotH * (1 - v / scale.max);
    const labelEvery = n > 10 ? 3 : n > 7 ? 2 : 1;

    let svg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img">`;
    for (let v = 0; v <= scale.max + 0.0001; v += scale.step) {
        const gy = y(v);
        svg += `<line x1="${pad.l}" y1="${gy}" x2="${W - pad.r}" y2="${gy}" class="${v === 0 ? 'chart-axis' : 'chart-grid'}"/>`;
        svg += `<text x="${pad.l - 8}" y="${gy + 4}" text-anchor="end" class="chart-tick">${formatTick(v)}</text>`;
    }

    const pts = data.map((d, i) => `${x(i)},${y(values[i])}`);
    const areaPath = `M${x(0)},${y(0)} L${pts.join(' L')} L${x(n - 1)},${y(0)} Z`;
    svg += `<path d="${areaPath}" class="chart-area"/>`;
    svg += `<path d="M${pts.join(' L')}" class="chart-line"/>`;

    data.forEach((d, i) => {
        if (i % labelEvery === 0 || i === n - 1) {
            svg += `<text x="${x(i)}" y="${H - 8}" text-anchor="middle" class="chart-tick">${escapeHtml(formatLabel(d[labelKey]))}</text>`;
        }
    });

    // Точка на конце линии с обводкой цветом поверхности
    const lastX = x(n - 1);
    const lastY = y(values[n - 1]);
    svg += `<circle cx="${lastX}" cy="${lastY}" r="4" class="chart-dot"/>`;
    if (values[n - 1] > 0) {
        const anchor = lastX > W - pad.r - 30 ? 'end' : 'middle';
        svg += `<text x="${lastX}" y="${Math.max(lastY - 10, 11)}" text-anchor="${anchor}" class="chart-label">${escapeHtml(formatTick(values[n - 1]))}</text>`;
    }

    // Слой наведения
    svg += `<line id="lineCross" x1="0" y1="${pad.t}" x2="0" y2="${pad.t + plotH}" class="chart-cross" style="opacity:0"/>`;
    svg += `<circle id="lineHoverDot" r="5" class="chart-dot hover-dot" style="opacity:0"/>`;
    svg += `<rect x="${pad.l}" y="${pad.t}" width="${plotW}" height="${plotH}" fill="transparent" class="chart-hit-line"/>`;
    svg += '</svg>';
    el.innerHTML = svg;

    const hit = el.querySelector('.chart-hit-line');
    const cross = el.querySelector('#lineCross');
    const dot = el.querySelector('#lineHoverDot');
    hit.addEventListener('mousemove', (e) => {
        const rect = el.querySelector('svg').getBoundingClientRect();
        const mx = e.clientX - rect.left;
        let idx = 0;
        let best = Infinity;
        for (let i = 0; i < n; i++) {
            const dist = Math.abs(x(i) - mx);
            if (dist < best) { best = dist; idx = i; }
        }
        const px = x(idx);
        const py = y(values[idx]);
        cross.setAttribute('x1', px);
        cross.setAttribute('x2', px);
        cross.style.opacity = 1;
        dot.setAttribute('cx', px);
        dot.setAttribute('cy', py);
        dot.style.opacity = 1;
        showTip(`<div class="tip-title">${escapeHtml(tooltipTitle(data[idx][labelKey]))}</div>
                 <div class="tip-value">${escapeHtml(formatValue(values[idx]))}</div>`, e.clientX, e.clientY);
    });
    hit.addEventListener('mouseleave', () => {
        cross.style.opacity = 0;
        dot.style.opacity = 0;
        hideTip();
    });
}

function renderHBarChart(el, items, { formatValue }) {
    if (!el || !items || !items.length) { el.innerHTML = '<div class="empty-state">Нет данных</div>'; return; }

    const W = Math.max(el.clientWidth, 280);
    const rowH = 46;
    const H = items.length * rowH + 8;
    const labelW = Math.min(170, Math.max(110, Math.round(W * 0.34)));
    const valueW = 74;
    const plotW = Math.max(40, W - labelW - valueW - 8);
    const max = Math.max(...items.map(i => i.value), 1);

    let svg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img">`;
    items.forEach((item, i) => {
        const cy = 8 + i * rowH + rowH / 2;
        const barW = Math.max(item.value > 0 ? 4 : 0, (item.value / max) * plotW);
        const bx = labelW;
        const by = cy - 7;
        svg += `<text x="0" y="${cy - 1}" class="chart-row-label">${escapeHtml(truncate(item.label, 22))}</text>`;
        if (item.sub) svg += `<text x="0" y="${cy + 13}" class="chart-row-sub">${escapeHtml(item.sub)}</text>`;
        svg += `<rect x="${bx}" y="${cy - 7}" width="${plotW}" height="14" rx="4" class="chart-track"/>`;
        if (barW > 0) {
            const r = Math.min(4, barW / 2);
            svg += `<path class="chart-bar-h" d="M${bx},${by} L${bx + barW - r},${by} Q${bx + barW},${by} ${bx + barW},${by + r} L${bx + barW},${by + 14 - r} Q${bx + barW},${by + 14} ${bx + barW - r},${by + 14} L${bx},${by + 14} Z"/>`;
        }
        svg += `<text x="${bx + barW + 8}" y="${cy + 4}" class="chart-label">${escapeHtml(formatValue(item.value))}</text>`;
        svg += `<rect x="0" y="${8 + i * rowH}" width="${W}" height="${rowH}" fill="transparent" class="chart-hit" data-i="${i}"/>`;
    });
    svg += '</svg>';
    el.innerHTML = svg;

    el.querySelectorAll('.chart-hit').forEach(hit => {
        const i = Number(hit.dataset.i);
        hit.addEventListener('mousemove', (e) => {
            showTip(`<div class="tip-title">${escapeHtml(items[i].label)}</div>
                     <div class="tip-value">${escapeHtml(formatValue(items[i].value))}</div>
                     ${items[i].sub ? `<div class="tip-sub">${escapeHtml(items[i].sub)}</div>` : ''}`, e.clientX, e.clientY);
        });
        hit.addEventListener('mouseleave', hideTip);
    });
}

function renderSegmentedBar(el, parts, { formatValue, emptyText }) {
    const total = parts.reduce((s, p) => s + p.value, 0);
    if (!total) {
        el.innerHTML = `<div class="empty-state">${escapeHtml(emptyText || 'Нет данных')}</div>`;
        return;
    }
    const W = Math.max(el.clientWidth, 280);
    const H = 14;
    const gap = 2;
    const usable = W - gap * (parts.length - 1);
    let x = 0;
    let svg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img">`;
    const segs = [];
    parts.forEach((p, i) => {
        const w = Math.max(p.value > 0 ? 4 : 0, (p.value / total) * usable);
        segs.push({ ...p, x, w });
        svg += `<rect x="${x}" y="2" width="${Math.max(w - gap, 1)}" height="10" rx="5" fill="${p.color}" class="chart-seg" data-i="${i}"/>`;
        x += w;
    });
    svg += '</svg>';

    const legend = parts.map((p, i) => {
        const share = Math.round((p.value / total) * 100);
        return `<div class="legend-row">
            <span class="legend-swatch" style="background:${p.color}"></span>
            <span class="legend-name">${escapeHtml(p.label)}</span>
            <span class="legend-value">${escapeHtml(formatValue(p.value))}</span>
            <span class="legend-share">${share}%</span>
        </div>`;
    }).join('');

    el.innerHTML = svg + `<div class="legend">${legend}</div>`;

    el.querySelectorAll('.chart-seg').forEach(seg => {
        const i = Number(seg.dataset.i);
        const p = parts[i];
        seg.addEventListener('mousemove', (e) => {
            const share = Math.round((p.value / total) * 100);
            showTip(`<div class="tip-title">${escapeHtml(p.label)}</div>
                     <div class="tip-value">${escapeHtml(formatValue(p.value))} · ${share}%</div>
                     ${p.count ? `<div class="tip-sub">${p.count} ${plural(p.count, 'платёж', 'платежа', 'платежей')}</div>` : ''}`, e.clientX, e.clientY);
        });
        seg.addEventListener('mouseleave', hideTip);
    });
}
