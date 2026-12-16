import { useState } from 'preact/hooks';
import { togglePanel, showQuestPanel, commands } from '../../store/GameStore';

function sendMove(x: number, y: number) {
  window.dispatchEvent(new CustomEvent('realmforge:touchmove', { detail: { x, y } }));
}

export function MobileControls() {
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [menuOpen, setMenuOpen] = useState(false);

  const openMobilePanel = (panel: Parameters<typeof togglePanel>[0]) => {
    togglePanel(panel);
    setMenuOpen(false);
  };

  const updateStick = (e: PointerEvent, element: HTMLDivElement) => {
    const rect = element.getBoundingClientRect();
    const radius = rect.width * 0.34;
    const dx = e.clientX - (rect.left + rect.width / 2);
    const dy = e.clientY - (rect.top + rect.height / 2);
    const length = Math.sqrt(dx * dx + dy * dy);
    const scale = length > radius ? radius / length : 1;
    const x = dx * scale;
    const y = dy * scale;
    setOffset({ x, y });
    const magnitude = Math.min(1, length / radius);
    if (magnitude < 0.16) sendMove(0, 0);
    else sendMove((x / radius) * magnitude, (y / radius) * magnitude);
  };

  const stopStick = () => {
    setOffset({ x: 0, y: 0 });
    sendMove(0, 0);
  };

  return (
    <div class="rf-mobile-controls" data-interactive>
      <div
        class="rf-joystick"
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          updateStick(e, e.currentTarget);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) updateStick(e, e.currentTarget);
        }}
        onPointerUp={stopStick}
        onPointerCancel={stopStick}
        onLostPointerCapture={stopStick}
      >
        <div class="rf-joystick-ring">
          <div class="rf-joystick-knob" style={{ transform: `translate(${offset.x}px, ${offset.y}px)` }} />
        </div>
      </div>
      <div class="rf-mobile-actions">
        <button class="rf-mobile-action rf-mobile-primary" onClick={() => openMobilePanel('inventory')} aria-label="Инвентарь">🎒</button>
        <button class="rf-mobile-action" onClick={() => openMobilePanel('equipment')} aria-label="Экипировка">🛡️</button>
        <button class="rf-mobile-action" onClick={() => { showQuestPanel.value = !showQuestPanel.value; }} aria-label="Задания">📜</button>
        <button class="rf-mobile-action" onClick={() => setMenuOpen(!menuOpen)} aria-label="Ещё">☰</button>
      </div>
      {menuOpen && (
        <div class="rf-mobile-menu">
          <button onClick={() => openMobilePanel('stats')}>❤️ Характеристики</button>
          <button onClick={() => openMobilePanel('character')}>🧙 Персонаж</button>
          <button onClick={() => openMobilePanel('worldmap')}>🗺️ Карта мира</button>
          <button onClick={() => openMobilePanel('skilltree')}>✨ Умения</button>
          <button onClick={() => openMobilePanel('social')}>👥 Общение</button>
          <button onClick={() => openMobilePanel('guild')}>🏰 Гильдия</button>
          <button onClick={() => openMobilePanel('achievements')}>🏆 Достижения</button>
          <button onClick={() => openMobilePanel('leaderboard')}>📊 Рейтинг</button>
          <button onClick={() => openMobilePanel('mail')}>✉️ Почта</button>
          <button onClick={() => openMobilePanel('settings')}>⚙️ Настройки</button>
          <button onClick={() => openMobilePanel('bank')}>🏦 Банк</button>
          <button onClick={() => openMobilePanel('crafting')}>⚒️ Ремесло</button>
          <button onClick={() => openMobilePanel('marketplace')}>🛒 Торговля</button>
          <button onClick={() => openMobilePanel('combatlog')}>⚔️ Журнал боя</button>
          <button onClick={() => openMobilePanel('enchant')}>💎 Зачарование</button>
          <button onClick={() => openMobilePanel('fishing')}>🎣 Рыбалка</button>
          <button onClick={() => openMobilePanel('factions')}>🚩 Фракции</button>
          <button onClick={() => openMobilePanel('mining')}>⛏️ Добыча</button>
          <button onClick={() => openMobilePanel('pets')}>🐾 Питомцы</button>
          <button onClick={() => openMobilePanel('arena')}>🏟️ Арена</button>
          <button onClick={() => openMobilePanel('dailyquests')}>📅 Ежедневные задания</button>
          <button onClick={() => openMobilePanel('dungeonFinder')}>🕳️ Поиск подземелья</button>
          <button onClick={() => openMobilePanel('bestiary')}>📖 Бестиарий</button>
          <button onClick={() => openMobilePanel('blessings')}>🙏 Благословения</button>
          <button onClick={() => openMobilePanel('bounty')}>🎯 Контракты</button>
          <button onClick={() => openMobilePanel('runes')}>🔮 Руны</button>
          <button onClick={() => commands.toggleMount()}>🐎 Сесть / слезть с маунта</button>
        </div>
      )}
    </div>
  );
}
