import Phaser from 'phaser';
import {
  MessageType,
  type ChunkDataPayload,
  type WebSocketClient,
} from '../../network/WebSocketClient';
import { worldToScreen } from '../../utils/IsoMath';
import { CHUNK_SIZE } from '../../utils/Constants';
import { pickPropForTile, propHash, SHEET_TOWN } from '../../theme/spriteMapping';
import { TERRAIN_ORIGIN_Y } from '../../theme/isometricAssetGenerator';

const TILE_KEYS: Record<number, string> = {
  0: 'tile_grass',
  1: 'tile_water',
  2: 'tile_sand',
  3: 'tile_stone',
  4: 'tile_snow',
  5: 'tile_forest',
  6: 'tile_swamp',
  7: 'tile_town',
};

const WATER_FRAME_COUNT = 4;
const WATER_ANIM_INTERVAL = 220; // ms per frame (~4.5 fps)

export type RenderedChunkMap = Map<string, Phaser.GameObjects.Image[]>;
export type LoadedChunkSet = Set<string>;

// Track water tiles for animation
const waterTiles: { img: Phaser.GameObjects.Image; phase: number }[] = [];
let waterFrame = 0;
let waterTimer: Phaser.Time.TimerEvent | null = null;

function destroyChunkTiles(tiles: Phaser.GameObjects.Image[]): void {
  const tileSet = new Set(tiles);
  // Remove water tiles that belong to this chunk
  for (let i = waterTiles.length - 1; i >= 0; i--) {
    if (tileSet.has(waterTiles[i].img)) {
      waterTiles.splice(i, 1);
    }
  }
  tiles.forEach((tile) => tile.destroy());
}

function getTownBuildingAt(tileType: number, gridX: number, gridY: number): string | null {
  if (tileType !== 7) return null;

  // One deterministic building anchor per 8x8 town-cell. This keeps placement
  // stable across chunk reloads and prevents buildings from clustering.
  const cellSize = 8;
  const cellX = Math.floor(gridX / cellSize);
  const cellY = Math.floor(gridY / cellSize);
  const anchorX = cellX * cellSize + Math.floor(propHash(cellX, cellY, 908) * cellSize);
  const anchorY = cellY * cellSize + Math.floor(propHash(cellX, cellY, 909) * cellSize);
  if (gridX !== anchorX || gridY !== anchorY) return null;

  const variant = propHash(cellX, cellY, 910);
  if (variant < 0.25) return 'town_shop';
  if (variant < 0.62) return 'town_house_large';
  return 'town_house_small';
}

const TOWN_HOUSE_PARTS = [
  // Blue tiled roof: two rows of three original 16×16 Kenney tiles.
  { frame: 48, x: 0, y: 0 }, { frame: 49, x: 1, y: 0 }, { frame: 50, x: 2, y: 0 },
  { frame: 60, x: 0, y: 1 }, { frame: 61, x: 1, y: 1 }, { frame: 62, x: 2, y: 1 },
  // Stone facade, two windows and a centered wooden door.
  { frame: 76, x: 0, y: 2 }, { frame: 84, x: 1, y: 2 }, { frame: 76, x: 2, y: 2 },
  { frame: 77, x: 0, y: 3 }, { frame: 85, x: 1, y: 3 }, { frame: 77, x: 2, y: 3 },
] as const;

function addKenneyTownHouse(
  scene: Phaser.Scene,
  groundX: number,
  groundY: number,
): Phaser.GameObjects.Image[] {
  const scale = 2.5;
  const tileSize = 16 * scale;
  const left = groundX - (tileSize * 3) / 2;
  const top = groundY - tileSize * 4 + 3;
  const depth = groundY + 3;

  return TOWN_HOUSE_PARTS.map(({ frame, x, y }) => {
    const part = scene.add.image(left + x * tileSize, top + y * tileSize, SHEET_TOWN, frame);
    part.setOrigin(0, 0);
    part.setScale(scale);
    part.setDepth(depth);
    return part;
  });
}

function buildChunkTiles(
  scene: Phaser.Scene,
  baseX: number,
  baseY: number,
  tiles: number[][],
): Phaser.GameObjects.Image[] {
  const renderedTiles: Phaser.GameObjects.Image[] = [];

  for (let y = 0; y < tiles.length; y++) {
    for (let x = 0; x < (tiles[y]?.length ?? 0); x++) {
      const wx = baseX + x;
      const wy = baseY + y;
      const tileType = tiles[y][x];
      const screenPos = worldToScreen(wx, wy);

      // Water tiles use phase-offset animated frames
      const isWater = tileType === 1;
      const phase = isWater ? Math.floor(propHash(wx, wy, 77) * WATER_FRAME_COUNT) : 0;
      const tileKey = isWater ? `tile_water_${phase}` : (TILE_KEYS[tileType] || 'tile_grass');

      const tile = scene.add.image(screenPos.x, screenPos.y, tileKey);
      tile.setOrigin(0.5, TERRAIN_ORIGIN_Y);
      tile.setDepth(screenPos.y - 10000);
      renderedTiles.push(tile);

      if (isWater) {
        waterTiles.push({ img: tile, phase });
      }
      const propInfo = pickPropForTile(tileType, wx, wy);
      if (propInfo) {
        const isCompleteTree = Boolean(propInfo.texture);
        const prop = isCompleteTree
          ? scene.add.image(screenPos.x, screenPos.y - 4, propInfo.texture!)
          : scene.add.image(screenPos.x, screenPos.y - 12, propInfo.sheet, propInfo.frame);
        prop.setOrigin(0.5, 1);
        prop.setScale(isCompleteTree ? 1.35 : 2.5);
        // Sort by the tree's ground contact point so the player can pass behind/in front.
        prop.setDepth(screenPos.y + 2);
        prop.setAlpha(1);
        renderedTiles.push(prop);
      }

      // Assemble a complete house from original Kenney Tiny Town tiles.
      if (getTownBuildingAt(tileType, wx, wy)) {
        renderedTiles.push(...addKenneyTownHouse(scene, screenPos.x, screenPos.y));
      }
    }
  }

  return renderedTiles;
}

export function requestChunksAround(
  network: Pick<WebSocketClient, 'send'>,
  loadedChunks: LoadedChunkSet,
  cx: number,
  cy: number,
  radius = 2,
): void {
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dy = -radius; dy <= radius; dy++) {
      const key = `${cx + dx},${cy + dy}`;
      if (loadedChunks.has(key)) {
        continue;
      }

      loadedChunks.add(key);
      network.send(MessageType.RequestChunk, { chunkX: cx + dx, chunkY: cy + dy });
    }
  }
}

export function evictDistantChunks(
  chunkTiles: RenderedChunkMap,
  loadedChunks: LoadedChunkSet,
  cx: number,
  cy: number,
  maxDist = 4,
): void {
  for (const [key, tiles] of Array.from(chunkTiles.entries())) {
    const [chunkX, chunkY] = key.split(',').map(Number);
    if (Math.abs(chunkX - cx) <= maxDist && Math.abs(chunkY - cy) <= maxDist) {
      continue;
    }

    destroyChunkTiles(tiles);
    chunkTiles.delete(key);
    loadedChunks.delete(key);
  }
}

export function renderChunkData(
  scene: Phaser.Scene,
  chunkTiles: RenderedChunkMap,
  loadedChunks: LoadedChunkSet,
  chunk: ChunkDataPayload,
): void {
  const key = `${chunk.chunkX},${chunk.chunkY}`;
  const existing = chunkTiles.get(key);
  if (existing) {
    destroyChunkTiles(existing);
  }

  loadedChunks.add(key);
  const baseX = chunk.chunkX * CHUNK_SIZE;
  const baseY = chunk.chunkY * CHUNK_SIZE;
  const renderedTiles = buildChunkTiles(scene, baseX, baseY, chunk.tiles);
  chunkTiles.set(key, renderedTiles);
}

export function clearRenderedChunks(
  chunkTiles: RenderedChunkMap,
  loadedChunks: LoadedChunkSet,
): void {
  for (const tiles of chunkTiles.values()) {
    destroyChunkTiles(tiles);
  }

  chunkTiles.clear();
  loadedChunks.clear();
  waterTiles.length = 0;
}

/** Start cycling water tile textures. Call once from the game scene. */
export function startWaterAnimation(scene: Phaser.Scene): void {
  if (waterTimer) return;
  waterTimer = scene.time.addEvent({
    delay: WATER_ANIM_INTERVAL,
    loop: true,
    callback: () => {
      waterFrame = (waterFrame + 1) % WATER_FRAME_COUNT;
      for (const wt of waterTiles) {
        const frame = (wt.phase + waterFrame) % WATER_FRAME_COUNT;
        wt.img.setTexture(`tile_water_${frame}`);
      }
    },
  });
}

/** Stop water animation (on scene shutdown). */
export function stopWaterAnimation(): void {
  if (waterTimer) {
    waterTimer.destroy();
    waterTimer = null;
  }
  waterTiles.length = 0;
  waterFrame = 0;
}
