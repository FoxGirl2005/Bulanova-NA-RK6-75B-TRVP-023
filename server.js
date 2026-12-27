import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { randomUUID, randomInt } from 'node:crypto';
import { resolve } from 'node:path';

const dbFile = resolve(process.env.DB_FILE || 'shop.sqlite');
const db = new DatabaseSync(dbFile);
db.exec(`
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS flowers (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, stock INTEGER NOT NULL CHECK(stock >= 0)
  );
  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY, customer TEXT NOT NULL, date TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS items (
    id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    flower_id INTEGER NOT NULL REFERENCES flowers(id), quantity INTEGER NOT NULL CHECK(quantity > 0)
  );
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  INSERT OR IGNORE INTO flowers VALUES
    (1,'Роза',50),(2,'Тюльпан',35),(3,'Пион',24),(4,'Хризантема',40),(5,'Гипсофила',30),
    (6,'Лилия',25),(7,'Эустома',32),(8,'Гортензия',18),(9,'Альстромерия',36),
    (10,'Гербера',28),(11,'Ранункулюс',22),(12,'Ирис',26),(13,'Фрезия',30);
`);

function today() {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth()+1).padStart(2,'0'), String(d.getDate()).padStart(2,'0')].join('-');
}
function currentDate() {
  return db.prepare("SELECT value FROM settings WHERE key='date'").get().value;
}
db.prepare("INSERT OR IGNORE INTO settings VALUES ('date',?)").run(today());
if (currentDate() < today()) db.prepare("UPDATE settings SET value=? WHERE key='date'").run(today());
db.prepare('DELETE FROM orders WHERE date < ?').run(currentDate());

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}
function order(id) {
  return db.prepare('SELECT * FROM orders WHERE id=?').get(id) || fail('Заказ не найден',404);
}
function item(id) {
  return db.prepare('SELECT * FROM items WHERE id=?').get(id) || fail('Позиция не найдена',404);
}
function validateOrder(body) {
  const customer = typeof body.customer === 'string' ? body.customer.trim() : '';
  if (!customer || customer.length > 150) fail('Введите ФИО заказчика');
  const date = body.date;
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date || date < currentDate())
    fail('Дата заказа должна быть не раньше текущей даты');
  return [customer,date];
}
function validateItem(body, except = '') {
  order(body.order_id);
  if (!Number.isSafeInteger(body.flower_id) || !Number.isSafeInteger(body.quantity) || body.quantity <= 0)
    fail('Выберите цветы и укажите положительное целое количество');
  const flower = db.prepare('SELECT * FROM flowers WHERE id=?').get(body.flower_id);
  if (!flower) fail('Вид цветка не найден');
  const {reserved} = db.prepare('SELECT COALESCE(SUM(quantity),0) AS reserved FROM items WHERE flower_id=? AND id<>?').get(body.flower_id,except);
  if (body.quantity > flower.stock-reserved)
    fail(`Недостаточно цветов: «${flower.name}». Доступно ${flower.stock-reserved} шт.`,409);
  return [body.order_id,body.flower_id,body.quantity];
}
function state() {
  return {
    mergeSupported: true,
    date: currentDate(),
    flowers: db.prepare(`SELECT f.*, COALESCE(SUM(i.quantity),0) AS reserved,
      f.stock-COALESCE(SUM(i.quantity),0) AS available FROM flowers f
      LEFT JOIN items i ON i.flower_id=f.id GROUP BY f.id ORDER BY f.name`).all(),
    orders: db.prepare('SELECT * FROM orders ORDER BY date, customer').all(),
    items: db.prepare('SELECT * FROM items ORDER BY rowid').all()
  };
}
function transaction(action) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = action(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
function mergeItems(body) {
  const {order_id:orderId,flower_id:flowerId,quantity}=body;
  if(typeof orderId!=='string' || !Number.isSafeInteger(flowerId) || !Number.isSafeInteger(quantity) || quantity<0)
    fail('Укажите заказ, вид цветка и количество');
  const matches=db.prepare('SELECT * FROM items WHERE order_id=? AND flower_id=? ORDER BY rowid').all(orderId,flowerId);
  if(quantity===0) {
    if(!matches.length) fail('Цветы для объединения не найдены',404);
  } else {
    validateItem(body);
  }
  if(!matches.length) {
    const id=randomUUID();
    db.prepare('INSERT INTO items VALUES (?,?,?,?)').run(id,orderId,flowerId,quantity);
    return id;
  }
  const first=matches[0];
  const total=matches.reduce((sum,row)=>sum+row.quantity,quantity);
  db.prepare('UPDATE items SET quantity=? WHERE id=?').run(total,first.id);
  db.prepare('DELETE FROM items WHERE order_id=? AND flower_id=? AND id<>?').run(orderId,flowerId,first.id);
  return first.id;
}
function advance() {
  return transaction(() => {
    const date = currentDate();
    const shipments = db.prepare(`SELECT i.flower_id,SUM(i.quantity) AS quantity
      FROM items i JOIN orders o ON o.id=i.order_id WHERE o.date=? GROUP BY i.flower_id`).all(date);
    for (const row of shipments) db.prepare('UPDATE flowers SET stock=stock-? WHERE id=?').run(row.quantity,row.flower_id);
    const shipped = db.prepare('DELETE FROM orders WHERE date=?').run(date).changes;
    for (const flower of db.prepare('SELECT id FROM flowers').all())
      db.prepare('UPDATE flowers SET stock=stock+? WHERE id=?').run(randomInt(1,11),flower.id);
    const next = new Date(date+'T00:00:00Z');
    next.setUTCDate(next.getUTCDate()+1);
    db.prepare("UPDATE settings SET value=? WHERE key='date'").run(next.toISOString().slice(0,10));
    return {shipped, ...state()};
  });
}
const files = {
  '/':['index.html','text/html'],
  '/style.css':['style.css','text/css'],
  '/app.js':['app.js','text/javascript'],
  '/flower-hero.png':['flower-hero.png','image/png']
};
function json(res,status,data) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
  res.end(JSON.stringify(data));
}
async function bodyOf(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 65536) fail('Слишком большой запрос',413);
  }
  try {
    const body = JSON.parse(raw || '{}');
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail('Некорректное тело запроса');
    return body;
  } catch { fail('Некорректный JSON'); }
}
const server = createServer(async (req,res) => {
  try {
    const pathname = new URL(req.url,'http://localhost').pathname;
    const method = req.method;
    if (method === 'GET' && files[pathname]) {
      const [file,type] = files[pathname];
      const contentType=type.startsWith('text/')?type+'; charset=utf-8':type;
      res.writeHead(200,{'Content-Type':contentType,'Cache-Control':'no-cache'});
      return res.end(readFileSync(new URL('./public/'+file,import.meta.url)));
    }
    if (method === 'GET' && pathname === '/api/state') return json(res,200,state());
    if (method === 'POST' && pathname === '/api/day/advance') return json(res,200,advance());
    if (method === 'POST' && pathname === '/api/items/merge') {
      const body=await bodyOf(req);
      return json(res,200,item(transaction(()=>mergeItems(body))));
    }
    const match = pathname.match(/^\/api\/(orders|items)(?:\/([a-f0-9-]+))?$/);
    if (!match) fail('Ресурс не найден',404);
    const [,table,id] = match;
    const isOrder = table === 'orders';
    const find = isOrder ? order : item;
    if (method === 'GET') return json(res,200,id ? find(id) : db.prepare('SELECT * FROM '+table).all());
    if (method === 'POST' && !id) {
      const body = await bodyOf(req);
      const newId = randomUUID();
      const savedId = transaction(() => {
        if (isOrder) {
          db.prepare('INSERT INTO orders VALUES (?,?,?)').run(newId,...validateOrder(body));
          return newId;
        }
        if (body.merge === true) return mergeItems(body);
        const [orderId,flowerId,quantity] = validateItem(body);
        db.prepare('INSERT INTO items VALUES (?,?,?,?)').run(newId,orderId,flowerId,quantity);
        return newId;
      });
      return json(res,savedId===newId?201:200,find(savedId));
    }
    if (method === 'PUT' && id) {
      const body = await bodyOf(req);
      transaction(() => {
        find(id);
        if (isOrder) db.prepare('UPDATE orders SET customer=?,date=? WHERE id=?').run(...validateOrder(body),id);
        else db.prepare('UPDATE items SET order_id=?,flower_id=?,quantity=? WHERE id=?').run(...validateItem(body,id),id);
      });
      return json(res,200,find(id));
    }
    if (method === 'DELETE' && id) {
      find(id);
      db.prepare('DELETE FROM '+table+' WHERE id=?').run(id);
      return json(res,200,{deleted:id});
    }
    fail('Метод не поддерживается',405);
  } catch (error) {
    if (!error.status) console.error(error);
    json(res,error.status || 500,{error:error.status ? error.message : 'Внутренняя ошибка сервера'});
  }
});
server.on('error',error=>{
  if(error.code==='EADDRINUSE') {
    console.error('Порт занят.');
    process.exitCode=2;
  } else {
    console.error(error.message);
    process.exitCode=1;
  }
});
server.listen(Number(process.env.PORT || 3000),'127.0.0.1',() => console.log('Цветочный магазин: http://127.0.0.1:'+server.address().port));
