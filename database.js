const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const bcrypt = require('bcryptjs');

const dbPath = process.env.DB_PATH || path.join(__dirname, 'fitnessclubs.db');
const db = new sqlite3.Database(dbPath);

const MEMBERSHIP_MONTHS = { monthly: 1, quarterly: 3, yearly: 12 };
const MEMBERSHIP_PRICES = { monthly: 5000, quarterly: 13500, yearly: 48000 };

// Эффективный статус клиента: active + истёкший абонемент => expired
const CLIENT_STATUS_SQL = `
    CASE
        WHEN c.status = 'active'
            AND (SELECT MAX(m.end_date) FROM memberships m WHERE m.client_id = c.id) IS NOT NULL
            AND (SELECT MAX(m.end_date) FROM memberships m WHERE m.client_id = c.id) < DATE('now', 'localtime')
        THEN 'expired'
        ELSE c.status
    END`;

function toDateStr(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function todayStr() {
    return toDateStr(new Date());
}

function nowTimeStr() {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function addDays(dateStr, days) {
    const [y, m, d] = dateStr.split('-').map(Number);
    return toDateStr(new Date(y, m - 1, d + days));
}

function addMonths(dateStr, months) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const target = new Date(y, m - 1 + months, 1);
    const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
    target.setDate(Math.min(d, lastDay));
    return toDateStr(target);
}

const run = (sql, params = []) => new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
        if (err) reject(err);
        else resolve(this);
    });
});

const get = (sql, params = []) => new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
        if (err) reject(err);
        else resolve(row);
    });
});

const all = (sql, params = []) => new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
        if (err) reject(err);
        else resolve(rows);
    });
});

db.serialize(() => {
    db.run(`
        CREATE TABLE IF NOT EXISTS clubs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            address TEXT,
            phone TEXT,
            email TEXT,
            description TEXT,
            working_hours TEXT DEFAULT 'Пн–Пт 07:00–23:00, Сб–Вс 09:00–21:00',
            status TEXT DEFAULT 'active',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `);

    db.run(`ALTER TABLE clubs ADD COLUMN working_hours TEXT DEFAULT 'Пн–Пт 07:00–23:00, Сб–Вс 09:00–21:00'`, () => {});

    db.run(`
        CREATE TABLE IF NOT EXISTS group_classes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            club_id INTEGER NOT NULL,
            title TEXT NOT NULL,
            trainer TEXT,
            day_of_week INTEGER NOT NULL,
            start_time TEXT NOT NULL,
            end_time TEXT NOT NULL,
            room TEXT,
            capacity INTEGER DEFAULT 20,
            FOREIGN KEY (club_id) REFERENCES clubs(id) ON DELETE CASCADE
        )
    `);

    db.run(`
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE NOT NULL,
            password TEXT NOT NULL,
            role TEXT DEFAULT 'user',
            club_id INTEGER,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (club_id) REFERENCES clubs(id)
        )
    `);

    db.run(`
        CREATE TABLE IF NOT EXISTS clients (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            club_id INTEGER NOT NULL,
            full_name TEXT NOT NULL,
            phone TEXT NOT NULL,
            birth_date DATE,
            email TEXT,
            address TEXT,
            membership_type TEXT DEFAULT 'monthly',
            start_date DATE DEFAULT CURRENT_DATE,
            price REAL DEFAULT 0,
            status TEXT DEFAULT 'active',
            notes TEXT,
            created_by INTEGER,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (club_id) REFERENCES clubs(id) ON DELETE CASCADE,
            FOREIGN KEY (created_by) REFERENCES users(id)
        )
    `);

    db.run(`
        CREATE TABLE IF NOT EXISTS payments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            client_id INTEGER NOT NULL,
            amount REAL NOT NULL,
            payment_date DATE DEFAULT CURRENT_DATE,
            payment_method TEXT DEFAULT 'cash',
            description TEXT,
            created_by INTEGER,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE,
            FOREIGN KEY (created_by) REFERENCES users(id)
        )
    `);

    db.run(`
        CREATE TABLE IF NOT EXISTS memberships (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            client_id INTEGER NOT NULL,
            type TEXT NOT NULL,
            start_date DATE NOT NULL,
            end_date DATE NOT NULL,
            price REAL NOT NULL,
            status TEXT DEFAULT 'active',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE
        )
    `);

    db.run(`
        CREATE TABLE IF NOT EXISTS visits (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            client_id INTEGER NOT NULL,
            visit_date DATE DEFAULT CURRENT_DATE,
            check_in_time TIME DEFAULT CURRENT_TIME,
            created_by INTEGER,
            FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE,
            FOREIGN KEY (created_by) REFERENCES users(id)
        )
    `);

    // Миграции для уже существующих баз
    db.run(`ALTER TABLE clients ADD COLUMN frozen_at DATE`, () => {});
    db.run(`ALTER TABLE clients ADD COLUMN freeze_until DATE`, () => {});
    // Привязка учётной записи клиента (role='client') к карточке клиента
    db.run(`ALTER TABLE users ADD COLUMN client_id INTEGER`, () => {});

    db.run(`CREATE INDEX IF NOT EXISTS idx_clients_club ON clients(club_id)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_clients_phone ON clients(phone)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_clients_status ON clients(status)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_payments_client ON payments(client_id)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_payments_date ON payments(payment_date)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_memberships_client ON memberships(client_id)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_visits_client ON visits(client_id)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_visits_date ON visits(visit_date)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_classes_club ON group_classes(club_id)`);

    const salt = bcrypt.genSaltSync(10);
    const adminPassword = bcrypt.hashSync('admin123', salt);

    db.get(`SELECT * FROM users WHERE username = 'admin'`, (err, row) => {
        if (!row) {
            db.run(`INSERT INTO users (username, password, role) VALUES (?, ?, ?)`,
                ['admin', adminPassword, 'admin']);
            console.log('Администратор: admin / admin123');
        }
    });

    // Клубы + расписание
    db.get(`SELECT COUNT(*) as cnt FROM clubs`, (err, row) => {
        if (!err && row && row.cnt === 0) {
            const clubs = [
                ['FitLife Центр', 'ул. Ленина, 15', '+7 (495) 111-22-33', 'info@fitlife-center.ru',
                    'Современный фитнес-клуб в центре города. Тренажёрный зал, групповые программы, сауна.',
                    'Пн–Пт 07:00–23:00, Сб–Вс 09:00–22:00'],
                ['PowerGym Север', 'пр. Победы, 42', '+7 (495) 222-33-44', 'north@powergym.ru',
                    'Силовые тренировки, кроссфит-зона, персональные тренеры.',
                    'Пн–Пт 06:30–23:00, Сб–Вс 08:00–21:00'],
                ['YogaSpace Юг', 'ул. Солнечная, 8', '+7 (495) 333-44-55', 'hello@yogaspace.ru',
                    'Йога, пилатес, растяжка, медитация. Спокойная атмосфера.',
                    'Пн–Вс 08:00–22:00'],
                ['CrossFit Arena', 'ул. Спортивная, 3', '+7 (495) 444-55-66', 'arena@crossfit.ru',
                    'Функциональный тренинг, соревнования, открытые площадки.',
                    'Пн–Пт 07:00–22:00, Сб–Вс 09:00–20:00']
            ];

            let inserted = 0;
            clubs.forEach((c, idx) => {
                db.run(
                    `INSERT INTO clubs (name, address, phone, email, description, working_hours) VALUES (?, ?, ?, ?, ?, ?)`,
                    c,
                    function () {
                        const clubId = this.lastID;
                        seedSchedule(clubId, idx);
                        inserted++;
                        if (inserted === clubs.length) {
                            console.log('Созданы 4 клуба с расписанием групповых тренировок');
                            ensureManager();
                        }
                    }
                );
            });
        } else if (!err && row && row.cnt > 0) {
            ensureManager();
            // Если клубы уже есть, но расписания нет — заполним
            db.get(`SELECT COUNT(*) as cnt FROM group_classes`, (e2, r2) => {
                if (!e2 && r2 && r2.cnt === 0) {
                    db.all(`SELECT id FROM clubs ORDER BY id`, [], (e3, rows) => {
                        if (rows) {
                            rows.forEach((cl, idx) => seedSchedule(cl.id, idx % 4));
                            console.log('Добавлено расписание для существующих клубов');
                        }
                    });
                }
            });
        }
    });
});

function ensureManager() {
    db.get(`SELECT COUNT(*) as cnt FROM users WHERE role = 'manager'`, (err, row) => {
        if (err || !row || row.cnt > 0) return;
        db.get(`SELECT id FROM clubs WHERE status = 'active' ORDER BY id LIMIT 1 OFFSET 1`, (e2, club) => {
            if (e2 || !club) return;
            const hash = bcrypt.hashSync('manager123', bcrypt.genSaltSync(10));
            db.run(`INSERT INTO users (username, password, role, club_id) VALUES (?, ?, ?, ?)`,
                ['manager', hash, 'manager', club.id], () => {
                    console.log('Менеджер клуба: manager / manager123');
                });
        });
    });
}

function seedSchedule(clubId, variant) {
    // day_of_week: 1=Пн … 7=Вс
    const schedules = [
        // FitLife
        [
            ['Силовая', 'Алексей К.', 1, '09:00', '10:00', 'Зал 1'],
            ['Йога', 'Мария С.', 1, '18:00', '19:00', 'Студия A'],
            ['HIIT', 'Дмитрий Р.', 2, '08:00', '08:45', 'Зал 2'],
            ['Пилатес', 'Анна В.', 2, '19:00', '20:00', 'Студия A'],
            ['Кроссфит', 'Игорь М.', 3, '10:00', '11:00', 'Зал 2'],
            ['Зумба', 'Елена Т.', 3, '18:30', '19:30', 'Зал 1'],
            ['Силовая', 'Алексей К.', 4, '09:00', '10:00', 'Зал 1'],
            ['Стретчинг', 'Мария С.', 4, '19:00', '20:00', 'Студия A'],
            ['HIIT', 'Дмитрий Р.', 5, '08:00', '08:45', 'Зал 2'],
            ['Йога', 'Мария С.', 5, '18:00', '19:00', 'Студия A'],
            ['Функциональный тренинг', 'Игорь М.', 6, '11:00', '12:00', 'Зал 2'],
            ['Пилатес', 'Анна В.', 6, '16:00', '17:00', 'Студия A'],
            ['Йога для начинающих', 'Мария С.', 7, '10:00', '11:00', 'Студия A']
        ],
        // PowerGym
        [
            ['Силовой цикл', 'Сергей П.', 1, '07:00', '08:00', 'Тренажёрный'],
            ['Кроссфит', 'Олег Н.', 1, '19:00', '20:00', 'Бокс'],
            ['Грудь и трицепс', 'Сергей П.', 2, '10:00', '11:00', 'Тренажёрный'],
            ['HIIT', 'Олег Н.', 2, '18:00', '18:45', 'Бокс'],
            ['Спина и бицепс', 'Сергей П.', 3, '07:00', '08:00', 'Тренажёрный'],
            ['Кроссфит', 'Олег Н.', 3, '19:00', '20:00', 'Бокс'],
            ['Ноги', 'Сергей П.', 4, '10:00', '11:00', 'Тренажёрный'],
            ['Функциональный', 'Олег Н.', 4, '18:00', '19:00', 'Бокс'],
            ['Full body', 'Сергей П.', 5, '07:00', '08:00', 'Тренажёрный'],
            ['Кроссфит', 'Олег Н.', 5, '19:00', '20:00', 'Бокс'],
            ['Силовой', 'Сергей П.', 6, '11:00', '12:00', 'Тренажёрный'],
            ['Open gym', 'Олег Н.', 7, '10:00', '12:00', 'Бокс']
        ],
        // YogaSpace
        [
            ['Хатха-йога', 'Ольга К.', 1, '09:00', '10:15', 'Зал света'],
            ['Виньяса', 'Ирина Л.', 1, '18:00', '19:15', 'Зал света'],
            ['Пилатес', 'Ольга К.', 2, '10:00', '11:00', 'Зал тишины'],
            ['Инь-йога', 'Ирина Л.', 2, '19:00', '20:15', 'Зал света'],
            ['Хатха-йога', 'Ольга К.', 3, '09:00', '10:15', 'Зал света'],
            ['Стретчинг', 'Ирина Л.', 3, '18:00', '19:00', 'Зал тишины'],
            ['Виньяса', 'Ольга К.', 4, '10:00', '11:15', 'Зал света'],
            ['Медитация', 'Ирина Л.', 4, '19:30', '20:15', 'Зал тишины'],
            ['Пилатес', 'Ольга К.', 5, '09:00', '10:00', 'Зал тишины'],
            ['Хатха-йога', 'Ирина Л.', 5, '18:00', '19:15', 'Зал света'],
            ['Виньяса flow', 'Ольга К.', 6, '11:00', '12:15', 'Зал света'],
            ['Инь-йога', 'Ирина Л.', 6, '16:00', '17:15', 'Зал тишины'],
            ['Мягкая практика', 'Ольга К.', 7, '10:00', '11:15', 'Зал света']
        ],
        // CrossFit Arena
        [
            ['WOD', 'Максим Б.', 1, '07:30', '08:30', 'Арена'],
            ['Gymnastics', 'Катя С.', 1, '18:00', '19:00', 'Арена'],
            ['Strength', 'Максим Б.', 2, '08:00', '09:00', 'Арена'],
            ['WOD', 'Катя С.', 2, '19:00', '20:00', 'Арена'],
            ['Endurance', 'Максим Б.', 3, '07:30', '08:30', 'Арена'],
            ['WOD', 'Катя С.', 3, '18:00', '19:00', 'Арена'],
            ['Strength', 'Максим Б.', 4, '08:00', '09:00', 'Арена'],
            ['WOD', 'Катя С.', 4, '19:00', '20:00', 'Арена'],
            ['WOD', 'Максим Б.', 5, '07:30', '08:30', 'Арена'],
            ['Open gym', 'Катя С.', 5, '18:00', '20:00', 'Арена'],
            ['Team WOD', 'Максим Б.', 6, '11:00', '12:00', 'Арена'],
            ['Mobility', 'Катя С.', 6, '16:00', '17:00', 'Арена'],
            ['Open gym', 'Максим Б.', 7, '10:00', '13:00', 'Арена']
        ]
    ];

    const list = schedules[variant] || schedules[0];
    list.forEach(item => {
        db.run(
            `INSERT INTO group_classes (club_id, title, trainer, day_of_week, start_time, end_time, room)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [clubId, item[0], item[1], item[2], item[3], item[4], item[5]]
        );
    });
}

const CLIENT_COLUMNS = `
    c.id, c.club_id, c.full_name, c.phone, c.birth_date, c.email, c.address,
    c.membership_type, c.start_date, c.price, c.notes, c.created_by,
    c.created_at, c.updated_at, c.frozen_at, c.freeze_until,
    ${CLIENT_STATUS_SQL} AS status,
    cl.name AS club_name, u.username AS created_by_name,
    (SELECT id FROM users WHERE client_id = c.id AND role = 'client' LIMIT 1) AS user_id,
    (SELECT COUNT(*) FROM payments WHERE client_id = c.id) AS payments_count,
    (SELECT COUNT(*) FROM visits WHERE client_id = c.id) AS visits_count,
    (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE client_id = c.id) AS total_paid,
    (SELECT MAX(end_date) FROM memberships WHERE client_id = c.id) AS membership_end_date
`;

const database = {
    // ===== КЛУБЫ =====
    getAllClubs: () => all(`
        SELECT c.*,
               (SELECT COUNT(*) FROM clients WHERE club_id = c.id) AS clients_count,
               (SELECT COUNT(*) FROM clients WHERE club_id = c.id AND status = 'active') AS active_clients
        FROM clubs c
        WHERE c.status = 'active'
        ORDER BY c.name
    `),

    getClubById: (id) => get(`
        SELECT c.*,
               (SELECT COUNT(*) FROM clients WHERE club_id = c.id) AS clients_count,
               (SELECT COUNT(*) FROM clients WHERE club_id = c.id AND status = 'active') AS active_clients
        FROM clubs c WHERE c.id = ?
    `, [id]),

    createClub: async (d) => {
        const name = (d.name || '').trim();
        if (!name) throw new Error('Укажите название клуба');
        return run(
            `INSERT INTO clubs (name, address, phone, email, description, working_hours) VALUES (?, ?, ?, ?, ?, ?)`,
            [name, d.address || null, d.phone || null, d.email || null, d.description || null,
                d.working_hours || 'Пн–Пт 07:00–23:00, Сб–Вс 09:00–21:00']
        );
    },

    updateClub: async (id, d) => {
        const allowed = ['name', 'address', 'phone', 'email', 'description', 'working_hours', 'status'];
        const sets = [];
        const params = [];
        for (const f of allowed) {
            if (d[f] !== undefined) {
                if (f === 'name' && !String(d[f]).trim()) throw new Error('Укажите название клуба');
                sets.push(`${f} = ?`);
                params.push(d[f]);
            }
        }
        if (!sets.length) return { changes: 0 };
        params.push(id);
        return run(`UPDATE clubs SET ${sets.join(', ')} WHERE id = ?`, params);
    },

    deleteClub: async (id) => {
        const row = await get(`SELECT COUNT(*) AS cnt FROM clients WHERE club_id = ? AND status != 'inactive'`, [id]);
        if (row && row.cnt > 0) {
            throw new Error('В клубе есть клиенты — сначала переведите или удалите их');
        }
        return run(`UPDATE clubs SET status = 'inactive' WHERE id = ?`, [id]);
    },

    // ===== РАСПИСАНИЕ =====
    getClubSchedule: (clubId) => all(`
        SELECT * FROM group_classes
        WHERE club_id = ?
        ORDER BY day_of_week, start_time
    `, [clubId]),

    getClassById: (id) => get(`SELECT * FROM group_classes WHERE id = ?`, [id]),

    createClass: async (d) => {
        const title = (d.title || '').trim();
        if (!d.club_id) throw new Error('Не указан клуб');
        if (!title) throw new Error('Укажите название занятия');
        const day = Number(d.day_of_week);
        if (!(day >= 1 && day <= 7)) throw new Error('Некорректный день недели');
        const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/;
        if (!timeRe.test(d.start_time || '') || !timeRe.test(d.end_time || '')) {
            throw new Error('Укажите время в формате ЧЧ:ММ');
        }
        if (d.end_time <= d.start_time) throw new Error('Время окончания должно быть позже начала');
        return run(
            `INSERT INTO group_classes (club_id, title, trainer, day_of_week, start_time, end_time, room, capacity)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [d.club_id, title, d.trainer || null, day, d.start_time, d.end_time, d.room || null, Number(d.capacity) || 20]
        );
    },

    updateClass: async (id, d) => {
        const allowed = ['title', 'trainer', 'day_of_week', 'start_time', 'end_time', 'room', 'capacity'];
        const sets = [];
        const params = [];
        for (const f of allowed) {
            if (d[f] !== undefined) {
                sets.push(`${f} = ?`);
                params.push(d[f]);
            }
        }
        if (!sets.length) return { changes: 0 };
        params.push(id);
        return run(`UPDATE group_classes SET ${sets.join(', ')} WHERE id = ?`, params);
    },

    deleteClass: (id) => run(`DELETE FROM group_classes WHERE id = ?`, [id]),

    // ===== ПОЛЬЗОВАТЕЛИ =====
    getAllUsers: () => all(`
        SELECT u.id, u.username, u.role, u.club_id, u.client_id, u.created_at,
               cl.name AS club_name, c.full_name AS client_name
        FROM users u
        LEFT JOIN clubs cl ON u.club_id = cl.id
        LEFT JOIN clients c ON u.client_id = c.id
        ORDER BY u.id
    `),

    getUserById: (id) => get(`SELECT * FROM users WHERE id = ?`, [id]),

    countAdmins: async () => {
        const row = await get(`SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'`);
        return row ? row.cnt : 0;
    },

    createUser: async (username, password, role, clubId = null) => {
        const login = (username || '').trim();
        if (!login) throw new Error('Укажите логин');
        if (!password || String(password).length < 5) throw new Error('Пароль должен быть не короче 5 символов');
        const r = role === 'admin' ? 'admin' : 'manager';
        if (r === 'manager' && !clubId) throw new Error('Для менеджера выберите клуб');
        const existing = await get(`SELECT id FROM users WHERE username = ?`, [login]);
        if (existing) throw new Error('Пользователь с таким логином уже существует');
        const hash = bcrypt.hashSync(password, bcrypt.genSaltSync(10));
        return run(
            'INSERT INTO users (username, password, role, club_id) VALUES (?, ?, ?, ?)',
            [login, hash, r, r === 'manager' ? clubId : null]
        );
    },

    deleteUser: (id) => run(`DELETE FROM users WHERE id = ?`, [id]),

    // ===== ЛИЧНЫЙ КАБИНЕТ КЛИЕНТА =====

    // Регистрация клиента: создаёт карточку клиента + учётную запись role='client'
    registerClientAccount: async (d) => {
        const login = (d.username || '').trim();
        const fullName = (d.full_name || '').trim();
        const cleanPhone = (d.phone || '').trim();

        if (!login) throw new Error('Укажите логин');
        if (login.length < 3) throw new Error('Логин должен быть не короче 3 символов');
        if (!/^[A-Za-zА-Яа-яЁё0-9_.@-]+$/.test(login)) throw new Error('Логин может содержать только буквы, цифры и _ . @ -');
        if (!d.password || String(d.password).length < 5) throw new Error('Пароль должен быть не короче 5 символов');
        if (d.password !== d.confirm_password) throw new Error('Пароли не совпадают');
        if (!fullName) throw new Error('Укажите ФИО');
        if (!cleanPhone) throw new Error('Укажите телефон');
        if (!d.club_id) throw new Error('Выберите клуб');

        const club = await get(`SELECT id, name FROM clubs WHERE id = ? AND status = 'active'`, [d.club_id]);
        if (!club) throw new Error('Клуб не найден');

        const dupLogin = await get(`SELECT id FROM users WHERE username = ?`, [login]);
        if (dupLogin) throw new Error('Пользователь с таким логином уже существует');

        const type = MEMBERSHIP_MONTHS[d.membership_type] ? d.membership_type : 'monthly';
        const start = todayStr();
        const end = addMonths(start, MEMBERSHIP_MONTHS[type]);
        const amount = Number(d.price) > 0 ? Number(d.price) : MEMBERSHIP_PRICES[type];

        const cRes = await run(`
            INSERT INTO clients (
                club_id, full_name, phone, birth_date, email, address,
                membership_type, start_date, price, notes
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [
            d.club_id, fullName, cleanPhone, d.birth_date || null, (d.email || '').trim() || null,
            d.address || null, type, start, amount, 'Саморегистрация через сайт'
        ]);
        const clientId = cRes.lastID;

        await run(`
            INSERT INTO memberships (client_id, type, start_date, end_date, price, status)
            VALUES (?, ?, ?, ?, ?, 'active')
        `, [clientId, type, start, end, amount]);

        const hash = bcrypt.hashSync(String(d.password), bcrypt.genSaltSync(10));
        const uRes = await run(
            `INSERT INTO users (username, password, role, club_id, client_id) VALUES (?, ?, 'client', ?, ?)`,
            [login, hash, d.club_id, clientId]
        );

        return { userId: uRes.lastID, clientId, membership_end: end };
    },

    // Поиск существующей карточки клиента для привязки учётной записи
    findClientForLink: async ({ club_id, full_name, phone }) => {
        const cleanPhone = (phone || '').trim();
        if (!club_id || !cleanPhone) return null;
        return get(`SELECT * FROM clients WHERE club_id = ? AND phone = ?`, [club_id, cleanPhone]);
    },

    createClientAccountForExisting: async (d) => {
        const login = (d.username || '').trim();
        const cleanPhone = (d.phone || '').trim();
        if (!login) throw new Error('Укажите логин');
        if (login.length < 3) throw new Error('Логин должен быть не короче 3 символов');
        if (!d.password || String(d.password).length < 5) throw new Error('Пароль должен быть не короче 5 символов');
        if (d.password !== d.confirm_password) throw new Error('Пароли не совпадают');
        if (!d.club_id) throw new Error('Выберите клуб');
        if (!cleanPhone) throw new Error('Укажите телефон из карты клиента');

        const dupLogin = await get(`SELECT id FROM users WHERE username = ?`, [login]);
        if (dupLogin) throw new Error('Пользователь с таким логином уже существует');

        const client = await database.findClientForLink({ club_id: d.club_id, phone: cleanPhone });
        if (!client) throw new Error('Клиент с таким телефоном в выбранном клубе не найден. Уточните телефон у администратора.');
        if (client.user_id) throw new Error('К этому клиенту уже привязана учётная запись');

        const hash = bcrypt.hashSync(String(d.password), bcrypt.genSaltSync(10));
        const uRes = await run(
            `INSERT INTO users (username, password, role, club_id, client_id) VALUES (?, ?, 'client', ?, ?)`,
            [login, hash, client.club_id, client.id]
        );
        return { userId: uRes.lastID, clientId: client.id };
    },

    linkUserToClient: (userId, clientId) => run(`UPDATE users SET client_id = ? WHERE id = ?`, [clientId, userId]),

    getUserByClientId: (clientId) => get(`SELECT * FROM users WHERE client_id = ? AND role = 'client'`, [clientId]),

    getClientIdByUserId: (userId) => get(`SELECT client_id FROM users WHERE id = ?`, [userId]),

    // Данные личного кабинета: абонемент, деньги, посещаемость
    getClientPortalData: async (clientId) => {
        const client = await get(`
            SELECT ${CLIENT_COLUMNS}
            FROM clients c
            LEFT JOIN clubs cl ON c.club_id = cl.id
            WHERE c.id = ?
        `, [clientId]);
        if (!client) return null;

        const memberships = await database.getClientMemberships(clientId);
        const payments = await database.getClientPayments(clientId);
        const visits = await database.getClientVisits(clientId);

        const end = client.membership_end_date;
        const daysLeft = end
            ? (await get(`SELECT CAST(julianday(?) - julianday(DATE('now','localtime')) AS INTEGER) AS d`, [end]) || {}).d
            : null;

        const stats = await get(`
            SELECT
                COUNT(*) AS total_visits,
                SUM(CASE WHEN visit_date >= DATE('now','localtime','-6 days') THEN 1 ELSE 0 END) AS visits_7d,
                SUM(CASE WHEN visit_date >= DATE('now','localtime','-29 days') THEN 1 ELSE 0 END) AS visits_30d,
                MAX(visit_date) AS last_visit
            FROM visits WHERE client_id = ?
        `, [clientId]);

        const byMonth = await all(`
            SELECT strftime('%Y-%m', visit_date) AS m, COUNT(*) AS cnt
            FROM visits
            WHERE client_id = ? AND visit_date >= DATE('now','localtime','-11 months','start of month')
            GROUP BY m ORDER BY m
        `, [clientId]);

        const byWeekday = await all(`
            SELECT CAST(strftime('%w', visit_date) AS INTEGER) AS wd, COUNT(*) AS cnt
            FROM visits WHERE client_id = ?
            GROUP BY wd ORDER BY wd
        `, [clientId]);

        const totalPaid = payments.reduce((s, p) => s + Number(p.amount || 0), 0);
        const paidThisMonth = payments
            .filter(p => String(p.payment_date || '').slice(0, 7) === todayStr().slice(0, 7))
            .reduce((s, p) => s + Number(p.amount || 0), 0);

        return {
            client,
            memberships: memberships.slice(0, 12),
            payments: payments.slice(0, 20),
            visits: visits.slice(0, 30),
            summary: {
                days_left: daysLeft,
                total_paid: totalPaid,
                paid_this_month: paidThisMonth,
                visits_total: stats ? Number(stats.total_visits || 0) : 0,
                visits_7d: stats ? Number(stats.visits_7d || 0) : 0,
                visits_30d: stats ? Number(stats.visits_30d || 0) : 0,
                last_visit: stats ? stats.last_visit : null,
                visits_by_month: byMonth.map(r => ({ m: r.m, cnt: Number(r.cnt) })),
                visits_by_weekday: byWeekday.map(r => ({ wd: Number(r.wd), cnt: Number(r.cnt) }))
            }
        };
    },

    authenticateUser: (username, password) => new Promise((resolve, reject) => {
        db.get('SELECT * FROM users WHERE username = ?', [username], (err, user) => {
            if (err) reject(err);
            else if (user && bcrypt.compareSync(password, user.password)) resolve(user);
            else resolve(null);
        });
    }),

    // ===== КЛИЕНТЫ =====
    getAllClients: (clubId = null) => {
        let sql = `
            SELECT ${CLIENT_COLUMNS}
            FROM clients c
            LEFT JOIN clubs cl ON c.club_id = cl.id
            LEFT JOIN users u ON c.created_by = u.id
        `;
        const params = [];
        if (clubId) {
            sql += ` WHERE c.club_id = ?`;
            params.push(clubId);
        }
        sql += ` ORDER BY c.created_at DESC, c.id DESC`;
        return all(sql, params);
    },

    getClientById: (id) => get(`
        SELECT ${CLIENT_COLUMNS}
        FROM clients c
        LEFT JOIN clubs cl ON c.club_id = cl.id
        LEFT JOIN users u ON c.created_by = u.id
        WHERE c.id = ?
    `, [id]),

    createClient: async (clientData) => {
        const {
            club_id, full_name, phone, birth_date, email, address,
            membership_type, start_date, price, notes, created_by
        } = clientData;

        if (!club_id) throw new Error('Не указан клуб');
        if (!full_name || !String(full_name).trim()) throw new Error('Укажите ФИО клиента');
        if (!phone || !String(phone).trim()) throw new Error('Укажите телефон клиента');

        const club = await get(`SELECT id FROM clubs WHERE id = ? AND status = 'active'`, [club_id]);
        if (!club) throw new Error('Клуб не найден');

        const cleanPhone = String(phone).trim();
        const dup = await get(`SELECT id FROM clients WHERE club_id = ? AND phone = ?`, [club_id, cleanPhone]);
        if (dup) throw new Error('Клиент с таким телефоном уже есть в этом клубе');

        const type = MEMBERSHIP_MONTHS[membership_type] ? membership_type : 'monthly';
        const start = start_date || todayStr();
        const amount = Number(price) > 0 ? Number(price) : MEMBERSHIP_PRICES[type];

        const result = await run(`
            INSERT INTO clients (
                club_id, full_name, phone, birth_date, email, address,
                membership_type, start_date, price, notes, created_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [
            club_id, String(full_name).trim(), cleanPhone, birth_date || null, email || null, address || null,
            type, start, amount, notes || null, created_by || null
        ]);

        const clientId = result.lastID;
        const end = addMonths(start, MEMBERSHIP_MONTHS[type]);
        await run(`
            INSERT INTO memberships (client_id, type, start_date, end_date, price, status)
            VALUES (?, ?, ?, ?, ?, 'active')
        `, [clientId, type, start, end, amount]);

        return { lastID: clientId, membership_end: end };
    },

    updateClient: async (id, clientData) => {
        const allowed = ['club_id', 'full_name', 'phone', 'birth_date', 'email', 'address',
            'membership_type', 'status', 'notes', 'start_date', 'price'];
        const sets = [];
        const params = [];
        for (const f of allowed) {
            if (clientData[f] !== undefined) {
                sets.push(`${f} = ?`);
                params.push(clientData[f] === '' ? null : clientData[f]);
            }
        }
        if (clientData.status === 'active') {
            sets.push(`frozen_at = NULL`, `freeze_until = NULL`);
        }
        if (!sets.length) return { changes: 0 };
        sets.push(`updated_at = CURRENT_TIMESTAMP`);
        params.push(id);
        return run(`UPDATE clients SET ${sets.join(', ')} WHERE id = ?`, params);
    },

    deleteClient: (id) => run('DELETE FROM clients WHERE id = ?', [id]),

    freezeClient: async (id, until = null) => {
        const client = await get('SELECT * FROM clients WHERE id = ?', [id]);
        if (!client) throw new Error('Клиент не найден');
        if (client.status === 'frozen') throw new Error('Абонемент уже заморожен');
        await run(
            `UPDATE clients SET status = 'frozen', frozen_at = DATE('now', 'localtime'), freeze_until = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
            [until || null, id]
        );
    },

    unfreezeClient: async (id) => {
        const client = await get('SELECT * FROM clients WHERE id = ?', [id]);
        if (!client) throw new Error('Клиент не найден');
        if (client.status !== 'frozen') throw new Error('Абонемент не заморожен');

        let days = 0;
        if (client.frozen_at) {
            const row = await get(
                `SELECT CAST(julianday(DATE('now', 'localtime')) - julianday(?) AS INTEGER) AS days`,
                [client.frozen_at]
            );
            days = Math.max(0, row ? row.days : 0);
        }
        if (days > 0) {
            await run(`
                UPDATE memberships SET end_date = date(end_date, ?)
                WHERE id = (SELECT id FROM memberships WHERE client_id = ? ORDER BY end_date DESC LIMIT 1)
            `, [`+${days} days`, id]);
        }
        await run(
            `UPDATE clients SET status = 'active', frozen_at = NULL, freeze_until = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
            [id]
        );
        return { days_extended: days };
    },

    renewMembership: async (clientId, d) => {
        const client = await get('SELECT * FROM clients WHERE id = ?', [clientId]);
        if (!client) throw new Error('Клиент не найден');

        const type = MEMBERSHIP_MONTHS[d.membership_type] ? d.membership_type : 'monthly';
        const amount = Number(d.price) > 0 ? Number(d.price) : MEMBERSHIP_PRICES[type];

        const last = await get('SELECT MAX(end_date) AS end_date FROM memberships WHERE client_id = ?', [clientId]);
        let start = todayStr();
        if (last && last.end_date && last.end_date >= start) start = addDays(last.end_date, 1);
        const end = addMonths(start, MEMBERSHIP_MONTHS[type]);

        await run(`UPDATE memberships SET status = 'replaced' WHERE client_id = ? AND status = 'active'`, [clientId]);
        const m = await run(
            `INSERT INTO memberships (client_id, type, start_date, end_date, price, status) VALUES (?, ?, ?, ?, ?, 'active')`,
            [clientId, type, start, end, amount]
        );
        await run(`
            UPDATE clients SET membership_type = ?, start_date = ?, price = ?, status = 'active',
                frozen_at = NULL, freeze_until = NULL, updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
        `, [type, start, amount, clientId]);

        let paymentId = null;
        if (d.payment_method) {
            const p = await run(`
                INSERT INTO payments (client_id, amount, payment_date, payment_method, description, created_by)
                VALUES (?, ?, ?, ?, ?, ?)
            `, [clientId, amount, todayStr(), d.payment_method, d.description || 'Продление абонемента', d.created_by || null]);
            paymentId = p.lastID;
        }

        return { membership_id: m.lastID, start_date: start, end_date: end, type, price: amount, payment_id: paymentId };
    },

    getClientMemberships: (clientId) => all(`
        SELECT m.id, m.client_id, m.type, m.start_date, m.end_date, m.price, m.created_at,
               CASE WHEN m.status = 'active' AND m.end_date < DATE('now', 'localtime')
                    THEN 'expired' ELSE m.status END AS status
        FROM memberships m
        WHERE m.client_id = ?
        ORDER BY m.start_date DESC, m.id DESC
    `, [clientId]),

    // ===== ПЛАТЕЖИ =====
    addPayment: async (paymentData) => {
        const { client_id, amount, payment_method, description, created_by, payment_date } = paymentData;
        const client = await get('SELECT id FROM clients WHERE id = ?', [client_id]);
        if (!client) throw new Error('Клиент не найден');
        const sum = Number(amount);
        if (!Number.isFinite(sum) || sum <= 0) throw new Error('Укажите корректную сумму платежа');
        return run(`
            INSERT INTO payments (client_id, amount, payment_date, payment_method, description, created_by)
            VALUES (?, ?, ?, ?, ?, ?)
        `, [client_id, sum, payment_date || todayStr(), payment_method || 'cash', description || null, created_by || null]);
    },

    getClientPayments: (clientId) => all(`
        SELECT p.*, u.username AS created_by_name
        FROM payments p
        LEFT JOIN users u ON p.created_by = u.id
        WHERE p.client_id = ?
        ORDER BY p.payment_date DESC, p.id DESC
    `, [clientId]),

    getAllPayments: ({ clubId = null, limit = 300 } = {}) => {
        let sql = `
            SELECT p.id, p.client_id, p.amount, p.payment_date, p.payment_method, p.description,
                   p.created_by, p.created_at, c.full_name, cl.name AS club_name, u.username AS created_by_name
            FROM payments p
            JOIN clients c ON p.client_id = c.id
            LEFT JOIN clubs cl ON c.club_id = cl.id
            LEFT JOIN users u ON p.created_by = u.id
        `;
        const params = [];
        if (clubId) {
            sql += ` WHERE c.club_id = ?`;
            params.push(clubId);
        }
        sql += ` ORDER BY p.payment_date DESC, p.id DESC LIMIT ?`;
        params.push(Number(limit) || 300);
        return all(sql, params);
    },

    // ===== ПОСЕЩЕНИЯ =====
    addVisit: async (visitData) => {
        const { client_id, created_by } = visitData;
        const client = await get(`SELECT c.id, ${CLIENT_STATUS_SQL} AS status FROM clients c WHERE c.id = ?`, [client_id]);
        if (!client) throw new Error('Клиент не найден');
        if (client.status === 'frozen') throw new Error('Абонемент заморожен — посещение недоступно');
        if (client.status === 'expired') throw new Error('Срок действия абонемента истёк — продлите абонемент');
        if (client.status === 'inactive') throw new Error('Клиент неактивен');

        return run(
            `INSERT INTO visits (client_id, visit_date, check_in_time, created_by) VALUES (?, ?, ?, ?)`,
            [client_id, todayStr(), nowTimeStr(), created_by || null]
        );
    },

    getClientVisits: (clientId) => all(`
        SELECT v.*, u.username AS created_by_name
        FROM visits v
        LEFT JOIN users u ON v.created_by = u.id
        WHERE v.client_id = ?
        ORDER BY v.visit_date DESC, v.check_in_time DESC, v.id DESC
    `, [clientId]),

    getAllVisits: ({ clubId = null, limit = 150 } = {}) => {
        let sql = `
            SELECT v.id, v.client_id, v.visit_date, v.check_in_time, v.created_by,
                   c.full_name, cl.name AS club_name, u.username AS created_by_name
            FROM visits v
            JOIN clients c ON v.client_id = c.id
            LEFT JOIN clubs cl ON c.club_id = cl.id
            LEFT JOIN users u ON v.created_by = u.id
        `;
        const params = [];
        if (clubId) {
            sql += ` WHERE c.club_id = ?`;
            params.push(clubId);
        }
        sql += ` ORDER BY v.visit_date DESC, v.check_in_time DESC, v.id DESC LIMIT ?`;
        params.push(Number(limit) || 150);
        return all(sql, params);
    },

    searchClients: (query, clubId = null) => {
        const searchTerm = `%${query}%`;
        let sql = `
            SELECT ${CLIENT_COLUMNS}
            FROM clients c
            LEFT JOIN clubs cl ON c.club_id = cl.id
            LEFT JOIN users u ON c.created_by = u.id
            WHERE (c.full_name LIKE ? OR c.phone LIKE ? OR c.email LIKE ?)
        `;
        const params = [searchTerm, searchTerm, searchTerm];
        if (clubId) {
            sql += ` AND c.club_id = ?`;
            params.push(clubId);
        }
        sql += ` ORDER BY c.full_name LIMIT 50`;
        return all(sql, params);
    },

    // ===== СТАТИСТИКА =====
    getStatistics: async (clubId = null) => {
        const clubWhere = clubId ? 'WHERE c.club_id = ?' : '';
        const clubParams = clubId ? [clubId] : [];

        const clients = await get(`
            SELECT
                COUNT(*) AS total_clients,
                SUM(CASE WHEN (${CLIENT_STATUS_SQL}) = 'active' THEN 1 ELSE 0 END) AS active_clients,
                SUM(CASE WHEN (${CLIENT_STATUS_SQL}) IN ('frozen', 'inactive') THEN 1 ELSE 0 END) AS frozen_clients,
                SUM(CASE WHEN (${CLIENT_STATUS_SQL}) = 'expired' THEN 1 ELSE 0 END) AS expired_clients
            FROM clients c ${clubWhere}
        `, clubParams);

        const visits = await get(`
            SELECT SUM(CASE WHEN v.visit_date = DATE('now', 'localtime') THEN 1 ELSE 0 END) AS total_visits_today
            FROM visits v JOIN clients c ON v.client_id = c.id ${clubWhere}
        `, clubParams);

        const pay = await get(`
            SELECT COALESCE(SUM(p.amount), 0) AS total_payments_month
            FROM payments p JOIN clients c ON p.client_id = c.id
            WHERE strftime('%Y-%m', p.payment_date) = strftime('%Y-%m', 'now', 'localtime')
            ${clubId ? 'AND c.club_id = ?' : ''}
        `, clubParams);

        const expiring = await database.getExpiringMemberships(clubId);
        const clubs = await get(`SELECT COUNT(*) AS total_clubs FROM clubs WHERE status = 'active'`);

        return {
            clients: {
                total_clients: clients.total_clients || 0,
                active_clients: clients.active_clients || 0,
                frozen_clients: clients.frozen_clients || 0,
                expired_clients: clients.expired_clients || 0
            },
            visits_today: visits.total_visits_today || 0,
            monthly_income: pay.total_payments_month || 0,
            expiring_soon: expiring,
            total_clubs: clubs.total_clubs || 0
        };
    },

    getDashboard: async (clubId = null) => {
        const cw = clubId ? 'WHERE c.club_id = ?' : '';
        const cp = clubId ? [clubId] : [];

        const clients = await get(`
            SELECT
                COUNT(*) AS total_clients,
                COALESCE(SUM(CASE WHEN (${CLIENT_STATUS_SQL}) = 'active' THEN 1 ELSE 0 END), 0) AS active_clients,
                COALESCE(SUM(CASE WHEN c.status = 'frozen' THEN 1 ELSE 0 END), 0) AS frozen_clients,
                COALESCE(SUM(CASE WHEN (${CLIENT_STATUS_SQL}) = 'expired' THEN 1 ELSE 0 END), 0) AS expired_clients,
                COALESCE(SUM(CASE WHEN strftime('%Y-%m', c.created_at) = strftime('%Y-%m', 'now', 'localtime') THEN 1 ELSE 0 END), 0) AS new_this_month
            FROM clients c ${cw}
        `, cp);

        const visits = await get(`
            SELECT
                COALESCE(SUM(CASE WHEN v.visit_date = DATE('now', 'localtime') THEN 1 ELSE 0 END), 0) AS today,
                COALESCE(SUM(CASE WHEN v.visit_date = DATE('now', 'localtime', '-1 day') THEN 1 ELSE 0 END), 0) AS yesterday
            FROM visits v JOIN clients c ON v.client_id = c.id ${cw}
        `, cp);

        const revenue = await get(`
            SELECT
                COALESCE(SUM(CASE WHEN strftime('%Y-%m', p.payment_date) = strftime('%Y-%m', 'now', 'localtime') THEN p.amount ELSE 0 END), 0) AS this_month,
                COALESCE(SUM(CASE WHEN strftime('%Y-%m', p.payment_date) = strftime('%Y-%m', 'now', 'localtime', '-1 month') THEN p.amount ELSE 0 END), 0) AS prev_month,
                COALESCE(SUM(CASE WHEN strftime('%Y-%m', p.payment_date) = strftime('%Y-%m', 'now', 'localtime') THEN 1 ELSE 0 END), 0) AS payments_this_month
            FROM payments p JOIN clients c ON p.client_id = c.id ${cw}
        `, cp);

        const revenueByMonth = await all(`
            WITH RECURSIVE months(m) AS (
                SELECT strftime('%Y-%m', 'now', 'localtime', 'start of month', '-11 months')
                UNION ALL
                SELECT strftime('%Y-%m', m || '-01', '+1 month') FROM months WHERE m < strftime('%Y-%m', 'now', 'localtime')
            )
            SELECT m.m AS month,
                   COALESCE(SUM(CASE WHEN ? IS NULL OR c.club_id = ? THEN p.amount ELSE 0 END), 0) AS revenue
            FROM months m
            LEFT JOIN payments p ON strftime('%Y-%m', p.payment_date) = m.m
            LEFT JOIN clients c ON p.client_id = c.id
            GROUP BY m.m ORDER BY m.m
        `, [clubId, clubId]);

        const visitsByDay = await all(`
            WITH RECURSIVE days(d) AS (
                SELECT date('now', 'localtime', '-13 days')
                UNION ALL SELECT date(d, '+1 day') FROM days WHERE d < date('now', 'localtime')
            )
            SELECT d AS date,
                   COUNT(CASE WHEN ? IS NULL OR c.club_id = ? THEN v.id END) AS count
            FROM days
            LEFT JOIN visits v ON v.visit_date = d
            LEFT JOIN clients c ON v.client_id = c.id
            GROUP BY d ORDER BY d
        `, [clubId, clubId]);

        const clientsByClub = await all(`
            SELECT cl.id, cl.name,
                   COUNT(c.id) AS clients_count,
                   COALESCE(SUM(CASE WHEN (${CLIENT_STATUS_SQL}) = 'active' THEN 1 ELSE 0 END), 0) AS active_count
            FROM clubs cl
            LEFT JOIN clients c ON c.club_id = cl.id
            WHERE cl.status = 'active' ${clubId ? 'AND cl.id = ?' : ''}
            GROUP BY cl.id ORDER BY clients_count DESC, cl.name
        `, cp);

        const paymentMethods = await all(`
            SELECT p.payment_method AS method, COUNT(*) AS count, SUM(p.amount) AS total
            FROM payments p JOIN clients c ON p.client_id = c.id
            WHERE strftime('%Y-%m', p.payment_date) = strftime('%Y-%m', 'now', 'localtime')
            ${clubId ? 'AND c.club_id = ?' : ''}
            GROUP BY p.payment_method ORDER BY total DESC
        `, cp);

        const activity = await all(`
            SELECT * FROM (
                SELECT 'visit' AS type, v.id AS id, v.visit_date AS date, v.check_in_time AS time,
                       c.id AS client_id, c.full_name AS full_name, cl.name AS club_name,
                       NULL AS amount, NULL AS description
                FROM visits v
                JOIN clients c ON v.client_id = c.id
                LEFT JOIN clubs cl ON c.club_id = cl.id
                ${cw}
                UNION ALL
                SELECT 'payment', p.id, p.payment_date, NULL,
                       c.id, c.full_name, cl.name, p.amount, p.description
                FROM payments p
                JOIN clients c ON p.client_id = c.id
                LEFT JOIN clubs cl ON c.club_id = cl.id
                ${cw}
            )
            ORDER BY date DESC, time DESC LIMIT 12
        `, clubId ? [clubId, clubId] : []);

        const expiring = await database.getExpiringMemberships(clubId);

        return {
            clients,
            visits: { today: visits.today, yesterday: visits.yesterday },
            revenue: { this_month: revenue.this_month, prev_month: revenue.prev_month, payments_this_month: revenue.payments_this_month },
            revenue_by_month: revenueByMonth,
            visits_by_day: visitsByDay,
            clients_by_club: clientsByClub,
            payment_methods: paymentMethods,
            activity,
            expiring,
            expiring_count: expiring.length
        };
    },

    getExpiringMemberships: (clubId = null) => {
        let sql = `
            SELECT m.id, m.client_id, m.type, m.start_date, m.end_date, m.price, m.status,
                   c.full_name, c.phone, c.email, cl.name AS club_name,
                   CAST(julianday(m.end_date) - julianday(DATE('now', 'localtime')) AS INTEGER) AS days_left
            FROM memberships m
            JOIN clients c ON m.client_id = c.id
            LEFT JOIN clubs cl ON c.club_id = cl.id
            WHERE m.status = 'active'
              AND c.status != 'frozen'
              AND m.end_date BETWEEN DATE('now', 'localtime') AND DATE('now', 'localtime', '+7 days')
        `;
        const params = [];
        if (clubId) {
            sql += ` AND c.club_id = ?`;
            params.push(clubId);
        }
        sql += ` ORDER BY m.end_date`;
        return all(sql, params);
    }
};

database.MEMBERSHIP_MONTHS = MEMBERSHIP_MONTHS;
database.MEMBERSHIP_PRICES = MEMBERSHIP_PRICES;

module.exports = database;
