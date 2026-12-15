const express = require('express');
const bodyParser = require('body-parser');
const cors = require('cors');
const path = require('path');
const session = require('express-session');
const dotenv = require('dotenv');
const db = require('./database');

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

app.use(session({
    secret: process.env.SESSION_SECRET || 'fitness-clubs-secret-key-2024',
    resave: false,
    saveUninitialized: false,
    cookie: { secure: false, maxAge: 24 * 60 * 60 * 1000 }
}));

const requireAuth = (req, res, next) => {
    if (!req.session.userId) {
        return res.status(401).json({ error: 'Требуется авторизация' });
    }
    next();
};

const requireAdmin = (req, res, next) => {
    if (req.session.role !== 'admin') {
        return res.status(403).json({ error: 'Доступно только администратору' });
    }
    next();
};

// Менеджер видит только свой клуб; админ — любой (или выбранный фильтром)
const clubScope = (req) => {
    if (req.session.role === 'manager') return req.session.clubId || -1;
    const id = req.query.club_id;
    return id ? Number(id) : null;
};

const canAccessClub = (req, clubId) => {
    if (req.session.role === 'admin') return true;
    return Number(req.session.clubId) === Number(clubId);
};

const canAccessClient = async (req, clientId) => {
    const client = await db.getClientById(clientId);
    if (!client) return { error: 'Клиент не найден', status: 404 };
    if (!canAccessClub(req, client.club_id)) return { error: 'Нет доступа к клиенту другого клуба', status: 403 };
    return { client };
};

// ========== АВТОРИЗАЦИЯ ==========

app.post('/api/login', async (req, res) => {
    const { username, password } = req.body || {};
    try {
        if (!username || !password) {
            return res.status(400).json({ error: 'Введите логин и пароль' });
        }
        const user = await db.authenticateUser(username, password);
        if (user) {
            req.session.userId = user.id;
            req.session.username = user.username;
            req.session.role = user.role;
            req.session.clubId = user.club_id;

            res.json({
                message: 'Вход выполнен успешно',
                user: {
                    id: user.id,
                    username: user.username,
                    role: user.role,
                    club_id: user.club_id
                }
            });
        } else {
            res.status(401).json({ error: 'Неверное имя пользователя или пароль' });
        }
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/logout', (req, res) => {
    req.session.destroy();
    res.json({ message: 'Выход выполнен успешно' });
});

app.get('/api/current-user', (req, res) => {
    if (req.session.userId) {
        res.json({
            id: req.session.userId,
            username: req.session.username,
            role: req.session.role,
            club_id: req.session.clubId
        });
    } else {
        res.status(401).json({ error: 'Не авторизован' });
    }
});

// ========== КЛУБЫ ==========

app.get('/api/clubs', requireAuth, async (req, res) => {
    try {
        const clubs = await db.getAllClubs();
        if (req.session.role === 'manager') {
            return res.json(clubs.filter(c => c.id === req.session.clubId));
        }
        res.json(clubs);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.get('/api/clubs/:id', requireAuth, async (req, res) => {
    try {
        if (!canAccessClub(req, req.params.id)) return res.status(403).json({ error: 'Нет доступа к этому клубу' });
        const club = await db.getClubById(req.params.id);
        if (club) res.json(club);
        else res.status(404).json({ error: 'Клуб не найден' });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/clubs', requireAuth, requireAdmin, async (req, res) => {
    try {
        const result = await db.createClub(req.body || {});
        res.status(201).json({ message: 'Клуб создан', clubId: result.lastID });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.put('/api/clubs/:id', requireAuth, requireAdmin, async (req, res) => {
    try {
        await db.updateClub(req.params.id, req.body || {});
        res.json({ message: 'Клуб обновлён' });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.delete('/api/clubs/:id', requireAuth, requireAdmin, async (req, res) => {
    try {
        await db.deleteClub(req.params.id);
        res.json({ message: 'Клуб закрыт' });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.get('/api/clubs/:id/schedule', requireAuth, async (req, res) => {
    try {
        if (!canAccessClub(req, req.params.id)) return res.status(403).json({ error: 'Нет доступа к этому клубу' });
        const schedule = await db.getClubSchedule(req.params.id);
        res.json(schedule);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// ========== РАСПИСАНИЕ ==========

app.post('/api/schedule', requireAuth, async (req, res) => {
    try {
        const data = req.body || {};
        if (!canAccessClub(req, data.club_id)) return res.status(403).json({ error: 'Нет доступа к этому клубу' });
        const result = await db.createClass(data);
        res.status(201).json({ message: 'Занятие добавлено', classId: result.lastID });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.put('/api/schedule/:id', requireAuth, async (req, res) => {
    try {
        const cls = await db.getClassById(req.params.id);
        if (!cls) return res.status(404).json({ error: 'Занятие не найдено' });
        if (!canAccessClub(req, cls.club_id)) return res.status(403).json({ error: 'Нет доступа к этому клубу' });
        const data = req.body || {};
        const merged = { ...cls, ...data };
        if (merged.end_time <= merged.start_time) {
            return res.status(400).json({ error: 'Время окончания должно быть позже начала' });
        }
        await db.updateClass(req.params.id, data);
        res.json({ message: 'Занятие обновлено' });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.delete('/api/schedule/:id', requireAuth, async (req, res) => {
    try {
        const cls = await db.getClassById(req.params.id);
        if (!cls) return res.status(404).json({ error: 'Занятие не найдено' });
        if (!canAccessClub(req, cls.club_id)) return res.status(403).json({ error: 'Нет доступа к этому клубу' });
        await db.deleteClass(req.params.id);
        res.json({ message: 'Занятие удалено' });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// ========== КЛИЕНТЫ ==========

app.get('/api/clients', requireAuth, async (req, res) => {
    try {
        const clients = await db.getAllClients(clubScope(req));
        res.json(clients);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.get('/api/clients/:id', requireAuth, async (req, res) => {
    try {
        const access = await canAccessClient(req, req.params.id);
        if (access.error) return res.status(access.status).json({ error: access.error });
        res.json(access.client);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/clients', requireAuth, async (req, res) => {
    try {
        const body = req.body || {};
        if (!canAccessClub(req, body.club_id)) return res.status(403).json({ error: 'Нет доступа к этому клубу' });
        const result = await db.createClient({ ...body, created_by: req.session.userId });
        res.status(201).json({
            message: 'Клиент создан',
            clientId: result.lastID,
            membership_end: result.membership_end
        });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.put('/api/clients/:id', requireAuth, async (req, res) => {
    try {
        const access = await canAccessClient(req, req.params.id);
        if (access.error) return res.status(access.status).json({ error: access.error });
        const body = req.body || {};
        if (body.club_id !== undefined && !canAccessClub(req, body.club_id)) {
            return res.status(403).json({ error: 'Нет доступа к этому клубу' });
        }
        if (req.session.role === 'manager') delete body.club_id;
        await db.updateClient(req.params.id, body);
        res.json({ message: 'Клиент обновлён' });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.post('/api/clients/:id/freeze', requireAuth, async (req, res) => {
    try {
        const access = await canAccessClient(req, req.params.id);
        if (access.error) return res.status(access.status).json({ error: access.error });
        const until = req.body && req.body.until ? req.body.until : null;
        await db.freezeClient(req.params.id, until);
        res.json({ message: 'Абонемент заморожен', status: 'frozen' });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.post('/api/clients/:id/unfreeze', requireAuth, async (req, res) => {
    try {
        const access = await canAccessClient(req, req.params.id);
        if (access.error) return res.status(access.status).json({ error: access.error });
        const result = await db.unfreezeClient(req.params.id);
        const msg = result.days_extended > 0
            ? `Абонемент разморожен, срок продлён на ${result.days_extended} дн.`
            : 'Абонемент разморожен';
        res.json({ message: msg, status: 'active', days_extended: result.days_extended });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.post('/api/clients/:id/renew', requireAuth, async (req, res) => {
    try {
        const access = await canAccessClient(req, req.params.id);
        if (access.error) return res.status(access.status).json({ error: access.error });
        const result = await db.renewMembership(req.params.id, { ...(req.body || {}), created_by: req.session.userId });
        res.json({ message: 'Абонемент продлён', ...result });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.delete('/api/clients/:id', requireAuth, async (req, res) => {
    try {
        const access = await canAccessClient(req, req.params.id);
        if (access.error) return res.status(access.status).json({ error: access.error });
        await db.deleteClient(req.params.id);
        res.json({ message: 'Клиент удалён' });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.get('/api/clients/:id/memberships', requireAuth, async (req, res) => {
    try {
        const access = await canAccessClient(req, req.params.id);
        if (access.error) return res.status(access.status).json({ error: access.error });
        res.json(await db.getClientMemberships(req.params.id));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// ========== СТАТИСТИКА, ДАШБОРД, ПОИСК ==========

app.get('/api/statistics', requireAuth, async (req, res) => {
    try {
        res.json(await db.getStatistics(clubScope(req)));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.get('/api/dashboard', requireAuth, async (req, res) => {
    try {
        res.json(await db.getDashboard(clubScope(req)));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.get('/api/search/:query', requireAuth, async (req, res) => {
    try {
        res.json(await db.searchClients(req.params.query, clubScope(req)));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.get('/api/reminders', requireAuth, async (req, res) => {
    try {
        res.json(await db.getExpiringMemberships(clubScope(req)));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// ========== ПЛАТЕЖИ И ПОСЕЩЕНИЯ ==========

app.get('/api/payments', requireAuth, async (req, res) => {
    try {
        res.json(await db.getAllPayments({ clubId: clubScope(req), limit: req.query.limit }));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.get('/api/clients/:id/payments', requireAuth, async (req, res) => {
    try {
        const access = await canAccessClient(req, req.params.id);
        if (access.error) return res.status(access.status).json({ error: access.error });
        res.json(await db.getClientPayments(req.params.id));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/payments', requireAuth, async (req, res) => {
    try {
        const body = req.body || {};
        const access = await canAccessClient(req, body.client_id);
        if (access.error) return res.status(access.status).json({ error: access.error });
        const result = await db.addPayment({ ...body, created_by: req.session.userId });
        res.status(201).json({ message: 'Платёж добавлен', paymentId: result.lastID });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.get('/api/visits', requireAuth, async (req, res) => {
    try {
        res.json(await db.getAllVisits({ clubId: clubScope(req), limit: req.query.limit }));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/visits', requireAuth, async (req, res) => {
    try {
        const body = req.body || {};
        const access = await canAccessClient(req, body.client_id);
        if (access.error) return res.status(access.status).json({ error: access.error });
        const result = await db.addVisit({ ...body, created_by: req.session.userId });
        res.status(201).json({ message: 'Посещение зарегистрировано', visitId: result.lastID });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.get('/api/clients/:id/visits', requireAuth, async (req, res) => {
    try {
        const access = await canAccessClient(req, req.params.id);
        if (access.error) return res.status(access.status).json({ error: access.error });
        res.json(await db.getClientVisits(req.params.id));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// ========== СОТРУДНИКИ (только админ) ==========

app.get('/api/users', requireAuth, requireAdmin, async (req, res) => {
    try {
        res.json(await db.getAllUsers());
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/users', requireAuth, requireAdmin, async (req, res) => {
    try {
        const { username, password, role, club_id } = req.body || {};
        const result = await db.createUser(username, password, role, club_id);
        res.status(201).json({ message: 'Сотрудник создан', userId: result.lastID });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.delete('/api/users/:id', requireAuth, requireAdmin, async (req, res) => {
    try {
        const id = Number(req.params.id);
        if (id === req.session.userId) return res.status(400).json({ error: 'Нельзя удалить самого себя' });
        const user = await db.getUserById(id);
        if (!user) return res.status(404).json({ error: 'Пользователь не найден' });
        if (user.role === 'admin' && (await db.countAdmins()) <= 1) {
            return res.status(400).json({ error: 'Нельзя удалить последнего администратора' });
        }
        await db.deleteUser(id);
        res.json({ message: 'Сотрудник удалён' });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

// ========== ЭКСПОРТ CSV ==========

const csvCell = (v) => {
    if (v === null || v === undefined) return '';
    let s = String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    if (/[";\n\r]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
};

const sendCsv = (res, filename, headers, rows) => {
    const lines = [headers.map(csvCell).join(';')]
        .concat(rows.map(r => r.map(csvCell).join(';')));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send('﻿' + lines.join('\r\n'));
};

const MEMBERSHIP_LABELS = { monthly: 'Месячный', quarterly: 'Квартальный', yearly: 'Годовой' };
const STATUS_LABELS = { active: 'Активен', frozen: 'Заморожен', expired: 'Истёк', inactive: 'Неактивен' };
const PAYMENT_LABELS = { cash: 'Наличные', card: 'Карта', transfer: 'Перевод' };

app.get('/api/export/clients.csv', requireAuth, async (req, res) => {
    try {
        const clients = await db.getAllClients(clubScope(req));
        sendCsv(res, 'clients.csv',
            ['ID', 'ФИО', 'Клуб', 'Телефон', 'Email', 'Дата рождения', 'Абонемент', 'Начало', 'Окончание', 'Стоимость', 'Статус', 'Посещений', 'Оплачено'],
            clients.map(c => [
                c.id, c.full_name, c.club_name, c.phone, c.email, c.birth_date,
                MEMBERSHIP_LABELS[c.membership_type] || c.membership_type,
                c.start_date, c.membership_end_date, c.price,
                STATUS_LABELS[c.status] || c.status, c.visits_count, c.total_paid
            ]));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.get('/api/export/payments.csv', requireAuth, async (req, res) => {
    try {
        const payments = await db.getAllPayments({ clubId: clubScope(req), limit: 100000 });
        sendCsv(res, 'payments.csv',
            ['ID', 'Дата', 'Клиент', 'Клуб', 'Сумма', 'Способ оплаты', 'Описание'],
            payments.map(p => [
                p.id, p.payment_date, p.full_name, p.club_name, p.amount,
                PAYMENT_LABELS[p.payment_method] || p.payment_method, p.description
            ]));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.get('/api/export/visits.csv', requireAuth, async (req, res) => {
    try {
        const visits = await db.getAllVisits({ clubId: clubScope(req), limit: 100000 });
        sendCsv(res, 'visits.csv',
            ['ID', 'Дата', 'Время', 'Клиент', 'Клуб'],
            visits.map(v => [v.id, v.visit_date, v.check_in_time, v.full_name, v.club_name]));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// Главная страница
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

if (require.main === module) {
    app.listen(PORT, () => {
        console.log(`Сервер запущен на порту ${PORT}`);
        console.log(`Откройте http://localhost:${PORT} в браузере`);
        console.log(`Логин: admin / admin123`);
    });
}

module.exports = app;
