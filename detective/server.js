const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = process.env.PORT || 10000;
const rooms = new Map();

const CASE = {
  title: 'Последний свидетель',
  subtitle: 'Дело №001 · Особняк Серебряковых',
  briefing: '14 ноября. В 22:10 в личном кабинете загородного особняка найден мёртвым Виктор Серебряков, 58 лет, коллекционер редких рукописей. Дверь была заперта, окно закрыто изнутри. Предварительное время смерти — с 21:20 до 21:55. Пятеро находившихся в доме людей утверждают, что не имеют отношения к его смерти.',
  victim: 'Виктор Серебряков, 58 лет',
  suspects: [
    {id:'elena',name:'Елена Серебрякова',role:'Жена',age:52,summary:'Брак длился 22 года. Последние месяцы супруги часто ссорились. По слухам, Виктор собирался изменить завещание.',alibi:'Говорит, что с 21:15 до 22:00 находилась в зимнем саду и читала.',questions:[
      {q:'Как прошёл ваш вечер?',a:'Я почти не видела Виктора. После ужина ушла в зимний сад. Мне нужно было побыть одной.'},
      {q:'Вы ссорились с мужем?',a:'Да, мы спорили из-за его решения переписать завещание. Но я не желала ему смерти.'},
      {q:'Когда вы в последний раз видели Виктора живым?',a:'Около 21:10. Он шёл в кабинет и выглядел очень раздражённым.'}
    ]},
    {id:'mikhail',name:'Михаил',role:'Племянник',age:31,summary:'Имел крупные долги. Виктор неоднократно отказывался помогать ему финансово.',alibi:'Утверждает, что курил на задней террасе с 21:20 до 21:50.',questions:[
      {q:'Зачем вы приехали к дяде?',a:'Он сам пригласил меня. Хотел обсудить семейные документы.'},
      {q:'У вас были долги?',a:'Были. Я просил у дяди денег, но он отказал. Это не делает меня убийцей.'},
      {q:'Вы покидали террасу?',a:'Нет. Почти весь вечер был на улице. Вернулся, когда услышал шум в доме.'}
    ]},
    {id:'vera',name:'Вера',role:'Архивариус',age:44,summary:'Работала у Виктора 11 лет. Имела доступ к документам и личному кабинету.',alibi:'Говорит, что с 21:00 разбирала архив в комнате каталогов.',questions:[
      {q:'Что вы делали вечером?',a:'Разбирала опись новых рукописей. Виктор просил закончить каталог к утру.'},
      {q:'Что за документы нашли в корзине?',a:'Не знаю. Виктор часто уничтожал черновики. Я не проверяла корзину.'},
      {q:'Вы знали о новом завещании?',a:'Я готовила для него бумаги, но содержание завещания мне неизвестно.'}
    ]},
    {id:'doctor',name:'Доктор Орлов',role:'Семейный врач',age:56,summary:'Давний друг семьи. Виктор недавно узнал неприятную историю из его прошлого.',alibi:'Утверждает, что был в гостевой комнате и разговаривал по телефону.',questions:[
      {q:'Когда вы видели Виктора?',a:'После ужина, примерно в 20:50. Он жаловался на усталость.'},
      {q:'Что за история из прошлого?',a:'Старое недоразумение. Оно не имеет отношения к этой трагедии.'},
      {q:'Вы заходили в кабинет?',a:'Нет. У меня не было причин туда идти.'}
    ]},
    {id:'anton',name:'Антон',role:'Водитель',age:39,summary:'Работал в особняке семь лет. Утверждает, что вечером не поднимался на второй этаж.',alibi:'Говорит, что проверял автомобиль в гараже с 21:00 до 22:00.',questions:[
      {q:'Где вы были вечером?',a:'В гараже. Проверял машину перед завтрашней поездкой.'},
      {q:'Вы поднимались на второй этаж?',a:'Нет, весь вечер провёл внизу или в гараже.'},
      {q:'Вы слышали что-нибудь необычное?',a:'Около половины десятого услышал хлопок, но решил, что это закрылась дверь.'}
    ]}
  ],
  evidence: [
    {id:'glass',name:'Бокал на столе',kind:'Осмотр кабинета',teaser:'На столе стоит бокал с остатками напитка.',detail:'На стенках бокала заметны следы двух разных отпечатков. Экспресс-анализ не выявил в напитке посторонних веществ. Бокал мог принадлежать Виктору, но второй человек также держал его в руках.'},
    {id:'note',name:'Обрывок записки',kind:'Документ',teaser:'На ковре найден клочок бумаги.',detail:'На клочке сохранилась фраза: «Ты не должен был этого делать». Бумага вырвана из блокнота с водяным знаком канцелярии особняка. Почерк пока не установлен.'},
    {id:'watch',name:'Остановившиеся часы',kind:'Предмет',teaser:'Каминные часы остановились на 21:35.',detail:'Механизм исправен. Часы остановились не из-за поломки: кто-то вынул заводную головку. Это могло быть сделано намеренно, чтобы создать ложную отметку времени.'},
    {id:'papers',name:'Разорванные документы',kind:'Документ',teaser:'В корзине лежат разорванные листы.',detail:'Фрагменты относятся к финансовым документам. На одном читается название частного фонда «Север». Несколько листов были разорваны недавно, но не сожжены.'},
    {id:'door',name:'Ручка двери',kind:'Следы',teaser:'На ручке обнаружены отпечатки нескольких человек.',detail:'Есть отпечатки Виктора, Елены и ещё одного человека. Частичный след не позволяет сразу установить владельца. Отсутствие отпечатков не доказывает, что человек не касался ручки.'},
    {id:'diary',name:'Ежедневник Виктора',kind:'Запись',teaser:'Последняя запись сделана в день убийства.',detail:'Запись: «Сегодня вечером я наконец узнаю, кто меня обманывал. В 21:30 всё закончится». Чернила свежие. На соседней странице вырван лист.'},
    {id:'key',name:'Ключ от кабинета',kind:'Предмет',teaser:'Запасной ключ найден в ящике консьержа.',detail:'Ключ открывает кабинет снаружи. На ключе нет свежих следов грязи или повреждений. Значит, запертая дверь сама по себе не доказывает, что убийца не мог выйти.'},
    {id:'log',name:'Журнал телефонных звонков',kind:'Запись',teaser:'Распечатка вызовов домашней линии.',detail:'В 21:42 из кабинета был сделан короткий исходящий вызов на внутренний номер комнаты каталогов. Разговор длился 18 секунд.'}
  ],
  timeline: [
    {time:'20:50',text:'Доктор Орлов, по его словам, разговаривал с Виктором после ужина.'},
    {time:'21:10',text:'Елена утверждает, что видела Виктора направляющимся в кабинет.'},
    {time:'21:30',text:'В ежедневнике Виктора указано: «В 21:30 всё закончится».'},
    {time:'21:35',text:'Каминные часы остановлены на этом времени.'},
    {time:'21:42',text:'Из кабинета совершён звонок в комнату каталогов.'},
    {time:'22:10',text:'Тело обнаружено. Дверь кабинета заперта.'}
  ]
};

const SOLUTION = { culprit:'vera', method:'Виктор был убит до обнаружения тела; запертая дверь и остановившиеся часы должны были создать ложную временную линию. Звонок в комнату каталогов связывает кабинет с архивариусом.', motive:'Виктор обнаружил подлог в документах фонда «Север» и собирался разоблачить человека, имевшего доступ к архиву и финансовым бумагам.', explanation:'Ключевая связка — звонок из кабинета в комнату каталогов в 21:42, разорванные документы фонда и противоречия в показаниях о доступе к кабинету. Это дело требует сопоставления всех улик, а не одного случайного предмета.' };

function publicState(room) {
  return {code:room.code,players:[...room.players.values()].map(p=>({id:p.id,name:p.name,online:p.online})),evidenceFound:room.evidenceFound,interviews:room.interviews,notes:room.notes,accusation:room.accusation,createdAt:room.createdAt};
}
function send(ws,obj){ if(ws.readyState===WebSocket.OPEN) ws.send(JSON.stringify(obj)); }
function broadcast(room){const msg=JSON.stringify({type:'state',state:publicState(room)});for(const ws of room.sockets)if(ws.readyState===WebSocket.OPEN)ws.send(msg);}
function code(){let s='';do{s=Math.random().toString(36).slice(2,7).toUpperCase()}while(rooms.has(s));return s;}
const server=http.createServer((req,res)=>{
  if(req.url==='/health'){res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify({ok:true,rooms:rooms.size}));}
  let file=req.url==='/'?'/index.html':decodeURIComponent(req.url.split('?')[0]);
  const full=path.join(__dirname,'public',file);
  if(!full.startsWith(path.join(__dirname,'public'))){res.writeHead(403);return res.end('Forbidden');}
  fs.readFile(full,(err,data)=>{if(err){res.writeHead(404);return res.end('Not found');}const ext=path.extname(full);res.writeHead(200,{'content-type':ext==='.html'?'text/html; charset=utf-8':ext==='.css'?'text/css': 'text/javascript; charset=utf-8'});res.end(data);});
});
const wss=new WebSocketServer({server,path:'/ws'});
wss.on('connection',ws=>{
  let room=null,player=null;
  ws.on('message',raw=>{
    let m;try{m=JSON.parse(raw)}catch{return;}
    if(m.type==='create'||m.type==='join'){
      const name=String(m.name||'Следователь').trim().slice(0,24)||'Следователь';
      if(m.type==='create'){
        const c=code();room={code:c,players:new Map(),sockets:new Set(),evidenceFound:[],interviews:{},notes:[],accusation:null,createdAt:Date.now()};rooms.set(c,room);
      }else{room=rooms.get(String(m.code||'').toUpperCase());if(!room)return send(ws,{type:'error',message:'Комната не найдена. Проверьте код.'});}
      const id=String(m.playerId||Math.random().toString(36).slice(2));
      player={id,name,online:true};room.players.set(id,player);room.sockets.add(ws);
      send(ws,{type:'joined',playerId:id,case:CASE,state:publicState(room)});broadcast(room);return;
    }
    if(!room||!player)return;
    if(m.type==='findEvidence'&&CASE.evidence.some(e=>e.id===m.id)){
      if(!room.evidenceFound.includes(m.id))room.evidenceFound.push(m.id);
    }else if(m.type==='interview'&&CASE.suspects.some(s=>s.id===m.suspectId)){
      const suspect=CASE.suspects.find(s=>s.id===m.suspectId),q=suspect.questions[m.questionIndex];
      if(q)room.interviews[m.suspectId+':'+m.questionIndex]=true;
    }else if(m.type==='note'){
      const value=String(m.text||'').trim().slice(0,500);if(value)room.notes.push({id:Math.random().toString(36).slice(2),player:player.name,text:value,at:Date.now()});
    }else if(m.type==='accuse'&&!room.accusation){
      const correct=m.suspectId===SOLUTION.culprit;
      room.accusation={suspectId:m.suspectId,correct,submittedBy:player.name,at:Date.now()};
      send(ws,{type:'verdict',correct,solution:SOLUTION});
    }
    broadcast(room);
  });
  ws.on('close',()=>{if(room&&player){player.online=false;room.sockets.delete(ws);broadcast(room);}});
});
server.listen(PORT,'0.0.0.0',()=>console.log('Detective Duo listening on '+PORT));
