import { useSignal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import { getAuthService } from '../../services/AuthService';

declare global {
  interface Window {
    Telegram?: {
      WebApp?: {
        initData: string;
        initDataUnsafe?: { user?: { first_name?: string } };
        ready: () => void;
        expand: () => void;
      };
    };
  }
}

/** Telegram-only sign-in screen. No username/password registration is offered. */
export function TelegramLoginScreen() {
  const message = useSignal('Checking Telegram session…');

  useEffect(() => {
    const webApp = window.Telegram?.WebApp;
    if (!webApp?.initData) {
      message.value = 'Open RealmForge from its Telegram bot to sign in.';
      return;
    }

    webApp.ready();
    webApp.expand();
    message.value = 'Verifying your Telegram account…';

    const displayName = webApp.initDataUnsafe?.user?.first_name || 'Adventurer';
    getAuthService().authenticateTelegram(webApp.initData, displayName).then((result) => {
      if (!result.success) {
        message.value = result.error || 'Telegram sign-in failed. Please reopen the game.';
      }
    }).catch(() => {
      message.value = 'Unable to connect. Please reopen the game.';
    });
  }, []);

  return (
    <div data-interactive class="fixed inset-0 z-[100] flex items-center justify-center bg-[#080d15] px-6 text-center">
      <div class="max-w-sm">
        <div class="mb-4 text-4xl">⚔️</div>
        <h1 class="mb-3 text-2xl font-black tracking-wider text-amber-400">REALMFORGE</h1>
        <p class="text-sm leading-6 text-slate-300">{message.value}</p>
      </div>
    </div>
  );
}
