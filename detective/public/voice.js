(() => {
  const style = document.createElement('style');
  style.textContent = '#lw-call-launch{position:fixed;right:14px;bottom:14px;z-index:9000;background:linear-gradient(110deg,#b87926,#f3bd55);color:#1b1005;border:1px solid #ffdc8d;border-radius:999px;padding:13px 18px;font-weight:bold;box-shadow:0 5px 25px #000b}#lw-call-overlay{position:fixed;inset:0;z-index:9100;display:none;align-items:center;justify-content:center;padding:18px;background:rgba(0,0,0,.88);backdrop-filter:blur(10px);font-family:Georgia,serif;color:#f4ead6}#lw-call-overlay.open{display:flex}#lw-call-card{width:min(420px,100%);border:1px solid #c89a50;border-radius:16px;padding:25px 20px;background:linear-gradient(145deg,#211910,#0e1013);box-shadow:0 20px 70px #000}.lw-call-kicker{font:11px Arial;letter-spacing:.18em;color:#e5b45e;text-transform:uppercase;text-align:center}#lw-call-card h2{text-align:center;color:#f3d9a8;margin:14px 0 4px;font-size:26px}#lw-call-status{text-align:center;color:#c0ad8e;font:13px Arial;min-height:20px}#lw-call-actions{display:flex;gap:12px;justify-content:center;margin-top:24px}#lw-call-actions button{border:0;border-radius:999px;padding:13px 17px;color:white;font:bold 14px Arial;min-width:110px}#lw-call-answer{background:#16834b}#lw-call-decline,#lw-call-end{background:#b42332}#lw-call-transcript{margin-top:16px;max-height:130px;overflow:auto;color:#d7c6a7;font:12px/1.5 Arial}#lw-call-pulse{width:74px;height:74px;border-radius:50%;margin:18px auto;background:#42301b;display:grid;place-items:center;font-size:30px;box-shadow:0 0 0 0 #e5b45e66;animation:lwPulse 1.7s infinite}@keyframes lwPulse{70%{box-shadow:0 0 0 22px #e5b45e00}100%{box-shadow:0 0 0 0 #e5b45e00}}';
  document.head.appendChild(style);
  const launch=document.createElement('button'); launch.id='lw-call-launch'; launch.textContent='☎ Позвонить свидетелю'; launch.style.display='none'; document.body.appendChild(launch);
  const overlay=document.createElement('div'); overlay.id='lw-call-overlay';
  overlay.innerHTML='<div id="lw-call-card"><div class="lw-call-kicker">Входящий вызов · Дело №001</div><div id="lw-call-pulse">☎</div><h2 id="lw-call-name">Александр Воронов</h2><div id="lw-call-status">Звонит вам…</div><div id="lw-call-transcript"></div><div id="lw-call-actions"><button id="lw-call-answer">Ответить</button><button id="lw-call-decline">Отклонить</button><button id="lw-call-end" style="display:none">Завершить</button></div></div>';
  document.body.appendChild(overlay);
  const $=id=>document.getElementById(id);
  let currentCall=null,pc=null,stream=null,channel=null,audio=null,connected=false;
  const send=data=>{const ws=window.lastWitnessSocket;if(ws&&ws.readyState===1)ws.send(JSON.stringify(data));};
  const show=(status,ringing=false)=>{$('lw-call-status').textContent=status;$('lw-call-answer').style.display=ringing?'':'none';$('lw-call-decline').style.display=ringing?'':'none';$('lw-call-end').style.display=ringing?'none':'';overlay.classList.add('open');};
  const closeMedia=()=>{if(channel){try{channel.close()}catch{}channel=null;}if(pc){try{pc.close()}catch{}pc=null;}if(stream){stream.getTracks().forEach(t=>t.stop());stream=null;}if(audio){audio.srcObject=null;audio.remove();audio=null;}connected=false;};
  const endCall=()=>{closeMedia();currentCall=null;overlay.classList.remove('open');send({type:'call-end'});};
  const addTranscript=line=>{const p=document.createElement('div');p.textContent=line;$('lw-call-transcript').appendChild(p);$('lw-call-transcript').scrollTop=$('lw-call-transcript').scrollHeight;};
  async function connectVoice(){
    try{
      $('lw-call-status').textContent='Подключаем микрофон…';
      const code=document.getElementById('codeText')?.textContent?.replace(/\D/g,'')||'';
      const tokenRes=await fetch('/api/voice-token',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code})});
      const tokenData=await tokenRes.json();if(!tokenRes.ok)throw new Error(tokenData.error||'Ошибка голосового сервиса');
      stream=await navigator.mediaDevices.getUserMedia({audio:true});pc=new RTCPeerConnection();
      audio=document.createElement('audio');audio.autoplay=true;audio.playsInline=true;document.body.appendChild(audio);
      pc.ontrack=e=>{audio.srcObject=e.streams[0];audio.play().catch(()=>{});};stream.getTracks().forEach(t=>pc.addTrack(t,stream));
      channel=pc.createDataChannel('oai-events');
      channel.onopen=()=>{connected=true;$('lw-call-status').textContent='На линии · говорите, вас слышат';$('lw-call-pulse').style.animation='none';channel.send(JSON.stringify({type:'response.create',response:{instructions:'Начни разговор сам. Представься Александром Вороновым и скажи, что звонишь по делу Виктора Серебрякова. Не раскрывай сразу всё.'}}));};
      channel.onmessage=e=>{try{const m=JSON.parse(e.data);if(m.type==='response.output_audio_transcript.done'&&m.transcript)addTranscript('Воронов: '+m.transcript);if(m.type==='conversation.item.input_audio_transcription.completed'&&m.transcript)addTranscript('Вы: '+m.transcript);if(m.type==='error')$('lw-call-status').textContent='Ошибка голосового соединения';}catch{}};
      const offer=await pc.createOffer();await pc.setLocalDescription(offer);
      const answer=await fetch('https://api.openai.com/v1/realtime/calls',{method:'POST',body:offer.sdp,headers:{Authorization:'Bearer '+tokenData.value,'Content-Type':'application/sdp'}});
      if(!answer.ok)throw new Error('Realtime API отклонил соединение: '+(await answer.text()).slice(0,180));
      await pc.setRemoteDescription({type:'answer',sdp:await answer.text()});
    }catch(err){closeMedia();$('lw-call-status').textContent=err.message||'Не удалось начать звонок';$('lw-call-end').style.display='';$('lw-call-answer').style.display='none';$('lw-call-decline').style.display='none';}
  }
  launch.addEventListener('click',()=>send({type:'call-start'}));
  $('lw-call-answer').addEventListener('click',()=>{send({type:'call-answer'});$('lw-call-status').textContent='Соединяем…';});
  $('lw-call-decline').addEventListener('click',()=>{closeMedia();currentCall=null;overlay.classList.remove('open');send({type:'call-end'});});
  $('lw-call-end').addEventListener('click',endCall);
  let observed=null;
  setInterval(()=>{const ws=window.lastWitnessSocket;if(ws&&ws!==observed){observed=ws;ws.addEventListener('message',e=>{let m;try{m=JSON.parse(e.data)}catch{return}if(m.type==='joined')launch.style.display='block';if(m.type==='call-incoming'){currentCall=m.call;$('lw-call-transcript').innerHTML='';$('lw-call-name').textContent=m.call.name;$('lw-call-pulse').style.animation='';show('Звонит вам…',true);}if(m.type==='call-accepted'){if(m.playerId===window.lastWitnessPlayerId){show('Соединяем…');connectVoice();}else{show('Вызов принят вторым детективом. Он разговаривает со свидетелем.');$('lw-call-answer').style.display='none';$('lw-call-decline').style.display='none';}}if(m.type==='call-ended'||m.type==='call-missed'){closeMedia();currentCall=null;overlay.classList.remove('open');}});}},300);
  window.addEventListener('beforeunload',closeMedia);
})();