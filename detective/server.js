const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const crypto = require('crypto');
const { Pool } = require('pg');

const pool = process.env.DATABASE_URL ? new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 5,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
  ...(process.env.PGSSLMODE === 'require' ? { ssl: { rejectUnauthorized: false } } : {})
}) : null;
let databaseReady = false;
async function initializeDatabase() {
  if (!pool) return false;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS lw_payment_orders (
      id UUID PRIMARY KEY,
      payload VARCHAR(128) UNIQUE NOT NULL,
      telegram_user_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      amount INTEGER NOT NULL CHECK (amount > 0),
      currency TEXT NOT NULL DEFAULT 'XTR',
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      paid_at TIMESTAMPTZ
    );
    CREATE TABLE IF NOT EXISTS lw_star_payments (
      id BIGSERIAL PRIMARY KEY,
      order_id UUID NOT NULL UNIQUE REFERENCES lw_payment_orders(id),
      telegram_payment_charge_id TEXT UNIQUE NOT NULL,
      provider_payment_charge_id TEXT,
      telegram_user_id TEXT NOT NULL,
      amount INTEGER NOT NULL,
      currency TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS lw_case_entitlements (
      id UUID PRIMARY KEY,
      order_id UUID NOT NULL UNIQUE REFERENCES lw_payment_orders(id),
      telegram_user_id TEXT NOT NULL,
      case_id TEXT NOT NULL,
      room_code TEXT UNIQUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS lw_case_entitlements_owner_idx
      ON lw_case_entitlements (telegram_user_id, case_id, room_code);
  `);
  databaseReady = true;
  return true;
}
function webhookSecret() {
  return crypto.createHash('sha256').update(String(process.env.TELEGRAM_BOT_TOKEN || '') + ':last-witness-webhook').digest('hex');
}
async function telegramApi(method, body) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN is not configured');
  const response = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok || !data.ok) throw new Error(data.description || ('Telegram API ' + method + ' failed'));
  return data.result;
}
async function configureTelegramWebhook() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const base = process.env.PUBLIC_BASE_URL || process.env.RENDER_EXTERNAL_URL;
  if (!token || !base || !databaseReady) return;
  const url = (base.endsWith('/') ? base.slice(0, -1) : base) + '/telegram-webhook';
  try {
    const info = await (await fetch('https://api.telegram.org/bot' + token + '/getWebhookInfo')).json();
    if (!info.ok) throw new Error(info.description || 'getWebhookInfo failed');
    const current = info.result && info.result.url || '';
    if (current && current !== url) {
      console.warn('Telegram webhook is already configured to another URL; leaving it unchanged.');
      return;
    }
    if (!current || current === url) await telegramApi('setWebhook', {
      url, secret_token: webhookSecret(), allowed_updates: ['message', 'pre_checkout_query']
    });
    console.log('Telegram payment webhook configured.');
  } catch (error) {
    console.error('Telegram webhook setup failed:', error.message);
  }
}
async function processTelegramUpdate(update) {
  if (update.pre_checkout_query) {
    const q = update.pre_checkout_query;
    let valid = false;
    if (databaseReady && q.currency === 'XTR') {
      const result = await pool.query(
        'SELECT id FROM lw_payment_orders WHERE payload=$1 AND telegram_user_id=$2 AND amount=$3 AND currency=$4 AND status=$5',
        [q.invoice_payload, String(q.from.id), q.total_amount, q.currency, 'pending']
      );
      valid = result.rowCount === 1;
    }
    await telegramApi('answerPreCheckoutQuery', {
      pre_checkout_query_id: q.id,
      ok: valid,
      ...(!valid ? { error_message: 'Заказ не найден или уже недействителен. Вернитесь в игру и создайте новый.' } : {})
    });
    return;
  }
  const message = update.message;
  const payment = message && message.successful_payment;
  if (!payment || !databaseReady || !message.from) return;
  if (payment.currency !== 'XTR' || !payment.telegram_payment_charge_id) return;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const orderResult = await client.query(
      'SELECT * FROM lw_payment_orders WHERE payload=$1 AND telegram_user_id=$2 FOR UPDATE',
      [payment.invoice_payload, String(message.from.id)]
    );
    const order = orderResult.rows[0];
    if (!order || order.amount !== payment.total_amount || order.currency !== payment.currency) {
      await client.query('ROLLBACK');
      console.error('Rejected Telegram payment: order/user/amount mismatch.');
      return;
    }
    if (order.status === 'paid') {
      await client.query('ROLLBACK');
      return;
    }
    await client.query(
      'INSERT INTO lw_star_payments (order_id, telegram_payment_charge_id, provider_payment_charge_id, telegram_user_id, amount, currency) VALUES ($1,$2,$3,$4,$5,$6)',
      [order.id, payment.telegram_payment_charge_id, payment.provider_payment_charge_id || null, String(message.from.id), payment.total_amount, payment.currency]
    );
    await client.query("UPDATE lw_payment_orders SET status='paid', paid_at=NOW() WHERE id=$1", [order.id]);
    if (order.item_id.startsWith('case_')) {
      await client.query(
        'INSERT INTO lw_case_entitlements (id, order_id, telegram_user_id, case_id) VALUES ($1,$2,$3,$4) ON CONFLICT (order_id) DO NOTHING',
        [crypto.randomUUID(), order.id, String(message.from.id), order.item_id]
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Could not record Telegram payment:', error.message);
    throw error;
  } finally {
    client.release();
  }
}

const PORT = process.env.PORT || 10000;
const ROOT = path.join(__dirname, 'public');
const rooms = new Map();
const shopCatalog = [
 {id:'case_001',category:'ПЕРВОЕ РАССЛЕДОВАНИЕ',title:'Последний свидетель',description:'Особняк, пять подозреваемых и тайна за запертой дверью. Стартовое дело уже доступно всем игрокам.',price:0,symbol:'⌕',status:'Открыто'},
 {id:'case_002',category:'НОВОЕ РАССЛЕДОВАНИЕ',title:'Эхо на станции',description:'На пустой платформе найден телефон пропавшего диспетчера. Камера показывает поезд, которого нет в расписании.',price:199,symbol:'🚉',status:'Черновик',draft:'ЗАВЯЗКА: На старой станции метро бесследно исчезает ночной диспетчер Илья Корнеев. Через сутки его телефон находят на платформе, хотя запись камер показывает, что после закрытия станция была пуста.\n\nМЕСТО: Станция «Северная», диспетчерская, платформа, тоннельный пост и служебный архив.\n\nПОДОЗРЕВАЕМЫЕ: 1) Марина Белова — напарница диспетчера, скрывает последнюю ссору. 2) Павел Громов — машинист, утверждает, что видел дополнительный поезд. 3) Лев Сафонов — начальник смены, исправлял журнал движения. 4) Ника Орлова — студентка-фотограф, проникла на станцию ночью. 5) Аркадий Мельник — бывший инженер, знает старую схему тоннелей.\n\nЧЕРНОВЫЕ УЛИКИ: повреждённая запись камеры; билет без номера; журнал с вырванной страницей; мокрые следы, ведущие не к выходу; аудиосообщение с фоновым объявлением несуществующего рейса.\n\nВОЗМОЖНЫЙ ПОВОРОТ: исчезновение связано не с поездом, а с закрытым техническим проходом и подменой времени в журнале. Несколько подозреваемых помогают скрыть разные части одной истории.\n\nВОПРОС ДЕЛА: кто организовал исчезновение диспетчера и зачем понадобился «несуществующий поезд»? Финал и виновный пока не закреплены.'},
 {id:'case_003',category:'НОВОЕ РАССЛЕДОВАНИЕ',title:'Чёрный архив',description:'Из закрытого городского архива исчезают три дела. В журнале выдачи появляется подпись человека, которого официально не существует.',price:249,symbol:'▤',status:'Черновик',draft:'ЗАВЯЗКА: Из архивного хранилища исчезают три папки, связанные с давним городским пожаром. В журнале выдачи стоит подпись архивиста, умершего много лет назад. Нынешний хранитель уверяет, что такого сотрудника никогда не было.\n\nМЕСТО: Городской архив — читальный зал, подземное хранилище, кабинет реставратора, комната оцифровки и старый корпус.\n\nПОДОЗРЕВАЕМЫЕ: 1) Софья Ланская — главный архивист, контролирует доступ к фондам. 2) Денис Рудин — реставратор, работал с повреждёнными папками. 3) Виктория Ким — журналистка, расследует пожар. 4) Олег Миронов — бывший следователь, закрывавший дело. 5) Тимур Басов — системный администратор, может менять цифровые записи.\n\nЧЕРНОВЫЕ УЛИКИ: карточка выдачи с чужой подписью; слой свежего клея на корешке; негатив фотографии; резервная копия каталога; пепел между страницами; ключ от ячейки, которой нет на плане.\n\nВОЗМОЖНЫЙ ПОВОРОТ: три пропавшие папки описывают один эпизод с разных сторон, а «несуществующий архивист» мог быть коллективным псевдонимом. Кто-то пытается не скрыть пожар, а изменить то, кому досталась выгода после него.\n\nВОПРОС ДЕЛА: кто переписал историю пожара и почему официальный архив хранит следы поддельной личности? Развязка и мотивы остаются открытыми для будущей редакции.'},
 {id:'case_004',category:'ОСОБОЕ ДЕЛО',title:'Последний рейс',description:'Ночной поезд прибывает на конечную станцию с одним лишним чемоданом и без пассажира, который купил билет.',price:249,symbol:'♜',status:'Черновик',draft:'ЗАВЯЗКА: Ночной поезд прибывает на конечную станцию. Один пассажир не выходит, но его место пусто; в багажном отсеке обнаружен чемодан с чужими документами. Поезд не делал незапланированных остановок — по крайней мере, так утверждает экипаж.\n\nМЕСТО: Поезд дальнего следования — купейный вагон, вагон-ресторан, служебное купе, тамбур, багажный отсек и перрон конечной станции.\n\nПОДОЗРЕВАЕМЫЕ: 1) Алёна Ветрова — проводница, меняла схему рассадки. 2) Роман Щербак — начальник поезда, получил закрытый приказ. 3) Глеб Нестеров — пассажир соседнего купе, постоянно выходил в тамбур. 4) Инга Соколова — попутчица пропавшего, отрицает знакомство. 5) Степан Яров — сотрудник охраны, сопровождал неизвестный груз.\n\nЧЕРНОВЫЕ УЛИКИ: билет с неверной датой; два одинаковых ключа; меню с пометкой времени; следы на запертой двери; багажная квитанция на другое имя; запись объявления с лишней станцией.\n\nВОЗМОЖНЫЙ ПОВОРОТ: пассажир мог покинуть поезд до конечной, не выходя на платформу; часть экипажа скрывает остановку, а часть — личность человека в купе. Чемодан может быть не уликой преступления, а приманкой.\n\nВОПРОС ДЕЛА: кто и где сошёл с поезда, и почему все участники поездки рассказывают о разном маршруте? Финальный ответ и хронология будут выбраны при доработке.'},
 {id:'cosmetic_noir',category:'ОФОРМЛЕНИЕ',title:'Набор «Нуар»',description:'Тёмная тема доски улик, особые звуки интерфейса и оформление профиля детектива.',price:99,symbol:'✦',status:'Скоро'},
 {id:'club_month',category:'ПОДПИСКА',title:'Клуб детективов',description:'Будущие ежемесячные бонусы, тематические задания и ранний доступ к новым расследованиям.',price:399,symbol:'♛',status:'Скоро'}
];
const tokenHits = new Map();
const boardEvidence = new Set(['scene','glass','note','clocks','papers','timeline']);
const detailInterviewRules = {
  'clock:gear+dust': {key:'clock', suspect:1, title:'Повторная проверка времени', question:'Вы сказали, что ориентировались на часы в бильярдной. Почему на заводной головке каминных часов свежая царапина, а пыль под ними не нарушена?', answer:'Я не трогал каминные часы. В бильярдной часы действительно отставали, но я этого не заметил. Если время в моих словах не сходится, значит, я ошибся — или кто-то хочет, чтобы вы думали, будто я был в кабинете.'},
  'papers:seal+tear': {key:'papers', suspect:2, title:'Проверка архивной бумаги', question:'Водяной знак подтверждает происхождение листа, а разрыв совпадает с фрагментом из корзины. Кто имел доступ к этому комплекту документов?', answer:'Доступ был у меня и у Виктора. Но комплект выдавался по журналу. Я не стала бы уничтожать оригинал: если бы хотела скрыть документ, я бы не оставила целый лист прямо под обрывками.'},
  'glass:cloth+rim': {key:'glass', suspect:0, title:'След на бокале', question:'На бокале остался след помады, а на ножке — синее волокно. Вы узнаёте эти следы или сам бокал?', answer:'Я пользовалась похожими бокалами, но не могу утверждать, что именно этим. Синяя ткань могла быть от салфетки или одежды любого гостя. Не превращайте совпадение в доказательство.'}
};
const evidencePresentationRules = {
  '0:glass': {tone:'Узнав улику, Елена заметно напрягается.',question:'Вы говорили, что не подходили к кабинету после девяти. Тогда почему на бокале след помады, похожий на ваш?',answer:'Похожий — не значит мой. В доме десятки бокалов, и я не единственная женщина. Я уже говорила: Виктор попросил меня не входить в кабинет. Не пытайтесь заставить меня признаться в том, чего вы не доказали.'},
  '0:scene': {tone:'Елена выбирает слова осторожнее.',question:'В кабинете было два бокала. Вы утверждали, что Виктор собирался говорить с кем-то наедине. Кого он ждал?',answer:'Он не назвал имени. Но перед ужином сказал, что пришедший человек может разрушить семью. Я решила, что речь о делах и наследстве.'},
  '1:clocks': {tone:'Михаил теряет уверенность.',question:'Вы ссылались на время. Но каминные часы могли быть намеренно остановлены. На чём теперь основано ваше алиби?',answer:'На часах в бильярдной. Я не проверял их точность. Хорошо, возможно, я ошибся со временем. Но это не означает, что я был в кабинете.'},
  '1:timeline': {tone:'Михаил раздражённо перебирает детали вечера.',question:'Ваша версия времени не совпадает с независимой хронологией. Вы можете назвать событие, которое точно подтверждает ваши слова?',answer:'Нет. Я был один и не смотрел на телефон. Я назвал время приблизительно. Не делайте из плохой памяти признание.'},
  '2:papers': {tone:'Вера перестаёт смотреть на папку.',question:'В документах упоминается передача прав и условие о сохранении в тайне. Почему вы сказали, что готовили обычные бумаги?',answer:'Потому что я не знала, что именно Виктор собирается вам показать. Я видела старые договоры, но не составляла их. Если вы нашли фрагменты, значит, он действительно решил поднять эту историю.'},
  '2:note': {tone:'Вера читает фразу и замолкает.',question:'Записка говорит: «Ты не должен был этого делать». Вы знаете, о каком поступке Виктора идёт речь?',answer:'Виктор собирался пересмотреть старое соглашение. Несколько человек могли испугаться последствий. Я не стану называть имена без подтверждений.'},
  '3:scene': {tone:'Доктор Орлов отвечает слишком быстро.',question:'Вы говорили, что ушли после короткого разговора. Осмотр показывает, что Виктор ожидал ещё одного посетителя. Вы знали о встрече?',answer:'Я знал, что он кого-то ждёт, но не знал кого. Он попросил меня не задерживаться. Я решил, что это семейный разговор.'},
  '3:glass': {tone:'Орлов внимательно изучает фотографию бокала.',question:'Вы врач. Можете ли вы подтвердить, что бокал не содержит следов посторонних веществ?',answer:'Нет. По фотографии и первичному осмотру такие выводы делать нельзя. Нужна лабораторная экспертиза. Я не проводил её и не собираюсь подменять анализ догадкой.'},
  '4:timeline': {tone:'Антон заметно волнуется.',question:'В хронологии есть промежуток, когда вы не можете подтвердить своё местонахождение. Почему вы не рассказали об этом сразу?',answer:'Я боялся, что меня обвинят. Я выходил к служебному входу проверить шум во дворе. Это было недолго. Я не хотел вмешиваться в семейную ссору.'}
};
const genericPresentationResponses = [
  'Я вижу эту улику, но она ничего не доказывает лично против меня. Вы должны проверить, кто ещё имел к ней доступ.',
  'Это может быть важно, но я не понимаю, какое отношение имеет ко мне. Вы пытаетесь связать отдельные события без полной картины.',
  'Я уже объяснил свою роль в тот вечер. Сам факт существования этой вещи не означает, что я её видел или трогал.',
  'Вы показываете мне материал, а не задаёте вопрос. Если у вас есть конкретные данные, сформулируйте, что именно хотите узнать.',
  'Я не могу подтвердить происхождение этой улики. Не хочу гадать и случайно направить расследование по ложному следу.'
];
const mime = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'application/javascript; charset=utf-8', '.json':'application/json; charset=utf-8', '.png':'image/png', '.svg':'image/svg+xml' };


function validateTelegramInitData(initData) {
  const botToken=process.env.TELEGRAM_BOT_TOKEN;
  if (!botToken || typeof initData!=='string' || !initData || initData.length>8192) return null;
  try {
    const params=new URLSearchParams(initData);
    const receivedHash=params.get('hash');
    const authDate=Number(params.get('auth_date'));
    if (!receivedHash || !/^[a-f0-9]{64}$/i.test(receivedHash) || !Number.isFinite(authDate)) return null;
    const now=Math.floor(Date.now()/1000);
    if (authDate>now+60 || now-authDate>86400) return null;
    const checkString=[...params.entries()].filter(([key])=>key!=='hash').sort(([a],[b])=>a.localeCompare(b)).map(([key,value])=>key+'='+value).join('\n');
    const secret=crypto.createHmac('sha256','WebAppData').update(botToken).digest();
    const expected=crypto.createHmac('sha256',secret).update(checkString).digest();
    const actual=Buffer.from(receivedHash,'hex');
    if (actual.length!==expected.length || !crypto.timingSafeEqual(actual,expected)) return null;
    const user=JSON.parse(params.get('user')||'null');
    if (!user || (typeof user.id!=='number' && typeof user.id!=='string')) return null;
    return {user,startParam:params.get('start_param')||''};
  } catch { return null; }
}
function resolvePlayerIdentity(msg) {
  if (typeof msg.initData==='string' && msg.initData.length) {
    const verified=validateTelegramInitData(msg.initData);
    if (!verified) return null;
    const user=verified.user;
    const name=[user.first_name,user.last_name].filter(Boolean).join(' ').trim() || (user.username?'@'+user.username:'Детектив');
    return {name:name.slice(0,24),telegramId:String(user.id)};
  }
  return {name:String(msg.name||'Следователь').trim().slice(0,24)||'Следователь',telegramId:null};
}

const server = http.createServer(async (req, res) => {
  const requestPath = new URL(req.url, 'http://localhost').pathname.replace(/\/+$/, '') || '/';
  if (requestPath === '/health') { res.writeHead(200, {'content-type':'application/json', 'cache-control':'no-store'}); return res.end(JSON.stringify({ok:true, rooms:rooms.size, database:databaseReady})); }
  if (req.url === '/telegram-webhook' && req.method === 'POST') {
    if (!databaseReady) { res.writeHead(503); return res.end('Database unavailable'); }
    if (req.headers['x-telegram-bot-api-secret-token'] !== webhookSecret()) { res.writeHead(403); return res.end('Forbidden'); }
    let raw = '';
    for await (const chunk of req) { raw += chunk; if (raw.length > 1000000) { res.writeHead(413); return res.end('Payload too large'); } }
    try { await processTelegramUpdate(JSON.parse(raw)); res.writeHead(200); return res.end('OK'); }
    catch (error) { console.error('Telegram webhook error:', error.message); res.writeHead(500); return res.end('Webhook error'); }
  }
  if (req.url === '/api/create-invoice' && req.method === 'POST') {
    if (!databaseReady || !process.env.TELEGRAM_BOT_TOKEN) { res.writeHead(503, {'content-type':'application/json'}); return res.end(JSON.stringify({error:'Платежи временно недоступны.'})); }
    let raw = '';
    for await (const chunk of req) { raw += chunk; if (raw.length > 20000) { res.writeHead(413); return res.end(JSON.stringify({error:'Request too large'})); } }
    try {
      const body = JSON.parse(raw || '{}');
      const verified = validateTelegramInitData(body.initData);
      if (!verified) { res.writeHead(401, {'content-type':'application/json'}); return res.end(JSON.stringify({error:'Не удалось подтвердить Telegram-профиль.'})); }
      const item = shopCatalog.find(x => x.id === body.itemId);
      if (!item || item.price <= 0 || item.purchasable !== true || item.status === 'Скоро') {
        res.writeHead(409, {'content-type':'application/json'}); return res.end(JSON.stringify({error:'Это расследование пока недоступно для покупки.'}));
      }
      const orderId = crypto.randomUUID();
      const payload = 'lw_' + orderId.replace(/-/g, '');
      await pool.query(
        'INSERT INTO lw_payment_orders (id,payload,telegram_user_id,item_id,amount,currency,status) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [orderId,payload,String(verified.user.id),item.id,item.price,'XTR','pending']
      );
      const invoiceUrl = await telegramApi('createInvoiceLink', {
        title: item.title.slice(0,32),
        description: item.description.slice(0,255),
        payload,
        currency: 'XTR',
        prices: [{label:item.title,amount:item.price}]
      });
      res.writeHead(200, {'content-type':'application/json','cache-control':'no-store'});
      return res.end(JSON.stringify({invoiceUrl,orderId}));
    } catch (error) {
      console.error('Invoice creation failed:', error.message);
      res.writeHead(500, {'content-type':'application/json'});
      return res.end(JSON.stringify({error:'Не удалось создать счёт. Попробуйте позже.'}));
    }
  }
  let pathname = decodeURIComponent((req.url || '/').split('?')[0]);
  if (pathname === '/') pathname = '/index.html';
  if (pathname === '/api/shop') { res.writeHead(200, {'content-type':'application/json; charset=utf-8','cache-control':'no-store'}); return res.end(JSON.stringify({currency:'XTR',paymentsEnabled:!!(databaseReady && process.env.TELEGRAM_BOT_TOKEN && shopCatalog.some(x=>x.purchasable===true && x.status!=='Скоро')),purchasePolicy:{payer:'room_creator',partnerPrice:0,scope:'one_room_one_case',description:'Одну покупку совершает создатель комнаты; второй участник этой комнаты получает доступ бесплатно.'},items:shopCatalog})); }
  if (pathname === '/api/my-cases' && req.method === 'GET') {
    if (!databaseReady) { res.writeHead(503, {'content-type':'application/json','cache-control':'no-store'}); return res.end(JSON.stringify({error:'База данных недоступна.'})); }
    const initData = String(req.headers['x-telegram-init-data'] || '');
    const verified = validateTelegramInitData(initData);
    if (!verified) { res.writeHead(401, {'content-type':'application/json','cache-control':'no-store'}); return res.end(JSON.stringify({error:'Не удалось подтвердить Telegram-профиль.'})); }
    const result = await pool.query('SELECT DISTINCT case_id FROM lw_case_entitlements WHERE telegram_user_id=$1 AND room_code IS NULL ORDER BY case_id', [String(verified.user.id)]);
    res.writeHead(200, {'content-type':'application/json','cache-control':'no-store'});
    return res.end(JSON.stringify({caseIds:result.rows.map(row=>row.case_id)}));
  }
  if (pathname === '/api/payment-status' && req.method === 'GET') {
    if (!databaseReady) { res.writeHead(503, {'content-type':'application/json'}); return res.end(JSON.stringify({error:'База данных недоступна.'})); }
    const initData = String(req.headers['x-telegram-init-data'] || '');
    const verified = validateTelegramInitData(initData);
    if (!verified) { res.writeHead(401, {'content-type':'application/json'}); return res.end(JSON.stringify({error:'Не удалось подтвердить Telegram-профиль.'})); }
    const orderId = new URL(req.url, 'http://localhost').searchParams.get('orderId') || '';
    const result = await pool.query('SELECT status,item_id FROM lw_payment_orders WHERE id=$1 AND telegram_user_id=$2', [orderId,String(verified.user.id)]);
    if (!result.rowCount) { res.writeHead(404, {'content-type':'application/json'}); return res.end(JSON.stringify({error:'Заказ не найден.'})); }
    res.writeHead(200, {'content-type':'application/json','cache-control':'no-store'});
    return res.end(JSON.stringify({status:result.rows[0].status,itemId:result.rows[0].item_id}));
  }
  const file = path.normalize(path.join(ROOT, pathname));
  if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, {'content-type':mime[path.extname(file)] || 'application/octet-stream', 'cache-control':'no-store'});
    if (path.extname(file) === '.html') {
      let html=data.toString('utf8');
      html=html.replace(';socket.onopen=', ';window.lastWitnessSocket=socket;socket.onopen=');
      html=html.replace('myId=m.id;', 'myId=m.id;window.lastWitnessPlayerId=myId;');
      html=html.replace('</body>', '<script src="/voice.js"></script><script src="/sound.js"></script></body>');
      return res.end(html);
    }
    res.end(data);
  });
});
const wss = new WebSocketServer({ server });
function send(ws, data) { if (ws.readyState === 1) ws.send(JSON.stringify(data)); }
function snapshot(room) { return {type:'state', code:room.code, caseId:room.caseId||'case_001', mode:room.mode||'room', players:[...room.players.values()].map(p=>({id:p.id,name:p.name,ready:p.ready})), hostId:room.hostId, started:room.started, sceneIndex:room.sceneIndex, introComplete:room.introComplete, unlocked:room.unlocked, notes:room.notes, messages:room.messages.slice(-60), accusation:room.accusation, boardPositions:room.boardPositions, boardLinks:room.boardLinks, discoveries:room.discoveries, sceneFindings:room.sceneFindings, sceneDetails:room.sceneDetails, sceneInterviewUnlocks:room.sceneInterviewUnlocks, presentations:room.presentations, createdAt:room.createdAt}; }
function broadcast(room) { const state=snapshot(room); for (const p of room.players.values()) send(p.ws,state); }
wss.on('connection', ws => {
  ws.on('message', async raw => {
    let msg; try { msg=JSON.parse(raw.toString()); } catch { return; }
    if (msg.type === 'create') {
      const identity=resolvePlayerIdentity(msg);
      if (!identity) return send(ws,{type:'error',message:'Не удалось подтвердить Telegram. Откройте игру через @Detectivibot и попробуйте снова.'});
      const mode=msg.mode==='solo'?'solo':'room';
      let code=null;
      if(mode==='room'){do { code=String(100000+Math.floor(Math.random()*900000)); } while (rooms.has(code));}
      const entitlementSessionKey=code||('SOLO-'+crypto.randomUUID());
      const caseId=String(msg.caseId||'case_001');
      let entitlementId=null;
      if (caseId!=='case_001') {
        if (!databaseReady || !identity.telegramId) return send(ws,{type:'error',message:'Для платного расследования войдите через Telegram и убедитесь, что покупка завершена.'});
        let claim;
        try {
          claim=await pool.query(
            'UPDATE lw_case_entitlements SET room_code=$1 WHERE id=(SELECT id FROM lw_case_entitlements WHERE telegram_user_id=$2 AND case_id=$3 AND room_code IS NULL ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING id',
            [entitlementSessionKey,identity.telegramId,caseId]
          );
        } catch (error) {
          console.error('Could not claim case entitlement:',error.message);
          return send(ws,{type:'error',message:'Не удалось проверить покупку. Попробуйте ещё раз позже.'});
        }
        if (!claim.rowCount) return send(ws,{type:'error',message:'У вас нет свободной покупки этого расследования. Откройте магазин.'});
        entitlementId=claim.rows[0].id;
      }
      const room={code,caseId,entitlementId,mode,players:new Map(),hostId:null,started:mode==='solo',sceneIndex:0,introComplete:false,unlocked:['briefing'],notes:'',messages:[],accusation:null,boardPositions:{},boardLinks:[],discoveries:[],sceneFindings:[],sceneDetails:[],sceneInterviewUnlocks:[],presentations:[],createdAt:Date.now(),callTimer:null,callStarted:false,activeCall:null};
      if(mode==='room')rooms.set(code,room);
      join(ws,room,identity.name,identity.telegramId); return;
    }
    if (msg.type === 'join') {
      const identity=resolvePlayerIdentity(msg);
      if (!identity) return send(ws,{type:'error',message:'Не удалось подтвердить Telegram. Откройте игру через @Detectivibot и попробуйте снова.'});
      const room=rooms.get(String(msg.code||'').trim());
      if (!room) return send(ws,{type:'error',message:'Комната не найдена. Проверьте код.'});
      if (room.players.size>=2) return send(ws,{type:'error',message:'В комнате уже два игрока.'});
      if (identity.telegramId && [...room.players.values()].some(p=>p.telegramId===identity.telegramId)) return send(ws,{type:'error',message:'Этот Telegram-аккаунт уже подключён к комнате.'});
      join(ws,room,identity.name,identity.telegramId); return;
    }
    const room=ws.room; if (!room) return;
    const player=room.players.get(ws.playerId); if (!player) return;
    if (msg.type==='ready') {
      if (room.started) return;
      player.ready=!!msg.ready;
      broadcast(room);
    } else if (msg.type==='start-game') {
      const players=[...room.players.values()];
      if (player.id!==room.hostId) return send(ws,{type:'error',message:'Начать игру может только создатель комнаты.'});
      if (room.mode!=='solo' && players.length!==2) return send(ws,{type:'error',message:'Сначала дождитесь второго игрока.'});
      if (room.mode!=='solo' && !players.every(p=>p.ready)) return send(ws,{type:'error',message:'Оба игрока должны подтвердить готовность.'});
      room.started=true; room.sceneIndex=0; room.introComplete=false; broadcast(room);
    } else if (msg.type==='comic-prev') {
      if (!room.started || room.introComplete || player.id!==room.hostId) return;
      room.sceneIndex=Math.max(0,room.sceneIndex-1);
      broadcast(room);
    } else if (msg.type==='comic-next') {
      if (!room.started || room.introComplete || player.id!==room.hostId) return;
      room.sceneIndex=Math.min(6,room.sceneIndex+1);
      if (room.sceneIndex>=6) {
        room.introComplete=true;
        if (!room.callTimer && !room.callStarted) room.callTimer=setTimeout(()=>startCall(room),45000);
      }
      broadcast(room);
    } else if (msg.type==='unlock' && typeof msg.id==='string' && msg.id.length<60 && !msg.id.startsWith('interview-detail-')) {
      if (!room.unlocked.includes(msg.id)) room.unlocked.push(msg.id);
      if (boardEvidence.has(msg.id) && !room.boardPositions[msg.id]) { const n=Object.keys(room.boardPositions).length; room.boardPositions[msg.id]={x:55+(n%3)*315,y:55+Math.floor(n/3)*205}; }
      room.messages.push({system:true,text:player.name+' открыл(а) новый материал расследования.'});
      broadcast(room);
    } else if (msg.type==='scene-inspect' && typeof msg.id==='string') {
      const sceneClues={
        clock:{title:'Часы на каминной полке',text:'Заводная головка ослаблена, но на пыли вокруг корпуса виден чистый полукруг. Возможно, часы недавно снимали и возвращали на место.',kind:'evidence',unlock:'clocks'},
        glass:{title:'Бокал у края стола',text:'На стекле заметен след от ткани. Сам бокал не доказывает отравление: в напитке нет очевидных примесей. След может быть обычной попыткой стереть отпечатки.',kind:'evidence',unlock:'glass'},
        papers:{title:'Корзина с документами',text:'Под разорванными листами лежит целый лист с тем же водяным знаком. Кто-то мог торопиться уничтожить бумаги, но не всё попало в корзину.',kind:'evidence',unlock:'papers'},
        rug:{title:'Край ковра',text:'Ворс примят у ножки кресла. Это может быть след борьбы… или обычное место, где кресло стояло годами. Пока нет способа датировать след.',kind:'ambiguous'},
        window:{title:'Окно кабинета',text:'На внутренней стороне стекла есть влажный след ладони. При этом рама заперта изнутри. Возможно, кто-то проверял защёлку после дождя.',kind:'ambiguous'},
        door:{title:'Дверная ручка',text:'На металле заметна свежая полоса полироли. Это выглядит как попытка убрать отпечатки, но такую же полосу мог оставить персонал во время уборки.',kind:'evidence',unlock:'scene'},
        cigarette:{title:'Пепел у камина',text:'На ковре лежит тонкая полоска серого пепла. В доме курят как минимум двое. Пепел не позволяет установить, кто именно был в комнате.',kind:'decoy'},
        draft:{title:'Сквозняк у книжного шкафа',text:'За шкафом обнаружена щель в панели. Она похожа на тайный проход, но за ней только вентиляционный канал, который выходит в соседний коридор.',kind:'decoy'}
      };
      const clue=sceneClues[msg.id];
      if (!clue) return;
      if (!room.sceneFindings.some(x=>x.id===msg.id)) {
        const finding={id:msg.id,title:clue.title,text:clue.text,kind:clue.kind,by:player.name,at:Date.now()};
        room.sceneFindings.push(finding);
        if (clue.unlock && !room.unlocked.includes(clue.unlock)) {
          room.unlocked.push(clue.unlock);
          if (boardEvidence.has(clue.unlock) && !room.boardPositions[clue.unlock]) { const n=Object.keys(room.boardPositions).length; room.boardPositions[clue.unlock]={x:55+(n%3)*315,y:55+Math.floor(n/3)*205}; }
        }
        room.messages.push({system:true,text:player.name+' осмотрел(а): '+clue.title});
      }
      broadcast(room);
    } else if (msg.type==='scene-detail' && typeof msg.id==='string' && typeof msg.detailId==='string') {
      const detailMap={
        clock:{gear:{title:'Микрослед: заводная головка',text:'На ребре головки осталась свежая царапина. Она могла появиться, когда часы намеренно останавливали, но похожие следы бывают и от обычного завода.',kind:'ambiguous'},dust:{title:'Микрослед: пыль под часами',text:'Под задней ножкой пыль не нарушена. Часы могли не снимать целиком — возможно, стрелки переводили прямо на полке.',kind:'evidence'}},
        glass:{rim:{title:'Микрослед: край бокала',text:'На кромке виден тонкий след губной помады. Это не доказывает, кто пил из бокала: бокал могли передать другому человеку.',kind:'evidence'},cloth:{title:'Микрослед: волокно ткани',text:'На ножке зацепилась синяя нить. В доме есть несколько синих предметов одежды и обивки — без сравнения это слабая зацепка.',kind:'ambiguous'}},
        papers:{seal:{title:'Микрослед: водяной знак',text:'Водяной знак совпадает с бумагой из кабинета Виктора. Лист действительно из особняка, а не принесён извне.',kind:'evidence'},tear:{title:'Микрослед: рваный край',text:'Край разрыва совпадает с фрагментом в корзине. Документы уничтожали в спешке, но часть листа намеренно оставили целой.',kind:'evidence'}},
        door:{polish:{title:'Микрослед: полоса полироли',text:'Полироль нанесена поверх старого слоя пыли. Ручку недавно протирали, однако это мог сделать и персонал после обнаружения тела.',kind:'ambiguous'},scratch:{title:'Микрослед: царапина замка',text:'На внутренней стороне планки есть тонкая царапина. Она не похожа на след грубого взлома и сама по себе не подтверждает проникновение.',kind:'evidence'}},
        rug:{thread:{title:'Микрослед: нитка на ворсе',text:'В ворсе застряла бежевая нить. Цвет совпадает с обивкой кресла в кабинете — возможно, кресло просто двигали.',kind:'decoy'},dust:{title:'Микрослед: пыль у ножки',text:'Пыльный контур показывает, что кресло стояло здесь долго. Примятый ворс не обязательно связан с происшествием.',kind:'evidence'}},
        window:{water:{title:'Микрослед: капли на стекле',text:'Капли находятся с внутренней стороны. След ладони мог оставить человек, проверявший окно из комнаты.',kind:'ambiguous'},latch:{title:'Микрослед: защёлка',text:'На защёлке нет свежих царапин. Окно, вероятно, не открывали силой.',kind:'evidence'}},
        cigarette:{ash:{title:'Микрослед: структура пепла',text:'Пепел сухой и рассыпчатый. Он мог попасть на ковёр задолго до вечера преступления.',kind:'decoy'},paper:{title:'Микрослед: бумажная крошка',text:'В пепле есть крошечный фрагмент бумаги. Он слишком мал для определения текста или владельца.',kind:'ambiguous'}},
        draft:{grille:{title:'Микрослед: вентиляционная решётка',text:'На винтах одинаковый слой пыли — решётку давно не снимали. Тайного прохода здесь нет.',kind:'evidence'},scratch:{title:'Микрослед: царапины панели',text:'Царапины старые и покрыты лаком. Они не подтверждают, что панель открывали в ночь убийства.',kind:'decoy'}}
      };
      const clue=(room.sceneFindings||[]).find(x=>x.id===msg.id);
      const detail=detailMap[msg.id]&&detailMap[msg.id][msg.detailId];
      if (!clue || !detail) return;
      if (!room.sceneDetails.some(x=>x.id===msg.id&&x.detailId===msg.detailId)) room.sceneDetails.push({id:msg.id,detailId:msg.detailId,...detail,by:player.name,at:Date.now()});
      for (const [pair,rule] of Object.entries(detailInterviewRules)) {
        const [scene,details]=pair.split(':');
        const required=details.split('+');
        if (scene===msg.id && required.every(id=>room.sceneDetails.some(x=>x.id===scene&&x.detailId===id)) && !room.sceneInterviewUnlocks.includes(rule.key)) {
          room.sceneInterviewUnlocks.push(rule.key);
          room.messages.push({system:true,text:'Открыт дополнительный вопрос для допроса: '+rule.title});
        }
      }
      broadcast(room);
    } else if (msg.type==='interview-ask' && typeof msg.key==='string') {
      const rule=Object.values(detailInterviewRules).find(x=>x.key===msg.key);
      if (!rule || !room.sceneInterviewUnlocks.includes(rule.key)) return;
      const answerId='interview-detail-'+rule.key;
      if (!room.unlocked.includes(answerId)) {
        room.unlocked.push(answerId);
        room.messages.push({system:true,text:player.name+' получил(а) новое показание: '+rule.title});
      }
      broadcast(room);
    } else if (msg.type==='interview-present' && Number.isInteger(msg.suspect) && msg.suspect>=0 && msg.suspect<=4 && boardEvidence.has(msg.evidenceId) && room.unlocked.includes(msg.evidenceId)) {
      const key=msg.suspect+':'+msg.evidenceId;
      if (!room.presentations.some(x=>x.suspect===msg.suspect&&x.evidenceId===msg.evidenceId)) {
        const rule=evidencePresentationRules[key];
        const answer=rule?rule.answer:genericPresentationResponses[msg.suspect];
        const title=({scene:'Осмотр кабинета',glass:'Бокал',note:'Записка',clocks:'Часы',papers:'Документы',timeline:'Хронология'})[msg.evidenceId];
        const moodByPair={'0:glass':'tense','0:scene':'guarded','1:clocks':'anxious','1:timeline':'angry','2:papers':'guarded','2:note':'tense','3:scene':'tense','3:glass':'controlled','4:timeline':'anxious'};
        const mood=rule?(moodByPair[key]||'tense'):'guarded';
        const moodLabels={tense:'Напряжён',guarded:'Закрывается',anxious:'Нервничает',angry:'Раздражён',controlled:'Сдержан'};
        const presentation={suspect:msg.suspect,evidenceId:msg.evidenceId,evidenceTitle:title,tone:rule?rule.tone:'Подозреваемый не видит прямой связи между уликой и собой.',question:rule?rule.question:'Что вы можете сказать об этом материале?',answer,mood,moodLabel:moodLabels[mood],by:player.name,at:Date.now()};
        room.presentations.push(presentation);
        room.messages.push({system:true,text:player.name+' предъявил(а) улику «'+title+'» подозреваемому.'});
      }
      broadcast(room);
    } else if (msg.type==='board-move' && boardEvidence.has(msg.id) && msg.position && Number.isFinite(msg.position.x) && Number.isFinite(msg.position.y)) {
      room.boardPositions[msg.id]={x:Math.max(0,Math.min(780,Math.round(msg.position.x))),y:Math.max(0,Math.min(570,Math.round(msg.position.y)))}; broadcast(room);
    } else if (msg.type==='board-link' && boardEvidence.has(msg.from) && boardEvidence.has(msg.to) && msg.from!==msg.to && room.unlocked.includes(msg.from) && room.unlocked.includes(msg.to)) {
      const exists=room.boardLinks.some(link=>(link.from===msg.from&&link.to===msg.to)||(link.from===msg.to&&link.to===msg.from));
      if (!exists && room.boardLinks.length<40) {
        room.boardLinks.push({from:msg.from,to:msg.to});
        const pair=[msg.from,msg.to].sort().join(':');
        const rules={
          'clocks:timeline':{id:'time-trap',title:'Временная ловушка',text:'Остановившиеся часы нельзя считать точным временем смерти. Показания нужно проверять по независимым событиям вечера.'},
          'note:papers':{id:'hidden-motive',title:'Секрет старых документов',text:'Записка и разорванные бумаги связаны одной тайной: Виктор собирался раскрыть незаконную передачу прав и кому-то это было опасно.'},
          'glass:scene':{id:'second-guest',title:'В кабинете ждали гостя',text:'Второй бокал и обстановка кабинета указывают, что Виктор ожидал посетителя. Нужно выяснить, кто мог прийти незамеченным.'}
        };
        const finding=rules[pair];
        if(finding && !room.discoveries.some(d=>d.id===finding.id)){
          room.discoveries.push(finding);
          room.messages.push({system:true,text:'Открыта новая дедукция: '+finding.title});
        }
      }
      broadcast(room);
    } else if (msg.type==='board-unlink' && boardEvidence.has(msg.from) && boardEvidence.has(msg.to)) {
      room.boardLinks=room.boardLinks.filter(link=>!((link.from===msg.from&&link.to===msg.to)||(link.from===msg.to&&link.to===msg.from))); broadcast(room);
    } else if (msg.type==='note' && typeof msg.text==='string') {
      room.notes=msg.text.slice(0,5000); broadcast(room);
    } else if (msg.type==='chat' && typeof msg.text==='string' && msg.text.trim()) {
      room.messages.push({name:player.name,text:msg.text.trim().slice(0,500),at:Date.now()}); room.messages=room.messages.slice(-100); broadcast(room);
    } else if (msg.type==='accuse' && typeof msg.suspect==='string') {
      const enoughFindings=room.discoveries.length===3;
      const finalStatement=room.unlocked.includes('interview-2-4');
      const solved=enoughFindings && finalStatement && msg.suspect==='Вера';
      const result=!enoughFindings||!finalStatement?'incomplete':(solved?'solved':'wrong');
      const feedback=result==='solved'
        ?'ДЕЛО РАСКРЫТО. Вера скрывала подделку архивных документов. Виктор собирался раскрыть её роль в незаконной передаче прав. Она пришла в кабинет под видом последнего рабочего визита, а остановившиеся часы должны были запутать время происшествия. Её выдали документы, ложное алиби и противоречия в показаниях.'
        :result==='incomplete'
          ?'У вас пока недостаточно доказательств. Найдите все три дедукции на доске и задайте Вере дополнительный вопрос о старых документах.'
          :'ВЕРСИЯ НЕ ПОДТВЕРДИЛАСЬ. Один из подозреваемых может казаться виновным, но собранные доказательства указывают на другую цепочку событий. Пересмотрите связи и показания.';
      room.accusation={suspect:msg.suspect,reason:String(msg.reason||'').slice(0,1500),by:player.name,at:Date.now(),result,feedback}; broadcast(room);
    } else if (msg.type==='call-start') {
      if (!room.activeCall && !room.callStarted) startCall(room);
    } else if (msg.type==='call-answer') {
      if (room.activeCall && room.activeCall.status==='ringing') { room.activeCall.status='active'; room.activeCall.answeredBy=player.name; for (const p of room.players.values()) send(p.ws,{type:'call-accepted',call:room.activeCall,playerId:player.id}); }
    } else if (msg.type==='call-end') {
      if (room.activeCall) { room.activeCall=null; for (const p of room.players.values()) send(p.ws,{type:'call-ended'}); }
    } else if (msg.type==='reset') {
      room.unlocked=['briefing']; room.notes=''; room.messages=[]; room.accusation=null; room.boardPositions={}; room.boardLinks=[]; room.discoveries=[]; room.sceneFindings=[]; room.sceneDetails=[]; room.sceneInterviewUnlocks=[]; room.presentations=[]; broadcast(room);
    }
  });
  ws.on('close',()=>{ const room=ws.room; if(room){room.players.delete(ws.playerId); if(room.players.size===0) rooms.delete(room.code); else broadcast(room);} });
});
function startCall(room) {
  if (room.callStarted || room.players.size < 1) return;
  room.callStarted=true;
  room.activeCall={id:crypto.randomUUID(),name:'Александр Воронов',label:'Неизвестный свидетель',status:'ringing'};
  for (const p of room.players.values()) send(p.ws,{type:'call-incoming',call:room.activeCall});
  setTimeout(()=>{ if(room.activeCall && room.activeCall.status!=='active'){ room.activeCall=null; for(const p of room.players.values()) send(p.ws,{type:'call-missed'}); } },30000);
}
function join(ws,room,name,telegramId=null) {
  const id=crypto.randomUUID(); const clean=String(name||'Следователь').trim().slice(0,24)||'Следователь';
  ws.room=room; ws.playerId=id; const isHost=!room.hostId; if(isHost)room.hostId=id; room.players.set(id,{id,name:clean,telegramId,ws,ready:false});
  send(ws,{type:'joined',id,name:clean,code:room.code}); broadcast(room);

}
(async () => {
  try { const ready=await initializeDatabase(); if(ready) console.log('PostgreSQL ready.'); else console.warn('DATABASE_URL is missing; payment features remain disabled.'); }
  catch (error) { databaseReady=false; console.error('PostgreSQL initialization failed:', error.message); }
  server.listen(PORT,'0.0.0.0',()=>{
    console.log('Last Witness listening on '+PORT);
    configureTelegramWebhook();
  });
})();
