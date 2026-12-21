import express from "express";
import http from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { randomUUID, randomInt } from "node:crypto";
import * as THREE from "three";

const app = express();
const server = http.createServer(app);

const wss = new WebSocketServer({
  server,
  maxPayload: 4096
});

app.use(express.static("public"));

const rooms = new Map();

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 10;
const RESPAWN_TIME = 3000;

app.get("/health", (req, res) => {
  res.json({
    status: "online",
    game: "STRIKE FRONT",
    version: "0.2.0",
    rooms: rooms.size
  });
});

// ==========================
// КАРТА SANDSTORM
// ==========================

// Формат: X, Z, ширина, глубина, высота

const mapObjects = [
  [0, -30, 62, 2, 7],
  [0, 30, 62, 2, 7],
  [-30, 0, 2, 62, 7],
  [30, 0, 2, 62, 7],

  [-19, -17, 11, 15, 7],
  [17, -19, 12, 10, 6],
  [-18, 15, 12, 13, 8],
  [17, 17, 12, 13, 7],

  [-6, -9, 5, 12, 5],
  [7, 7, 5, 12, 5],

  [-18, 1, 10, 4, 4],
  [18, -3, 10, 4, 5],

  [3, -18, 7, 4, 4],
  [-3, 19, 7, 4, 4],

  [-7, 6, 2.5, 2.5, 2.5],
  [-10, 6, 2.5, 2.5, 2.5],
  [5, -6, 2.5, 2.5, 2.5],
  [12, 4, 2.5, 2.5, 2.5],
  [-12, -5, 2.5, 2.5, 2.5],
  [23, 7, 2.5, 2.5, 2.5],
  [-23, -7, 2.5, 2.5, 2.5],
  [8, 24, 2.5, 2.5, 2.5],
  [-8, -24, 2.5, 2.5, 2.5],
  [0, 0, 2.5, 2.5, 2.5]
];

const collisionBoxes = mapObjects.map(
  ([x, z, w, d, h]) =>
    new THREE.Box3(
      new THREE.Vector3(
        x - w / 2,
        0,
        z - d / 2
      ),
      new THREE.Vector3(
        x + w / 2,
        h,
        z + d / 2
      )
    )
);

const spawns = [
  [0, 25],
  [-26, -25],
  [26, -25],
  [-12, -24],
  [12, -6],
  [0, -26],
  [26, 12],
  [-9, 12],
  [0, -5],
  [-26, 24],
  [16, 26],
  [26, 0]
];

// ==========================
// НАСТРОЙКИ ОРУЖИЯ
// ==========================

const weapons = [
  {
    name: "AK-47",
    damage: 36,
    delay: 105,
    range: 100,
    magazine: 30,
    reserve: 90,
    reload: 2200,
    price: 2700
  },
  {
    name: "GLOCK-18",
    damage: 25,
    delay: 180,
    range: 100,
    magazine: 20,
    reserve: 100,
    reload: 1700,
    price: 200
  },
  {
    name: "AWP",
    damage: 115,
    delay: 1350,
    range: 100,
    magazine: 5,
    reserve: 25,
    reload: 3000,
    price: 4750
  },
  {
    name: "KNIFE",
    damage: 55,
    delay: 500,
    range: 2.3,
    magazine: 0,
    reserve: 0,
    reload: 0,
    price: 0
  },
  {
    name: "M4A1",
    damage: 33,
    delay: 90,
    range: 100,
    magazine: 30,
    reserve: 90,
    reload: 2100,
    price: 2900
  },
  {
    name: "DESERT EAGLE",
    damage: 65,
    delay: 320,
    range: 100,
    magazine: 7,
    reserve: 35,
    reload: 2300,
    price: 700
  },
  {
    name: "P90",
    damage: 24,
    delay: 70,
    range: 80,
    magazine: 50,
    reserve: 100,
    reload: 2800,
    price: 2350
  },
  {
    name: "USP-S",
    damage: 34,
    delay: 170,
    range: 100,
    magazine: 12,
    reserve: 60,
    reload: 1800,
    price: 500
  }
];

// ==========================
// ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ
// ==========================

function send(ws, data) {
  if (
    ws.readyState === WebSocket.OPEN &&
    ws.bufferedAmount < 1024 * 1024
  ) {
    ws.send(JSON.stringify(data));
  }
}

function broadcast(room, data) {
  if (!room) return;

  for (const player of room.players.values()) {
    send(player.ws, data);
  }
}

function createCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

  let code;

  do {
    code = "";

    for (let i = 0; i < 8; i++) {
      code += chars[randomInt(chars.length)];
    }
  } while (rooms.has(code));

  return code;
}

function blocked(x, z) {
  if (Math.abs(x) > 29 || Math.abs(z) > 29) {
    return true;
  }

  return mapObjects.some(([bx, bz, w, d]) =>
    Math.abs(x - bx) < w / 2 + 0.36 &&
    Math.abs(z - bz) < d / 2 + 0.36
  );
}

function getSpawn(room) {
  const options = spawns.filter(([x, z]) => {
    if (blocked(x, z)) return false;

    return [...room.players.values()].every(p =>
      p.hp <= 0 ||
      Math.hypot(p.x - x, p.z - z) > 6
    );
  });

  const available = options.length
    ? options
    : spawns.filter(([x, z]) => !blocked(x, z));

  return available[randomInt(available.length)];
}

function createInventory() {
  return weapons.map((w, i) => ({
    owned: [0, 1, 3].includes(i),
    ammo: w.magazine,
    reserve: w.reserve
  }));
}

function publicPlayer(p) {
  return {
    id: p.id,
    name: p.name,
    x: p.x,
    y: p.y,
    z: p.z,
    yaw: p.yaw,
    hp: p.hp,
    kills: p.kills,
    deaths: p.deaths,
    weapon: p.weapon,
    skin: p.skin,
    crouch: p.crouch
  };
}

function sendInventory(player) {
  send(player.ws, {
    type: "inventory",
    money: player.money,
    weapon: player.weapon,
    inventory: player.inventory,
    reloadRemaining: Math.max(
      0,
      player.reloadEnd - Date.now()
    )
  });
}

function finishReload(player) {
  if (
    !player.reloadEnd ||
    Date.now() < player.reloadEnd
  ) {
    return;
  }

  const index = player.weapon;
  const weapon = weapons[index];
  const item = player.inventory[index];

  const amount = Math.min(
    weapon.magazine - item.ammo,
    item.reserve
  );

  item.ammo += amount;
  item.reserve -= amount;

  player.reloadEnd = 0;

  sendInventory(player);
}

// ==========================
// ВОЗРОЖДЕНИЕ ИГРОКА
// ==========================

function respawn(room, player) {
  if (!room.players.has(player.id)) return;

  const [x, z] = getSpawn(room);

  player.x = x;
  player.y = 0;
  player.z = z;

  player.hp = 100;
  player.money = Math.min(
    16000,
    player.money + 500
  );

  player.crouch = false;
  player.reloadEnd = 0;
  player.nextShot = 0;
  player.lastMove = Date.now();
  player.moveCredit = 0.5;

  player.inventory.forEach((item, i) => {
    item.ammo = weapons[i].magazine;
    item.reserve = weapons[i].reserve;
  });

  send(player.ws, {
    type: "respawn",
    x,
    z,
    hp: 100
  });

  sendInventory(player);
}

// ==========================
// СИСТЕМА ПОПАДАНИЙ
// ==========================

function processShot(room, shooter, data) {
  if (shooter.hp <= 0) return;

  const now = Date.now();

  finishReload(shooter);

  if (
    now < shooter.nextShot ||
    shooter.reloadEnd
  ) {
    return;
  }

  const index = shooter.weapon;
  const weapon = weapons[index];
  const item = shooter.inventory[index];

  if (!weapon || !item.owned) return;

  if (index !== 3 && item.ammo <= 0) {
    sendInventory(shooter);
    return;
  }

  if (
    !Array.isArray(data.direction) ||
    data.direction.length !== 3 ||
    !data.direction.every(Number.isFinite)
  ) {
    return;
  }

  const direction = new THREE.Vector3(
    ...data.direction
  );

  if (
    direction.length() < 0.9 ||
    direction.length() > 1.1
  ) {
    return;
  }

  direction.normalize();

  shooter.nextShot = now + weapon.delay;

  if (index !== 3) {
    item.ammo--;
  }

  sendInventory(shooter);

  const origin = new THREE.Vector3(
    shooter.x,
    shooter.y + (shooter.crouch ? 1.12 : 1.65),
    shooter.z
  );

  const ray = new THREE.Ray(
    origin,
    direction
  );

  const point = new THREE.Vector3();

  let nearest = weapon.range;
  let victim = null;
  let headshot = false;

  // Проверяем стены

  for (const box of collisionBoxes) {
    if (ray.intersectBox(box, point)) {
      nearest = Math.min(
        nearest,
        point.distanceTo(origin)
      );
    }
  }

  // Проверяем других игроков

  for (const target of room.players.values()) {
    if (
      target.id === shooter.id ||
      target.hp <= 0
    ) {
      continue;
    }

    const height = target.crouch
      ? 1.35
      : 1.9;

    const body = new THREE.Box3(
      new THREE.Vector3(
        target.x - 0.35,
        target.y,
        target.z - 0.28
      ),
      new THREE.Vector3(
        target.x + 0.35,
        target.y + height - 0.4,
        target.z + 0.28
      )
    );

    const head = new THREE.Box3(
      new THREE.Vector3(
        target.x - 0.23,
        target.y + height - 0.4,
        target.z - 0.23
      ),
      new THREE.Vector3(
        target.x + 0.23,
        target.y + height,
        target.z + 0.23
      )
    );

    for (const [hitbox, isHead] of [
      [body, false],
      [head, true]
    ]) {
      if (!ray.intersectBox(hitbox, point)) {
        continue;
      }

      const distance = point.distanceTo(origin);

      if (distance < nearest) {
        nearest = distance;
        victim = target;
        headshot = isHead;
      }
    }
  }

  broadcast(room, {
    type: "shot",
    id: shooter.id,
    weapon: index,
    direction: direction.toArray(),
    distance: nearest
  });

  if (!victim) return;

  const damage = weapon.damage *
    (headshot && index !== 3 ? 3 : 1);

  victim.hp = Math.max(
    0,
    victim.hp - damage
  );

  send(shooter.ws, {
    type: "hit",
    headshot,
    damage
  });

  send(victim.ws, {
    type: "damage",
    damage,
    hp: victim.hp,
    attacker: shooter.name
  });

  if (victim.hp === 0) {
    shooter.kills++;
    victim.deaths++;

    victim.reloadEnd = 0;

    const reward = index === 3
      ? 1500
      : 300;

    shooter.money = Math.min(
      16000,
      shooter.money + reward
    );

    sendInventory(shooter);

    broadcast(room, {
      type: "kill",
      killer: shooter.name,
      killerId: shooter.id,
      victim: victim.name,
      victimId: victim.id,
      weapon: index,
      headshot,
      reward
    });

    setTimeout(() => {
      respawn(room, victim);
    }, RESPAWN_TIME);
  }
}

// ==========================
// МАГАЗИН ОРУЖИЯ
// ==========================

function buyWeapon(player, index) {
  if (player.hp <= 0) return;

  if (
    !Number.isInteger(index) ||
    !weapons[index]
  ) return;

  const weapon = weapons[index];
  const item = player.inventory[index];

  if (!item.owned) {
    if (player.money < weapon.price) {
      send(player.ws, {
        type: "notice",
        text: "Недостаточно денег"
      });

      return;
    }

    player.money -= weapon.price;
    item.owned = true;
  }

  player.weapon = index;
  player.reloadEnd = 0;

  sendInventory(player);

  send(player.ws, {
    type: "notice",
    text: "Выбрано: " + weapon.name
  });
}

// ==========================
// ПОДКЛЮЧЕНИЕ ИГРОКОВ
// ==========================

wss.on("connection", ws => {
  let player = null;
  let room = null;

  const id = randomUUID();

  let messageCount = 0;
  let messageWindow = Date.now();

  ws.isAlive = true;

  ws.on("pong", () => {
    ws.isAlive = true;
  });

  ws.on("message", raw => {
    const now = Date.now();

    if (now - messageWindow >= 1000) {
      messageWindow = now;
      messageCount = 0;
    }

    messageCount++;

    if (messageCount > 120) return;

    let data;

    try {
      data = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (!data || typeof data !== "object") {
      return;
    }

    // Создание или вход в комнату

    if (
      data.type === "create" ||
      data.type === "join"
    ) {
      if (player) return;

      let code;

      if (data.type === "create") {
        code = createCode();

        rooms.set(code, {
          code,
          players: new Map(),
          map: "Sandstorm",
          mode: "Deathmatch"
        });
      } else {
        code = String(data.room || "")
          .trim()
          .toUpperCase();

        if (!rooms.has(code)) {
          send(ws, {
            type: "error",
            message: "Комната не найдена"
          });

          return;
        }
      }

      room = rooms.get(code);

      if (room.players.size >= MAX_PLAYERS) {
        send(ws, {
          type: "error",
          message: "Комната заполнена"
        });

        return;
      }

      const [x, z] = getSpawn(room);

      const name = String(
        data.name || "Player"
      )
        .replace(/[<>\u0000-\u001f]/g, "")
        .trim()
        .slice(0, 18) || "Player";

      player = {
        id,
        ws,
        name,

        x,
        y: 0,
        z,

        yaw: 0,
        hp: 100,

        kills: 0,
        deaths: 0,

        money: 800,

        weapon: 0,
        skin: 0,

        crouch: false,

        inventory: createInventory(),

        nextShot: 0,
        reloadEnd: 0,

        lastMove: Date.now(),
        moveCredit: 0.5,

        lastChat: 0
      };

      room.players.set(id, player);

      send(ws, {
        type: "joined",
        id,
        room: code,
        x,
        z,
        map: room.map,
        mode: room.mode,
        objects: mapObjects,
        weapons,
        maxPlayers: MAX_PLAYERS
      });

      sendInventory(player);

      broadcast(room, {
        type: "notice",
        text: `${name} подключился к игре`
      });

      return;
    }

    if (!player || !room) return;

    // Перемещение

    if (data.type === "move") {
      if (player.hp <= 0) return;

      const { x, y, z, yaw } = data;

      if (
        ![x, y, z, yaw].every(Number.isFinite)
      ) return;

      const dt = Math.min(
        (now - player.lastMove) / 1000,
        0.5
      );

      player.lastMove = now;

      player.moveCredit = Math.min(
        3,
        player.moveCredit + dt * 7.5
      );

      const distance = Math.hypot(
        x - player.x,
        z - player.z
      );

      if (
        blocked(x, z) ||
        y < 0 ||
        y > 1.5 ||
        distance > player.moveCredit
      ) {
        send(ws, {
          type: "correction",
          x: player.x,
          y: player.y,
          z: player.z
        });

        return;
      }

      player.moveCredit -= distance;

      player.x = x;
      player.y = y;
      player.z = z;
      player.yaw = yaw;
      player.crouch = !!data.crouch;
    }

    // Стрельба

    if (data.type === "shoot") {
      processShot(room, player, data);
    }

    // Перезарядка

    if (data.type === "reload") {
      if (
        player.hp <= 0 ||
        player.reloadEnd ||
        player.weapon === 3
      ) return;

      const weapon = weapons[player.weapon];
      const item = player.inventory[player.weapon];

      if (
        item.ammo >= weapon.magazine ||
        item.reserve <= 0
      ) return;

      player.reloadEnd =
        Date.now() + weapon.reload;

      sendInventory(player);
    }

    // Смена оружия

    if (data.type === "equip") {
      const index = data.weapon;

      if (
        !Number.isInteger(index) ||
        !player.inventory[index]?.owned ||
        player.hp <= 0
      ) return;

      player.weapon = index;
      player.reloadEnd = 0;

      sendInventory(player);
    }

    // Покупка оружия

    if (data.type === "buy") {
      buyWeapon(player, data.weapon);
    }

    // Смена скина

    if (data.type === "skin") {
      if (
        Number.isInteger(data.skin) &&
        data.skin >= 0 &&
        data.skin < 12
      ) {
        player.skin = data.skin;
      }
    }

    // Игровой чат

    if (data.type === "chat") {
      if (Date.now() - player.lastChat < 700) {
        return;
      }

      const text = String(data.text || "")
        .replace(/[<>\u0000-\u001f]/g, "")
        .trim()
        .slice(0, 160);

      if (!text) return;

      player.lastChat = Date.now();

      broadcast(room, {
        type: "chat",
        name: player.name,
        id: player.id,
        text
      });
    }

    // Проверка задержки

    if (data.type === "ping") {
      send(ws, {
        type: "pong",
        time: data.time
      });
    }
  });

  // Отключение игрока

  ws.on("close", () => {
    if (!player || !room) return;

    room.players.delete(player.id);

    broadcast(room, {
      type: "notice",
      text: `${player.name} вышел из игры`
    });

    if (room.players.size === 0) {
      rooms.delete(room.code);
    }
  });

  ws.on("error", () => {
    ws.terminate();
  });
});

// ==========================
// СИНХРОНИЗАЦИЯ ИГРЫ
// ==========================

setInterval(() => {
  for (const room of rooms.values()) {
    for (const player of room.players.values()) {
      finishReload(player);
    }

    const players = [
      ...room.players.values()
    ].map(publicPlayer);

    broadcast(room, {
      type: "state",
      players,
      serverTime: Date.now()
    });
  }
}, 50);

// Проверка соединения

setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      ws.terminate();
      continue;
    }

    ws.isAlive = false;

    if (ws.readyState === WebSocket.OPEN) {
      ws.ping();
    }
  }
}, 30000);

// ==========================
// ЗАПУСК СЕРВЕРА
// ==========================

server.listen(PORT, "0.0.0.0", () => {
  console.log("==============================");
  console.log(" STRIKE FRONT ONLINE");
  console.log(" Version: 0.2.0");
  console.log(" Server started successfully");
  console.log(` Port: ${PORT}`);
  console.log(` http://localhost:${PORT}`);
  console.log("==============================");
});
