import { SERVER_URL } from '../utils/Constants';

export enum MessageType {
  // Client → Server
  Auth = 1,
  Move = 2,
  Chat = 3,
  Attack = 4,
  PickupItem = 5,
  UseItem = 6,
  EquipItem = 7,
  UnequipItem = 8,
  BankDeposit = 9,
  BankWithdraw = 10,
  AttackPlayer = 11,
  RequestChunk = 12,
  AllocateStats = 13,
  SelectClass = 14,
  UseSkill = 15,
  TradeAction = 18,
  QuestAccept = 20,
  QuestTurnIn = 21,
  QuestListRequest = 22,
  NpcInteract = 23,
  SkillTreeUnlock = 24,
  SkillTreeRequest = 25,
  GuildAction = 26,
  EnchantItem = 27,
  FishingAction = 28,
  FactionAction = 29,
  GatherAction = 32,
  AuctionAction = 34,
  MountAction = 35,
  MailAction = 36,
  ArenaAction = 37,
  DailyQuestClaim = 38,
  BuyBlessing = 40,
  BestiaryRequest = 41,
  BountyAction = 42,
  RuneCraft = 43,

  // Server → Client
  AuthResult = 50,
  PlayerJoined = 51,
  PlayerLeft = 52,
  EntityUpdate = 53,
  ChunkData = 54,
  ChatMessage = 55,
  CombatEvent = 56,
  ItemDrop = 57,
  InventoryUpdate = 58,
  StatsUpdate = 59,
  LevelUp = 60,
  Death = 61,
  Respawn = 62,
  GroundItems = 63,
  BankUpdate = 64,
  XpOrbPickup = 65,
  EffectApplied = 66,
  EffectRemoved = 67,
  EffectTick = 68,
  SkillResult = 69,
  PartyUpdate = 70,
  PartyInvite = 71,
  TradeRequest = 72,
  TradeUpdate = 73,
  QuestUpdate = 80,
  QuestList = 81,
  AchievementUnlock = 82,
  WorldBossSpawn = 83,
  WorldBossDeath = 84,
  NpcDialogue = 85,
  SkillTreeData = 86,
  GuildData = 87,
  GuildChat = 88,
  EnchantResult = 89,
  FishingResult = 90,
  FactionData = 91,
  WeatherUpdate = 92,
  TitleUpdate = 93,
  PetUpdate = 94,
  GatherResult = 95,
  LeaderboardData = 96,
  AuctionData = 97,
  MountUpdate = 98,
  MailData = 99,
  ArenaUpdate = 100,
  DailyQuestData = 101,
  WorldEventActive = 102,
  BlessingUpdate = 104,
  BestiaryData = 105,
  BountyUpdate = 106,
  RuneResult = 107,
}

export interface GameMessage {
  type: MessageType;
  payload: unknown;
}

export interface MovePayload {
  targetX: number;
  targetY: number;
  seq: number; // Sequence number for reconciliation
}

export interface AuthPayload {
  initData: string;
}

export interface EntityUpdatePayload {
  entities: EntityState[];
}

export interface EntityState {
  id: string;
  entityType: 'player' | 'enemy' | 'npc' | 'item';
  x: number;
  y: number;
  targetX?: number;
  targetY?: number;
  hp?: number;
  maxHp?: number;
  level?: number;
  name?: string;
  spriteKey?: string;
  direction?: number;
  action?: string;
  skull?: number;
  mounted?: boolean;
  mountName?: string;
  arenaRating?: number;
}

export interface ChunkDataPayload {
  chunkX: number;
  chunkY: number;
  tiles: number[][];
  biome: string;
}

export type MessageHandler = (msg: GameMessage) => void;

export class WebSocketClient {
  private ws: WebSocket | null = null;
  private handlers: Map<MessageType, MessageHandler[]> = new Map();
  private statusListeners: Array<(status: 'connected' | 'disconnected' | 'reconnecting') => void> = [];
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 15;
  private reconnectDelay = 1000;
  private _connected = false;
  private messageQueue: GameMessage[] = [];
  private lastAuthPayload: unknown = null;
  // Buffer for messages received before handlers are registered
  private pendingMessages: GameMessage[] = [];

  private _connecting = false;

  get connected(): boolean {
    return this._connected;
  }

  get connecting(): boolean {
    return this._connecting;
  }

  onStatusChange(listener: (status: 'connected' | 'disconnected' | 'reconnecting') => void): void {
    this.statusListeners.push(listener);
  }

  offStatusChange(listener: (status: 'connected' | 'disconnected' | 'reconnecting') => void): void {
    const idx = this.statusListeners.indexOf(listener);
    if (idx !== -1) {
      this.statusListeners.splice(idx, 1);
    }
  }

  private emitStatus(status: 'connected' | 'disconnected' | 'reconnecting'): void {
    for (const l of this.statusListeners) l(status);
  }

  connect(): void {
    // Guard against duplicate connection attempts
    if (this._connected || this._connecting) return;
    this._connecting = true;
    try {
      this.ws = new WebSocket(SERVER_URL);

      this.ws.onopen = () => {
        console.log('[WS] Connected to server');
        this._connected = true;
        this._connecting = false;
        this.reconnectAttempts = 0;
        this.emitStatus('connected');

        // Re-auth on reconnect
        if (this.lastAuthPayload) {
          this.send(MessageType.Auth, this.lastAuthPayload);
        }

        // Don't flush queue here — wait for AuthResult so server has our player_id
      };

      this.ws.onmessage = (event: MessageEvent) => {
        try {
          const msg: GameMessage = JSON.parse(event.data as string);
          this.dispatch(msg);
        } catch (e) {
          console.error('[WS] Failed to parse message:', e);
        }
      };

      this.ws.onclose = () => {
        console.log('[WS] Disconnected');
        this._connected = false;
        this._connecting = false;
        this.emitStatus('disconnected');
        this.tryReconnect();
      };

      this.ws.onerror = (err) => {
        console.error('[WS] Error:', err);
        this._connecting = false;
      };
    } catch (e) {
      console.error('[WS] Connection failed:', e);
      this._connecting = false;
      this.tryReconnect();
    }
  }

  send(type: MessageType, payload: unknown): void {
    // Cache auth payload for reconnection
    if (type === MessageType.Auth) {
      this.lastAuthPayload = payload;
    }
    if (!this._connected || !this.ws) {
      this.messageQueue.push({ type, payload });
      return;
    }
    const msg: GameMessage = { type, payload };
    this.ws.send(JSON.stringify(msg));
  }

  on(type: MessageType, handler: MessageHandler): void {
    if (!this.handlers.has(type)) {
      this.handlers.set(type, []);
    }
    this.handlers.get(type)!.push(handler);

    // Replay any buffered messages for this type
    const remaining: GameMessage[] = [];
    for (const msg of this.pendingMessages) {
      if (msg.type === type) {
        handler(msg);
      } else {
        remaining.push(msg);
      }
    }
    this.pendingMessages = remaining;
  }

  off(type: MessageType, handler: MessageHandler): void {
    const handlers = this.handlers.get(type);
    if (handlers) {
      const idx = handlers.indexOf(handler);
      if (idx !== -1) handlers.splice(idx, 1);
    }
  }

  private dispatch(msg: GameMessage): void {
    const handlers = this.handlers.get(msg.type);
    if (handlers && handlers.length > 0) {
      for (const handler of handlers) {
        handler(msg);
      }
    } else {
      // Buffer message for late-registered handlers (max 100 to prevent leak)
      if (this.pendingMessages.length < 100) {
        this.pendingMessages.push(msg);
      }
    }

    // Flush queued messages after AuthResult (server now has our player_id)
    if (msg.type === MessageType.AuthResult && this.messageQueue.length > 0) {
      const toFlush = [...this.messageQueue];
      this.messageQueue.length = 0;
      for (const queued of toFlush) {
        this.send(queued.type, queued.payload);
      }
    }
  }

  private tryReconnect(): void {
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      console.error('[WS] Max reconnect attempts reached');
      this.emitStatus('disconnected');
      return;
    }
    this.reconnectAttempts++;
    const delay = Math.min(this.reconnectDelay * Math.pow(1.5, this.reconnectAttempts - 1), 15000);
    console.log(`[WS] Reconnecting in ${Math.round(delay)}ms (attempt ${this.reconnectAttempts}/${this.maxReconnectAttempts})`);
    this.emitStatus('reconnecting');
    setTimeout(() => this.connect(), delay);
  }

  disconnect(): void {
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this._connected = false;
  }
}
