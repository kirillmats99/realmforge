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
  if (req.url === '/api/voice-token' && req.method === 'POST') {
    res.setHeader('Cache-Control','no-store');
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const hits = (tokenHits.get(ip) || []).filter(t => now - t < 10 * 60 * 1000);
    if (hits.length >= 8) { res.writeHead(429, {'content-type':'application/json'}); return res.end(JSON.stringify({error:'Слишком много попыток. Попробуйте позже.'})); }
    hits.push(now); tokenHits.set(ip,hits);
    if (!process.env.OPENAI_API_KEY) { res.writeHead(503, {'content-type':'application/json'}); return res.end(JSON.stringify({error:'Голосовой ИИ ещё не подключён. Нужен OPENAI_API_KEY в Render.'})); }
    let body='';
    req.on('data', chunk => { body += chunk; if (body.length > 4096) req.destroy(); });
    req.on('end', async () => {
      try {
        const input=JSON.parse(body || '{}');
        const room=rooms.get(String(input.code || '').trim());
        if (!room || room.players.size < 1) { res.writeHead(403, {'content-type':'application/json'}); return res.end(JSON.stringify({error:'Комната не найдена или в ней нет игроков.'})); }
        const instructions = [
          'Ты — Александр Воронов, мужчина около 40 лет, важный свидетель по делу об убийстве Виктора Серебрякова в загородном особняке.',
          'Ты звонишь двум детективам неожиданно. Говори только по-русски, естественно, сдержанно и напряжённо, как живой человек в детективном триллере.',
          'Ты знаешь только следующее: Виктор собирался раскрыть старую тайну, в доме были Елена, Михаил, Вера, доктор Орлов и водитель Антон; смерть произошла вечером 14 ноября. Не выдумывай факты, которых нет в этих сведениях, и не объявляй никого убийцей без доказательств.',
          'У тебя есть личная причина бояться огласки, но раскрывай сведения постепенно. Отвечай на вопросы, можешь уклоняться, нервничать и задавать встречные вопросы. Не говори, что ты ИИ или языковая модель. Не произноси длинные монологи; поддерживай разговор.'
        ].join(' ');
        const response=await fetch('https://api.openai.com/v1/realtime/client_secrets',{
          method:'POST',
          headers:{'Authorization':'Bearer '+process.env.OPENAI_API_KEY,'Content-Type':'application/json'},
          body:JSON.stringify({expires_after:{anchor:'created_at',seconds:600},session:{type:'realtime',model:'gpt-realtime-2.1',instructions,audio:{output:{voice:'marin'},input:{transcription:{model:'gpt-4o-mini-transcribe'},turn_detection:{type:'server_vad'}}}}})
        });
        const data=await response.json();
        if (!response.ok) { console.error('Realtime token error',response.status,data); res.writeHead(502, {'content-type':'application/json'}); return res.end(JSON.stringify({error:'Не удалось подключить голосовой сервис. Проверьте API-ключ и доступ к Realtime API.'})); }
        res.writeHead(200, {'content-type':'application/json'}); res.end(JSON.stringify({value:data.value,expires_at:data.expires_at}));
      } catch (e) { console.error('Voice token error',e); if (!res.headersSent) { res.writeHead(400, {'content-type':'application/json'}); res.end(JSON.stringify({error:'Не удалось подготовить звонок.'})); } }
    });
    return;
  }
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
      html=html.replace('</body>', '<script src="/voice.js"></script></body>');
      return res.end(html);
    }
    res.end(data);
  });
});
const wss = new WebSocketServer({ server });
function send(ws, data) { if (ws.readyState === 1) ws.send(JSON.stringify(data)); }
function snapshot(room) { return {type:'state', code:room.code, players:[...room.players.values()].map(p=>({id:p.id,name:p.name})), unlocked:room.unlocked, notes:room.notes, messages:room.messages.slice(-60), accusation:room.accusation, boardPositions:room.boardPositions, boardLinks:room.boardLinks, createdAt:room.createdAt}; }
function broadcast(room) { const state=snapshot(room); for (const p of room.players.values()) send(p.ws,state); }
wss.on('connection', ws => {
  ws.on('message', raw => {
    let msg; try { msg=JSON.parse(raw.toString()); } catch { return; }
    if (msg.type === 'create') {
      let code; do { code=String(100000+Math.floor(Math.random()*900000)); } while (rooms.has(code));
      const room={code,players:new Map(),unlocked:['briefing'],notes:'',messages:[],accusation:null,boardPositions:{},boardLinks:[],createdAt:Date.now(),callTimer:null,callStarted:false,activeCall:null};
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
    if (msg.type==='unlock' && typeof msg.id==='string' && msg.id.length<60) {
      if (!room.unlocked.includes(msg.id)) room.unlocked.push(msg.id);
      if (boardEvidence.has(msg.id) && !room.boardPositions[msg.id]) { const n=Object.keys(room.boardPositions).length; room.boardPositions[msg.id]={x:55+(n%3)*315,y:55+Math.floor(n/3)*205}; }
      room.messages.push({system:true,text:player.name+' открыл(а) новый материал расследования.'});
      broadcast(room);
    } else if (msg.type==='board-move' && boardEvidence.has(msg.id) && msg.position && Number.isFinite(msg.position.x) && Number.isFinite(msg.position.y)) {
      room.boardPositions[msg.id]={x:Math.max(0,Math.min(780,Math.round(msg.position.x))),y:Math.max(0,Math.min(570,Math.round(msg.position.y)))}; broadcast(room);
    } else if (msg.type==='board-link' && boardEvidence.has(msg.from) && boardEvidence.has(msg.to) && msg.from!==msg.to) {
      const exists=room.boardLinks.some(link=>(link.from===msg.from&&link.to===msg.to)||(link.from===msg.to&&link.to===msg.from));
      if (!exists && room.boardLinks.length<40) room.boardLinks.push({from:msg.from,to:msg.to}); broadcast(room);
    } else if (msg.type==='board-unlink' && boardEvidence.has(msg.from) && boardEvidence.has(msg.to)) {
      room.boardLinks=room.boardLinks.filter(link=>!((link.from===msg.from&&link.to===msg.to)||(link.from===msg.to&&link.to===msg.from))); broadcast(room);
    } else if (msg.type==='note' && typeof msg.text==='string') {
      room.notes=msg.text.slice(0,5000); broadcast(room);
    } else if (msg.type==='chat' && typeof msg.text==='string' && msg.text.trim()) {
      room.messages.push({name:player.name,text:msg.text.trim().slice(0,500),at:Date.now()}); room.messages=room.messages.slice(-100); broadcast(room);
    } else if (msg.type==='accuse' && typeof msg.suspect==='string') {
      room.accusation={suspect:msg.suspect,reason:String(msg.reason||'').slice(0,1500),by:player.name,at:Date.now()}; broadcast(room);
    } else if (msg.type==='call-start') {
      if (!room.activeCall && !room.callStarted) startCall(room);
    } else if (msg.type==='call-answer') {
      if (room.activeCall && room.activeCall.status==='ringing') { room.activeCall.status='active'; room.activeCall.answeredBy=player.name; for (const p of room.players.values()) send(p.ws,{type:'call-accepted',call:room.activeCall,playerId:player.id}); }
    } else if (msg.type==='call-end') {
      if (room.activeCall) { room.activeCall=null; for (const p of room.players.values()) send(p.ws,{type:'call-ended'}); }
    } else if (msg.type==='reset') {
      room.unlocked=['briefing']; room.notes=''; room.messages=[]; room.accusation=null; room.boardPositions={}; room.boardLinks=[]; broadcast(room);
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
  ws.room=room; ws.playerId=id; room.players.set(id,{id,name:clean,ws});
  send(ws,{type:'joined',id,name:clean,code:room.code}); broadcast(room);
  if(room.players.size===2 && !room.callStarted && !room.callTimer) room.callTimer=setTimeout(()=>startCall(room),45000);
}
server.listen(PORT,'0.0.0.0',()=>console.log('Last Witness listening on '+PORT));
