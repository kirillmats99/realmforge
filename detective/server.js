const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const crypto = require('crypto');

const PORT = process.env.PORT || 10000;
const ROOT = path.join(__dirname, 'public');
const rooms = new Map();
const tokenHits = new Map();
const boardEvidence = new Set(['scene','glass','note','clocks','papers','timeline']);
const detailInterviewRules = {
  'clock:gear+dust': {key:'clock', suspect:1, title:'Повторная проверка времени', question:'Вы сказали, что ориентировались на часы в бильярдной. Почему на заводной головке каминных часов свежая царапина, а пыль под ними не нарушена?', answer:'Я не трогал каминные часы. В бильярдной часы действительно отставали, но я этого не заметил. Если время в моих словах не сходится, значит, я ошибся — или кто-то хочет, чтобы вы думали, будто я был в кабинете.'},
  'papers:seal+tear': {key:'papers', suspect:2, title:'Проверка архивной бумаги', question:'Водяной знак подтверждает происхождение листа, а разрыв совпадает с фрагментом из корзины. Кто имел доступ к этому комплекту документов?', answer:'Доступ был у меня и у Виктора. Но комплект выдавался по журналу. Я не стала бы уничтожать оригинал: если бы хотела скрыть документ, я бы не оставила целый лист прямо под обрывками.'},
  'glass:cloth+rim': {key:'glass', suspect:0, title:'След на бокале', question:'На бокале остался след помады, а на ножке — синее волокно. Вы узнаёте эти следы или сам бокал?', answer:'Я пользовалась похожими бокалами, но не могу утверждать, что именно этим. Синяя ткань могла быть от салфетки или одежды любого гостя. Не превращайте совпадение в доказательство.'}
};
const mime = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'application/javascript; charset=utf-8', '.json':'application/json; charset=utf-8', '.png':'image/png', '.svg':'image/svg+xml' };

const server = http.createServer(async (req, res) => {
  if (req.url === '/health') { res.writeHead(200, {'content-type':'application/json'}); return res.end(JSON.stringify({ok:true, rooms:rooms.size})); }
  let pathname = decodeURIComponent((req.url || '/').split('?')[0]);
  if (pathname === '/') pathname = '/index.html';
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
function snapshot(room) { return {type:'state', code:room.code, players:[...room.players.values()].map(p=>({id:p.id,name:p.name,ready:p.ready})), hostId:room.hostId, started:room.started, sceneIndex:room.sceneIndex, introComplete:room.introComplete, unlocked:room.unlocked, notes:room.notes, messages:room.messages.slice(-60), accusation:room.accusation, boardPositions:room.boardPositions, boardLinks:room.boardLinks, discoveries:room.discoveries, sceneFindings:room.sceneFindings, sceneDetails:room.sceneDetails, sceneInterviewUnlocks:room.sceneInterviewUnlocks, createdAt:room.createdAt}; }
function broadcast(room) { const state=snapshot(room); for (const p of room.players.values()) send(p.ws,state); }
wss.on('connection', ws => {
  ws.on('message', raw => {
    let msg; try { msg=JSON.parse(raw.toString()); } catch { return; }
    if (msg.type === 'create') {
      let code; do { code=String(100000+Math.floor(Math.random()*900000)); } while (rooms.has(code));
      const room={code,players:new Map(),hostId:null,started:false,sceneIndex:0,introComplete:false,unlocked:['briefing'],notes:'',messages:[],accusation:null,boardPositions:{},boardLinks:[],discoveries:[],sceneFindings:[],sceneDetails:[],sceneInterviewUnlocks:[],createdAt:Date.now(),callTimer:null,callStarted:false,activeCall:null};
      rooms.set(code,room); join(ws,room,msg.name); return;
    }
    if (msg.type === 'join') {
      const room=rooms.get(String(msg.code||'').trim());
      if (!room) return send(ws,{type:'error',message:'Комната не найдена. Проверьте код.'});
      if (room.players.size>=2) return send(ws,{type:'error',message:'В комнате уже два игрока.'});
      join(ws,room,msg.name); return;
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
      if (players.length!==2) return send(ws,{type:'error',message:'Сначала дождитесь второго игрока.'});
      if (!players.every(p=>p.ready)) return send(ws,{type:'error',message:'Оба игрока должны подтвердить готовность.'});
      room.started=true; room.sceneIndex=0; room.introComplete=false; broadcast(room);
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
      room.unlocked=['briefing']; room.notes=''; room.messages=[]; room.accusation=null; room.boardPositions={}; room.boardLinks=[]; room.discoveries=[]; room.sceneFindings=[]; room.sceneDetails=[]; room.sceneInterviewUnlocks=[]; broadcast(room);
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
function join(ws,room,name) {
  const id=crypto.randomUUID(); const clean=String(name||'Следователь').trim().slice(0,24)||'Следователь';
  ws.room=room; ws.playerId=id; const isHost=!room.hostId; if(isHost)room.hostId=id; room.players.set(id,{id,name:clean,ws,ready:false});
  send(ws,{type:'joined',id,name:clean,code:room.code}); broadcast(room);

}
server.listen(PORT,'0.0.0.0',()=>console.log('Last Witness listening on '+PORT));
