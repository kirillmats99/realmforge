import { WebSocketClient, MessageType, type GameMessage } from '../network/WebSocketClient';
import {
  connectionStatus,
  isAuthenticated,
  playerId,
  username as usernameSignal,
  setNetwork,
} from '../store/GameStore';

export interface AuthResult {
  success: boolean;
  playerId?: string;
  error?: string;
}

type AuthCallback = (result: AuthResult) => void;

/**
 * AuthService — Manages WebSocket connection and authentication lifecycle.
 * Authenticates Telegram Mini App sessions before the game starts.
 */
export class AuthService {
  private network: WebSocketClient;
  private authCallback: AuthCallback | null = null;
  private authHandler: ((msg: GameMessage) => void) | null = null;
  private authRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private authTimeoutTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(network?: WebSocketClient) {
    this.network = network ?? new WebSocketClient();
    setNetwork(this.network);

    // Track connection status in store
    this.network.onStatusChange((status) => {
      connectionStatus.value = status;
    });
  }

  getNetwork(): WebSocketClient {
    return this.network;
  }

  /**
   * Authenticate using the raw Telegram WebApp initData.
   * The server verifies its signature with TELEGRAM_BOT_TOKEN.
   */
  async authenticateTelegram(initData: string, displayName: string): Promise<AuthResult> {
    return new Promise((resolve) => {
      this.cleanup();
      this.authHandler = (msg: GameMessage) => {
        const result = msg.payload as AuthResult;
        this.cleanup();
        if (result.success && result.playerId) {
          isAuthenticated.value = true;
          playerId.value = result.playerId;
          usernameSignal.value = displayName || 'Adventurer';
        }
        resolve(result);
        if (this.authCallback) this.authCallback(result);
      };
      this.network.on(MessageType.AuthResult, this.authHandler);
      if (!this.network.connected) this.network.connect();

      this.authTimeoutTimer = setTimeout(() => {
        this.cleanup();
        resolve({ success: false, error: 'Server did not respond. Please try again.' });
      }, 15000);

      const tryAuth = () => {
        if (this.network.connected) {
          this.network.send(MessageType.Auth, { initData });
        } else {
          this.authRetryTimer = setTimeout(tryAuth, 200);
        }
      };
      this.authRetryTimer = setTimeout(tryAuth, 300);
    });
  }

  onAuthResult(callback: AuthCallback): void {
    this.authCallback = callback;
  }

  private cleanup(): void {
    if (this.authHandler) {
      this.network.off(MessageType.AuthResult, this.authHandler);
      this.authHandler = null;
    }
    if (this.authRetryTimer) {
      clearTimeout(this.authRetryTimer);
      this.authRetryTimer = null;
    }
    if (this.authTimeoutTimer) {
      clearTimeout(this.authTimeoutTimer);
      this.authTimeoutTimer = null;
    }
  }

  disconnect(): void {
    this.cleanup();
    this.network.disconnect();
    isAuthenticated.value = false;
    playerId.value = '';
    connectionStatus.value = 'disconnected';
  }
}

// Singleton instance
let _instance: AuthService | null = null;

export function getAuthService(network?: WebSocketClient): AuthService {
  if (!_instance) {
    _instance = new AuthService(network);
  }
  return _instance;
}
