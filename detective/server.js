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
function snapshot(room) { return {type:'state', code:room.code, players:[...room.players.values()].map(p=>({id:p.id,name:p.name,ready:p.ready})), hostId:room.hostId, started:room.started, sceneIndex:room.sceneIndex, introComplete:room.introComplete, unlocked:room.unlocked, notes:room.notes, messages:room.messages.slice(-60), accusation:room.accusation, boardPositions:room.boardPositions, boardLinks:room.boardLinks, discoveries:room.discoveries, sceneFindings:room.sceneFindings, createdAt:room.createdAt}; }
function broadcast(room) { const state=snapshot(room); for (const p of room.players.values()) send(p.ws,state); }
wss.on('connection', ws => {
  ws.on('message', raw => {
    let msg; try { msg=JSON.parse(raw.toString()); } catch { return; }
    if (msg.type === 'create') {
      let code; do { code=String(100000+Math.floor(Math.random()*900000)); } while (rooms.has(code));
      const room={code,players:new Map(),hostId:null,started:false,sceneIndex:0,introComplete:false,unlocked:['briefing'],notes:'',messages:[],accusation:null,boardPositions:{},boardLinks:[],discoveries:[],sceneFindings:[],createdAt:Date.now(),callTimer:null,callStarted:false,activeCall:null};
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
    } else if (msg.type==='unlock' && typeof msg.id==='string' && msg.id.length<60) {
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
      room.unlocked=['briefing']; room.notes=''; room.messages=[]; room.accusation=null; room.boardPositions={}; room.boardLinks=[]; room.discoveries=[]; room.sceneFindings=[]; broadcast(room);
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
