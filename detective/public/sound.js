(() => {
  'use strict';
  const style=document.createElement('style');
  style.textContent=`
  #lw-audio{display:none;position:fixed;left:12px;bottom:66px;z-index:8500;width:min(290px,calc(100vw - 24px));padding:12px 13px;border:1px solid #a77c43;border-radius:12px;background:linear-gradient(145deg,rgba(24,19,14,.97),rgba(8,10,12,.96));box-shadow:0 10px 35px #000b;color:#f3e3c4;font:12px Arial;backdrop-filter:blur(12px)}
  #lw-audio.lw-open{display:block}
  #lw-audio-launch{display:none!important;position:fixed;left:12px;bottom:12px;z-index:8501;border:1px solid #a77c43;border-radius:9px;padding:9px 13px;background:linear-gradient(145deg,#392918,#17120e);color:#f7dfb3;font:bold 12px Arial;box-shadow:0 5px 18px #000a;cursor:pointer}
  #lw-audio-launch:active{transform:scale(.97)}
  #lw-audio-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;color:#f0cc8b;font-weight:bold;letter-spacing:.08em}
  #lw-audio-head span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  #lw-audio-close{border:1px solid #967247;background:#17120e;color:#d9c39b;border-radius:7px;padding:5px 8px;font-size:11px;margin-left:5px}\n  #lw-audio-toggle{border:1px solid #967247;background:#392918;color:#f7dfb3;border-radius:7px;padding:5px 8px;font-size:11px}
  .lw-audio-row{display:flex;align-items:center;gap:9px;margin:6px 0}.lw-audio-row label{margin:0;flex:0 0 64px;color:#cbb894;font-size:11px}.lw-audio-row input{width:100%;accent-color:#d6a24e;height:18px}
  #lw-audio-note{font-size:10px;color:#a99470;margin-top:5px;line-height:1.35}
  @media(max-width:600px){#lw-audio{left:8px;bottom:58px;width:210px;padding:9px 10px}#lw-audio-launch{left:8px;bottom:8px}#lw-audio-note{display:none}.lw-audio-row label{flex-basis:54px}}
  `;
  document.head.appendChild(style);
  const panel=document.createElement('div');panel.id='lw-audio';
  panel.innerHTML='<div id="lw-audio-head"><span>♫ ЗВУКОВОЕ ОФОРМЛЕНИЕ</span><span><button id="lw-audio-toggle" type="button">Включить звук</button><button id="lw-audio-close" type="button">Закрыть</button></span></div><div class="lw-audio-row"><label for="lw-music-vol">Музыка</label><input id="lw-music-vol" type="range" min="0" max="100" value="34"></div><div class="lw-audio-row"><label for="lw-fx-vol">Эффекты</label><input id="lw-fx-vol" type="range" min="0" max="100" value="65"></div><div id="lw-audio-note">Звук включится после первого нажатия. Музыка и эффекты регулируются отдельно.</div>';
  document.body.appendChild(panel);
  const launcher=document.createElement('button');launcher.id='lw-audio-launch';launcher.type='button';launcher.textContent='♫ Звук';launcher.setAttribute('aria-expanded','false');launcher.setAttribute('aria-controls','lw-audio');document.body.appendChild(launcher);
  const $=id=>document.getElementById(id);
  launcher.addEventListener('click',()=>{const open=panel.classList.toggle('lw-open');launcher.setAttribute('aria-expanded',String(open));});\n  $('lw-audio-close').addEventListener('click',()=>{panel.classList.remove('lw-open');launcher.setAttribute('aria-expanded','false');});
  let ctx=null,master=null,musicGain=null,fxGain=null,rainGain=null,droneGain=null,noiseSource=null,musicTimer=null,enabled=false,musicOn=true,fxOn=true,mode='lobby',lastScene='',lastReady='',thunderTimer=null;
  const clamp=(n,a,b)=>Math.max(a,Math.min(b,n));
  function init(){
    if(ctx){if(ctx.state==='suspended')ctx.resume();return true}
    const AC=window.AudioContext||window.webkitAudioContext;if(!AC)return false;
    ctx=new AC();master=ctx.createGain();musicGain=ctx.createGain();fxGain=ctx.createGain();master.gain.value=.8;musicGain.gain.value=.34;fxGain.gain.value=.65;musicGain.connect(master);fxGain.connect(master);master.connect(ctx.destination);enabled=true;
    $('lw-audio-toggle').textContent='Звук включён';
    startRain();startDrone();setMode(detectMode(),true);return true;
  }
  function noiseBuffer(){
    const length=ctx.sampleRate*3,buffer=ctx.createBuffer(1,length,ctx.sampleRate),data=buffer.getChannelData(0);
    for(let i=0;i<length;i++)data[i]=(Math.random()*2-1)*.55;
    return buffer;
  }
  function startRain(){
    if(!ctx||noiseSource)return;
    noiseSource=ctx.createBufferSource();noiseSource.buffer=noiseBuffer();noiseSource.loop=true;
    const filter=ctx.createBiquadFilter();filter.type='lowpass';filter.frequency.value=780;
    rainGain=ctx.createGain();rainGain.gain.value=.035;
    noiseSource.connect(filter);filter.connect(rainGain);rainGain.connect(musicGain);noiseSource.start();
  }
  function tone(freq,duration,volume,type='sine',when=0,slide=0){
    if(!ctx)return;const t=ctx.currentTime+when,o=ctx.createOscillator(),g=ctx.createGain();
    o.type=type;o.frequency.setValueAtTime(freq,t);if(slide)o.frequency.exponentialRampToValueAtTime(Math.max(25,freq+slide),t+duration);
    g.gain.setValueAtTime(.0001,t);g.gain.exponentialRampToValueAtTime(Math.max(.0002,volume),t+.035);g.gain.exponentialRampToValueAtTime(.0001,t+duration);
    o.connect(g);g.connect(fxGain);o.start(t);o.stop(t+duration+.04);
  }
  function startDrone(){
    if(!ctx||droneGain)return;
    const a=ctx.createOscillator(),b=ctx.createOscillator(),g=ctx.createGain(),filter=ctx.createBiquadFilter();
    a.type='sine';b.type='triangle';a.frequency.value=55;b.frequency.value=82.4;filter.type='lowpass';filter.frequency.value=180;g.gain.value=.0001;
    a.connect(filter);b.connect(filter);filter.connect(g);g.connect(musicGain);a.start();b.start();droneGain=g;
  }
  const themes={
    lobby:{notes:[110,130.81,164.81,146.83],step:1.8,volume:.055},
    comic:{notes:[110,130.81,164.81,196,174.61,146.83,130.81,98],step:1.15,volume:.075},
    game:{notes:[98,116.54,146.83,130.81,174.61,146.83,116.54,87.31],step:1.35,volume:.065}
  };
  let noteIndex=0;
  function scheduleMusic(){
    clearTimeout(musicTimer);if(!ctx||!enabled)return;
    const theme=themes[mode]||themes.lobby;
    if(musicOn){const f=theme.notes[noteIndex++%theme.notes.length];const t=ctx.currentTime;
      const o=ctx.createOscillator(),g=ctx.createGain(),lp=ctx.createBiquadFilter();
      o.type='triangle';o.frequency.value=f;lp.type='lowpass';lp.frequency.value=360;g.gain.setValueAtTime(.0001,t);g.gain.exponentialRampToValueAtTime(theme.volume,t+.3);g.gain.exponentialRampToValueAtTime(.0001,t+theme.step*1.65);o.connect(lp);lp.connect(g);g.connect(musicGain);o.start(t);o.stop(t+theme.step*1.7);
      if(droneGain)droneGain.gain.setTargetAtTime(mode==='lobby'?.018:mode==='comic'?.026:.022,t,.8);
    }
    musicTimer=setTimeout(scheduleMusic,theme.step*1000);
  }
  function setMode(next,force=false){
    if(!['lobby','comic','game'].includes(next))return;
    if(mode===next&&!force)return;mode=next;noteIndex=0;
    if(ctx){if(rainGain)rainGain.gain.setTargetAtTime(next==='game'?.018:.045,ctx.currentTime,.7);scheduleMusic();}
  }
  function detectMode(){
    const pro=$('prologue'),game=$('game'),lobby=$('roomLobby');
    if(pro&&!pro.classList.contains('hidden'))return 'comic';
    if(game&&!game.classList.contains('hidden'))return 'game';
    return 'lobby';
  }
  function effect(name){
    if(!ctx||!enabled||!fxOn)return;
    if(name==='click'){tone(620,.055,.025,'sine');}
    if(name==='ready'){tone(523,.16,.07,'sine');tone(659,.22,.06,'sine',.13);tone(784,.3,.055,'sine',.27);}
    if(name==='join'){tone(392,.18,.06,'triangle');tone(587,.28,.05,'sine',.13);}
    if(name==='page'){tone(280,.07,.045,'triangle',0,-110);tone(440,.1,.025,'sine',.04,120);}
    if(name==='start'){tone(65,.85,.13,'sine',0,-28);tone(196,.7,.085,'triangle',.08,80);tone(293.66,.85,.06,'sine',.35,40);}
    if(name==='impact'){tone(48,1.15,.2,'sine',0,-24);tone(92,.8,.09,'triangle',.03,-35);tone(220,.45,.045,'sine',.18,-80);}
    if(name==='reveal'){tone(392,.22,.055,'sine');tone(523.25,.28,.05,'sine',.12);tone(659.25,.42,.045,'sine',.24);}
    if(name==='thunder'){
      const src=ctx.createBufferSource();src.buffer=noiseBuffer();const lp=ctx.createBiquadFilter(),g=ctx.createGain();lp.type='lowpass';lp.frequency.value=115;g.gain.setValueAtTime(.0001,ctx.currentTime);g.gain.linearRampToValueAtTime(.16,ctx.currentTime+.12);g.gain.exponentialRampToValueAtTime(.0001,ctx.currentTime+1.9);src.connect(lp);lp.connect(g);g.connect(fxGain);src.start();src.stop(ctx.currentTime+2);
    }
  }
  function updateLevels(){
    if(musicGain)musicGain.gain.setTargetAtTime(musicOn?Number($('lw-music-vol').value)/100:0,ctx.currentTime,.08);
    if(fxGain)fxGain.gain.setTargetAtTime(fxOn?Number($('lw-fx-vol').value)/100:0,ctx.currentTime,.08);
  }
  $('lw-audio-toggle').addEventListener('click',()=>{if(!enabled){if(!init()){$('lw-audio-note').textContent='Браузер не поддерживает Web Audio.';return}updateLevels();effect('reveal');return}musicOn=!musicOn;fxOn=!fxOn;$('lw-audio-toggle').textContent=musicOn?'Звук включён':'Звук выключен';updateLevels();if(musicOn)scheduleMusic()});
  $('lw-music-vol').addEventListener('input',()=>{if(!ctx)init();if(ctx)updateLevels()});
  $('lw-fx-vol').addEventListener('input',()=>{if(!ctx)init();if(ctx)updateLevels()});
  document.addEventListener('click',e=>{
    if(!ctx)init();if(!ctx)return;
    const b=e.target.closest('button');if(!b||b.closest('#lw-audio'))return;
    if(['readyBtn'].includes(b.id))return;
    effect('click');
    if(['createBtn','confirmJoin'].includes(b.id))effect('join');
    if(b.id==='startGameBtn')effect('start');
    if(b.id==='comicNext')effect('page');
  },true);
  let previousMode=mode;
  const observer=new MutationObserver(()=>{
    const next=detectMode();if(next!==previousMode){previousMode=next;setMode(next);if(next==='game')effect('reveal');}
    const counter=$('comicCounter');if(counter){const val=counter.textContent;if(val&&val!==lastScene){if(lastScene)effect('page');lastScene=val;}}
    const status=$('lobbyStatus');if(status){const val=status.textContent;if(val&&val!==lastReady){if(/Оба детектива готовы/.test(val)&&lastReady&&!/Оба детектива готовы/.test(lastReady))effect('ready');lastReady=val;}}
  });
  observer.observe(document.body,{subtree:true,childList:true,attributes:true,characterData:true,attributeFilter:['class']});
  let thunderCount=0;
  function thunderLoop(){if(!enabled||mode==='game')return;thunderTimer=setTimeout(()=>{if(Math.random()<.42)effect('thunder');thunderLoop()},18000+Math.random()*22000)}
  document.addEventListener('visibilitychange',()=>{if(document.hidden){if(ctx&&ctx.state==='running')ctx.suspend();clearTimeout(musicTimer);clearTimeout(thunderTimer)}else if(ctx){ctx.resume();scheduleMusic();thunderLoop()}});
  const startAmbient=()=>{if(init()){updateLevels();scheduleMusic();thunderLoop()}};
  window.lastWitnessAudio={enable:startAmbient,effect,setMode};
})();