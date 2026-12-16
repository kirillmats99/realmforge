(() => {
  const style = document.createElement('style');
  style.textContent = '#lw-call-launch{position:fixed;right:12px;bottom:calc(12px + env(safe-area-inset-bottom));z-index:9000;background:linear-gradient(110deg,#b87926,#f3bd55);color:#1b1005;border:1px solid #ffdc8d;border-radius:999px;padding:11px 15px;font-weight:bold;font-size:14px;line-height:1.25;max-width:calc(100vw - 24px);white-space:normal;overflow-wrap:anywhere;box-shadow:0 5px 25px #000b}#lw-call-overlay{position:fixed;inset:0;z-index:9100;display:none;align-items:center;justify-content:center;padding:18px;background:rgba(0,0,0,.88);backdrop-filter:blur(10px);font-family:Georgia,serif;color:#f4ead6}#lw-call-overlay.open{display:flex}#lw-call-card{width:min(440px,100%);max-height:92vh;overflow:auto;border:1px solid #c89a50;border-radius:16px;padding:22px 18px;background:linear-gradient(145deg,#211910,#0e1013);box-shadow:0 20px 70px #000} .lw-call-kicker{font:11px Arial;letter-spacing:.18em;color:#e5b45e;text-transform:uppercase;text-align:center}#lw-call-card h2{text-align:center;color:#f3d9a8;margin:12px 0 4px;font-size:25px}#lw-call-status{text-align:center;color:#c0ad8e;font:13px Arial;min-height:20px}#lw-call-actions{display:flex;gap:9px;justify-content:center;flex-wrap:wrap;margin-top:18px}#lw-call-actions button,#lw-call-send{border:0;border-radius:999px;padding:12px 15px;color:white;font:bold 14px Arial;min-width:100px}#lw-call-answer,#lw-call-listen{background:#16834b}#lw-call-decline,#lw-call-end{background:#b42332}#lw-call-transcript{margin-top:15px;max-height:190px;overflow:auto;color:#d7c6a7;font:13px/1.5 Arial;border-top:1px solid #59452c;padding-top:10px}#lw-call-compose{display:flex;gap:7px;margin-top:12px}#lw-call-input{flex:1;min-width:0;background:#141719;border:1px solid #725a37;border-radius:10px;padding:11px;color:#fff;font-size:14px}#lw-call-send{min-width:auto;background:#9b6b28}#lw-call-pulse{width:66px;height:66px;border-radius:50%;margin:16px auto;background:#42301b;display:grid;place-items:center;font-size:28px;box-shadow:0 0 0 0 #e5b45e66;animation:lwPulse 1.7s infinite}@keyframes lwPulse{70%{box-shadow:0 0 0 22px #e5b45e00}100%{box-shadow:0 0 0 0 #e5b45e00}}';
  document.head.appendChild(style);
  const launch=document.createElement('button');launch.id='lw-call-launch';launch.textContent='☎ Позвонить свидетелю';launch.style.display='none';document.body.appendChild(launch);
  const overlay=document.createElement('div');overlay.id='lw-call-overlay';
  overlay.innerHTML='<div id="lw-call-card"><div class="lw-call-kicker">Входящий вызов · Дело №001</div><div id="lw-call-pulse">☎</div><h2 id="lw-call-name">Александр Воронов</h2><div id="lw-call-status">Звонит вам…</div><div id="lw-call-transcript"></div><div id="lw-call-compose" style="display:none"><input id="lw-call-input" placeholder="Напишите ответ, если микрофон недоступен"><button id="lw-call-send">Отправить</button></div><div id="lw-call-actions"><button id="lw-call-answer">Ответить</button><button id="lw-call-decline">Отклонить</button><button id="lw-call-listen" style="display:none">🎙 Говорить</button><button id="lw-call-end" style="display:none">Завершить</button></div></div>';
  document.body.appendChild(overlay);
  const $=id=>document.getElementById(id);
  let currentCall=null,recognition=null,recognitionActive=false,callActive=false,turn=0,lastReply='';
  const send=data=>{const ws=window.lastWitnessSocket;if(ws&&ws.readyState===1)ws.send(JSON.stringify(data));};
  const show=(status,ringing=false)=>{$('lw-call-status').textContent=status;$('lw-call-answer').style.display=ringing?'':'none';$('lw-call-decline').style.display=ringing?'':'none';$('lw-call-listen').style.display=ringing?'none':'';$('lw-call-end').style.display=ringing?'none':'';$('lw-call-compose').style.display=ringing?'none':'flex';overlay.classList.add('open');};
  const addLine=(who,line)=>{const p=document.createElement('div');p.style.marginBottom='8px';const b=document.createElement('b');b.style.color=who==='Вы'?'#e7c37e':'#f0d7a8';b.textContent=who+': ';p.appendChild(b);p.appendChild(document.createTextNode(line));$('lw-call-transcript').appendChild(p);$('lw-call-transcript').scrollTop=$('lw-call-transcript').scrollHeight;};
  const voiceProfiles={
    'Александр Воронов':{gender:'male',rate:.91,pitch:.78},
    'Елена':{gender:'female',rate:.96,pitch:1.12},
    'Елена Серебрякова':{gender:'female',rate:.96,pitch:1.12},
    'Михаил Серебряков':{gender:'male',rate:.98,pitch:.86},
    'Вера':{gender:'female',rate:.9,pitch:1.04},
    'Доктор Орлов':{gender:'male',rate:.88,pitch:.72},
    'Антон':{gender:'male',rate:1.0,pitch:.82}
  };
  let availableVoices=[];
  const loadVoices=()=>{availableVoices=speechSynthesis.getVoices().filter(v=>/^ru([_-]|$)/i.test(v.lang));};
  if('speechSynthesis'in window){loadVoices();speechSynthesis.addEventListener?.('voiceschanged',loadVoices);}
  function chooseVoice(gender){
    if(!availableVoices.length)loadVoices();
    if(!availableVoices.length)return null;
    const hints=gender==='female'?/(female|woman|elena|irina|anna|milena|alena|katya|svetlana|оксана|ирина|анна|елена|мария|наталья|светлана)/i:/(male|man|alex|dmitri|pavel|andrey|nikolai|максим|александр|дмитрий|павел|андрей|николай|иван)/i;
    return availableVoices.find(v=>hints.test(v.name+' '+v.voiceURI))||availableVoices.find(v=>gender==='male'?/(male|man)/i.test(v.name+' '+v.voiceURI):/(female|woman)/i.test(v.name+' '+v.voiceURI))||availableVoices[0];
  }
  function speakAs(text,name='Александр Воронов'){
    if(!('speechSynthesis'in window)){if($('lw-call-status'))$('lw-call-status').textContent='Озвучивание не поддерживается этим браузером.';return;}
    speechSynthesis.cancel();
    const profile=voiceProfiles[name]||{gender:'male',rate:.94,pitch:.9};
    const u=new SpeechSynthesisUtterance(String(text));u.lang='ru-RU';u.rate=profile.rate;u.pitch=profile.pitch;u.volume=1;
    const voice=chooseVoice(profile.gender);if(voice)u.voice=voice;
    u.onstart=()=>{if($('lw-call-status'))$('lw-call-status').textContent=name+' говорит…';};
    u.onend=()=>{if($('lw-call-status'))$('lw-call-status').textContent=callActive?'На линии · задайте следующий вопрос':'Готово';if(callActive&&recognition&&!recognitionActive)startListening();};
    speechSynthesis.speak(u);
  }
  window.lastWitnessSpeak=(name,text)=>speakAs(text,name);
  const speak=text=>speakAs(text,'Александр Воронов');
  function replyTo(raw){
    const q=String(raw||'').toLowerCase().trim();if(!q||!callActive)return;
    addLine('Вы',raw);turn++;
    const has=(...words)=>words.some(w=>q.includes(w));
    let answer;
    if(has('кто ты','кто вы','представь','имя')) answer='Александр Воронов. Я был деловым партнёром Виктора. И, поверьте, мне очень не хотелось вмешиваться в это дело.';
    else if(has('убил','убийц','кто виноват','кто это сделал')) answer='Если бы я знал наверняка, я бы уже рассказал полиции. Но в ту ночь кто-то очень хотел, чтобы бумаги Виктора исчезли.';
    else if(has('записк','ты не должен','клоч')) answer='Я видел похожую фразу раньше. Виктор получил письмо за несколько дней до смерти. Он был уверен, что его шантажируют.';
    else if(has('бумаг','документ','завещан','передач','архив')) answer='Речь шла о старых документах и передаче прав. Вера имела доступ к архиву, но это ещё ничего не доказывает. Не делайте поспешных выводов.';
    else if(has('вера')) answer='Вера знала распорядок Виктора лучше всех. Но она не единственная, кто мог попасть в кабинет. Проверьте, кто врёт о времени.';
    else if(has('михаил','племян')) answer='У Михаила были долги. Виктор собирался прекратить ему помогать. В тот вечер они громко спорили, но я не знаю, чем закончился разговор.';
    else if(has('орлов','доктор','врач')) answer='Доктор Орлов был рядом с семьёй много лет. Виктор недавно нашёл что-то о его прошлом. После этого они почти не разговаривали.';
    else if(has('антон','водител','гараж')) answer='Антон утверждает, что не поднимался наверх. Но он слышал хлопок двери около половины десятого. Возможно, он знает больше, чем говорит.';
    else if(has('час','21:35','время','когда')) answer='Не доверяйте остановившимся часам. Я видел их раньше — они уже отставали. Настоящее время смерти нужно устанавливать по другим следам.';
    else if(has('бокал','стакан','напит')) answer='Виктор почти никогда не оставлял бокал на столе. В тот вечер он ждал кого-то и, кажется, приготовил второй бокал.';
    else if(has('боя','страш','почему звони')) answer='Потому что я понял: тот, кто забрал документы, знает, что я был в особняке. Я не хочу стать следующим.';
    else if(has('где был','где наход','алиби')) answer='Я был в машине у бокового въезда. Не хотел, чтобы меня заметили. Я приехал поговорить с Виктором, но так и не вошёл в дом.';
    else if(has('доказатель','улика','что знаешь','расскажи')) answer=turn<3?'Я не могу выложить всё сразу. Сначала скажите, что вы уже нашли в кабинете.':'Поищите связь между запиской, разорванными документами и тем, кто имел доступ к архиву. Это важнее слухов.';
    else if(has('спасибо','понятно','ясно')) answer='Будьте осторожны. И не говорите никому, что я вам звонил. Пока рано доверять даже тем, кто помогает расследованию.';
    else answer=['Я не уверен, что правильно вас понял. Спросите о той ночи, документах или людях в особняке.','Послушайте… я не хочу обвинять невиновного. У вас есть что-то конкретное?','Виктор боялся не смерти. Он боялся, что правда о старых документах выйдет наружу.'][turn%3];
    if(answer===lastReply)answer='Я уже говорил: у меня не вся картина. Сопоставьте показания и улики, тогда станет понятнее.';
    lastReply=answer;addLine('Александр',answer);speak(answer);
  }
  function stopListening(){if(recognition){try{recognition.stop()}catch{}}recognitionActive=false;}
  function startListening(){
    if(!callActive)return;
    const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
    if(!SR){$('lw-call-status').textContent='Распознавание речи недоступно в этом браузере. Ответьте текстом ниже.';$('lw-call-compose').style.display='flex';$('lw-call-listen').style.display='none';return;}
    if(!recognition){recognition=new SR();recognition.lang='ru-RU';recognition.continuous=false;recognition.interimResults=false;recognition.onresult=e=>{const text=e.results[e.results.length-1][0].transcript;stopListening();replyTo(text);};recognition.onerror=e=>{$('lw-call-status').textContent=e.error==='not-allowed'?'Разрешите доступ к микрофону в настройках браузера.':'Не расслышал. Нажмите «Говорить» и повторите.';recognitionActive=false;};recognition.onend=()=>{recognitionActive=false;if(callActive&&$('lw-call-status').textContent==='Слушаю вас…')$('lw-call-status').textContent='Нажмите «Говорить» и задайте вопрос';};}
    try{recognition.start();recognitionActive=true;$('lw-call-status').textContent='Слушаю вас…';$('lw-call-listen').textContent='🎙 Слушаю…';}catch(e){$('lw-call-status').textContent='Нажмите «Говорить», чтобы задать вопрос.';}
  }
  function closeCall(){callActive=false;stopListening();if('speechSynthesis'in window)speechSynthesis.cancel();currentCall=null;overlay.classList.remove('open');}
  function endCall(){closeCall();send({type:'call-end'});}
  function answerCall(){send({type:'call-answer'});$('lw-call-status').textContent='Соединяем…';}
  launch.addEventListener('click',()=>send({type:'call-start'}));
  $('lw-call-answer').addEventListener('click',answerCall);
  $('lw-call-decline').addEventListener('click',()=>{closeCall();send({type:'call-end'});});
  $('lw-call-end').addEventListener('click',endCall);
  $('lw-call-listen').addEventListener('click',()=>{if(recognitionActive)stopListening();startListening();});
  $('lw-call-send').addEventListener('click',()=>{const v=$('lw-call-input').value.trim();if(v){$('lw-call-input').value='';replyTo(v);}});
  $('lw-call-input').addEventListener('keydown',e=>{if(e.key==='Enter')$('lw-call-send').click();});
  let observed=null,hasJoinedRoom=false;
  function updateCallLauncher(){
    const game=document.getElementById('game');
    const prologue=document.getElementById('prologue');
    const investigationVisible=!!game&&!game.classList.contains('hidden')&&(!prologue||prologue.classList.contains('hidden'));
    launch.style.display=hasJoinedRoom&&investigationVisible?'block':'none';
  }
  const screenObserver=new MutationObserver(updateCallLauncher);
  ['game','prologue','mainMenu','lobby','roomLobby'].forEach(id=>{const el=document.getElementById(id);if(el)screenObserver.observe(el,{attributes:true,attributeFilter:['class','style']});});
  updateCallLauncher();
  const poll=setInterval(()=>{const ws=window.lastWitnessSocket;if(ws&&ws!==observed){observed=ws;ws.addEventListener('message',e=>{let m;try{m=JSON.parse(e.data)}catch{return;}if(m.type==='joined'){hasJoinedRoom=true;updateCallLauncher();}if(m.type==='call-incoming'){currentCall=m.call;$('lw-call-transcript').innerHTML='';$('lw-call-name').textContent=m.call.name;$('lw-call-pulse').style.animation='';show('Звонит вам…',true);}if(m.type==='call-accepted'){if(m.playerId===window.lastWitnessPlayerId){callActive=true;turn=0;lastReply='';show('Вы на линии с Александром Вороновым.');$('lw-call-listen').style.display='';$('lw-call-listen').textContent='🎙 Говорить';const intro='Алло… Это Александр Воронов. Простите за поздний звонок. Я знал Виктора Серебрякова. Мне нужно рассказать вам кое-что, пока не стало слишком поздно.';addLine('Александр',intro);speak(intro);}else{show('Вызов принят вторым детективом. Он разговаривает со свидетелем.');$('lw-call-answer').style.display='none';$('lw-call-decline').style.display='none';$('lw-call-compose').style.display='none';}}if(m.type==='call-ended'||m.type==='call-missed'){closeCall();$('lw-call-status').textContent=m.type==='call-missed'?'Пропущенный вызов':'Звонок завершён';}});}},300);
  window.addEventListener('beforeunload',()=>{clearInterval(poll);closeCall();});
})();