// 実行方法: リポジトリのルートで `node --test server/tests/resilience.test.js`
// 切断と不正なアクセスでサーバーや試合が止まらないことの確認。
// メッセージの届く順番には頼らず、部屋の状態を直接見て待つ。
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { createServer } = require("../server.js");
const { createRoomStore } = require("../rooms.js");

// seed 4753：夜がタイムアウトで解決したとき、人間は2人とも生存する。
function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function until(check, label, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`timeout: ${label}`);
}

async function withServer(options, fn) {
  const rooms = createRoomStore();
  const server = createServer({ rooms, random: seededRandom(4753), ...options });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const clients = [];
  const connect = async (first) => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}/ws`);
    const got = [];
    clients.push(ws);
    ws.addEventListener("message", (event) => got.push(JSON.parse(event.data)));
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve);
      ws.addEventListener("error", reject);
    });
    const send = (msg) => ws.send(JSON.stringify(msg));
    send(first);
    const firstReply = () => got.find(msg => msg.type !== "heartbeat");
    await until(firstReply, first.type);
    return { ws, send, got, reply: firstReply() };
  };
  try {
    await fn({ rooms, connect, port: server.address().port });
  } finally {
    for (const ws of clients) ws.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

async function twoPlayers({ rooms, connect }) {
  const host = await connect({ type: "createRoom" });
  const code = host.reply.code;
  const guest = await connect({ type: "joinRoom", code });
  return { host, guest, code, room: rooms.getRoom(code) };
}

// 生の1行目を送る（fetch は壊れた URL を送る前に直してしまうため）。
function rawStatus(port, target, headers = "Connection: close\r\n") {
  return new Promise((resolve) => {
    let out = "";
    const socket = net.connect(port, "127.0.0.1", () =>
      socket.write(`GET ${target} HTTP/1.1\r\nHost: x\r\n${headers}\r\n`)
    );
    // 返事がなければ切る（失敗したときにテストが終わらなくなるのを防ぐ）。
    socket.setTimeout(2000, () => socket.destroy());
    socket.on("data", (data) => (out += data));
    socket.on("error", () => {});
    socket.on("close", () => resolve(out.slice(9, 12)));
  });
}

test("全員切断：夜の間に全員が切れても試合は進み、戻った人が続きに参加できる", async () => {
  await withServer({ nightTimeoutMs: 150, voteTimeoutMs: 60000 }, async (ctx) => {
    const { host, guest, code, room } = await twoPlayers(ctx);
    host.send({ type: "startGame" });
    await until(() => room.game, "startGame");
    host.ws.close();
    guest.ws.close();
    // 朝で止まらず、投票まで進んで締め切りを待つ。
    await until(() => room.game.phase === "vote", "vote");
    const again = await ctx.connect({ type: "reconnect", code, token: host.reply.token });
    assert.equal(again.reply.view.phase, "vote");
    const target = room.game.players.find((p) => p.alive && p.id !== 0).id;
    again.send({ type: "vote", targetId: target });
    await until(() => again.got.some((m) => m.type === "voteAccepted"), "voteAccepted");
  });
});

test("全員切断：投票中に全員が切れても、翌日以降が進んで決着する", async () => {
  // seed 1：投票に全員が棄権しても決着せず、翌日の夜へ続く。
  const random = seededRandom(1);
  await withServer({ random, nightTimeoutMs: 60, discussTimeoutMs: 40, voteTimeoutMs: 100 }, async (ctx) => {
    const { host, guest, room } = await twoPlayers(ctx);
    host.send({ type: "startGame" });
    await until(() => room.game && room.game.phase === "vote", "vote");
    host.ws.close();
    guest.ws.close();
    await until(() => room.game.phase === "end", "end");
    assert.ok(room.game.winText);
  });
});

test("おかしな URL：400 か切断で返し、サーバーは動き続ける", async () => {
  await withServer({}, async ({ port, connect }) => {
    const upgrade = "Connection: Upgrade\r\nUpgrade: websocket\r\n";
    for (const target of ["/%", "/%E0%A4%A", "//", "http://[", "/%00"]) {
      assert.equal(await rawStatus(port, target), "400", target);
      assert.equal(await rawStatus(port, target, upgrade), "", `${target}（Upgrade）`);
    }
    assert.equal((await connect({ type: "createRoom" })).reply.type, "roomCreated");
  });
});

test("静的配信：ドットで始まるフォルダの中身は、書き方を変えても 404 になる", async () => {
  // 置き場所の途中にドットのフォルダがあっても、配るべきものは配る。
  const root = fs.mkdtempSync(path.join(os.tmpdir(), ".fake-bloom-"));
  try {
    fs.mkdirSync(path.join(root, ".git", "objects"), { recursive: true });
    fs.writeFileSync(path.join(root, ".git", "config"), "x");
    fs.writeFileSync(path.join(root, ".git", "objects", "a"), "x");
    fs.writeFileSync(path.join(root, "game-logic.js"), "ok");
    await withServer({ root }, async ({ port }) => {
      for (const target of ["/.git/config", "/.git/objects/a", "/%2egit/config", "/x/..%2f.git/config"]) {
        assert.equal(await rawStatus(port, target), "404", target);
      }
      assert.equal(await rawStatus(port, "/game-logic.js"), "200");
    });
  } finally {
    fs.rmSync(root, { recursive: true });
  }
});

test("復帰後に古い接続の切断が遅れて届いても、切断中に戻らない", async () => {
  await withServer({ nightTimeoutMs: 60, voteTimeoutMs: 60000 }, async (ctx) => {
    const { host, guest, code, room } = await twoPlayers(ctx);
    host.send({ type: "startGame" });
    await until(() => room.game && room.game.phase === "discussion", "discussion");
    const again = await ctx.connect({ type: "reconnect", code, token: guest.reply.token });
    guest.ws.close();
    await until(() => guest.ws.readyState === WebSocket.CLOSED, "古い接続の切断");
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(room.players[1].connected, true);
    assert.equal(room.game.discussionDone.has(1), false);
    // 今の接続が切れたら、これまでどおり切断中になる。
    again.ws.close();
    await until(() => !room.players[1].connected, "今の接続の切断");
    assert.equal(room.game.discussionDone.has(1), true);
  });
});

test("投票前からの切断：棄権になり、残りの人の投票だけで集計される。戻れば投票できる", async () => {
  await withServer({ nightTimeoutMs: 100, voteTimeoutMs: 60000 }, async (ctx) => {
    const { host, guest, code, room } = await twoPlayers(ctx);
    host.send({ type: "startGame" });
    await until(() => room.game, "startGame");
    guest.ws.close();
    await until(() => room.game.phase === "discussion", "discussion");
    host.send({ type: "discussionDone" });
    await until(() => room.game.phase === "vote", "vote");
    assert.equal(room.game.voteAbstained.has(1), true);
    // 戻ると棄権が外れ、また切れると棄権に戻る。
    const again = await ctx.connect({ type: "reconnect", code, token: guest.reply.token });
    assert.equal(room.game.voteAbstained.has(1), false);
    again.ws.close();
    await until(() => room.game.voteAbstained.has(1), "棄権");
    // 締め切り（60秒）を待たずに集計される。
    const target = room.game.players.find((p) => p.alive && p.id > 1).id;
    host.send({ type: "vote", targetId: target });
    await until(() => host.got.some((m) => m.type === "voteResolved" || m.type === "gameEnded"), "集計");
  });
});

test("切断中の決着：戻った本人にだけ結果発表が届く。決着前に戻っても届かない", async () => {
  await withServer({ nightTimeoutMs: 100, discussTimeoutMs: 20, voteTimeoutMs: 40 }, async (ctx) => {
    const { host, guest, code, room } = await twoPlayers(ctx);
    host.send({ type: "startGame" });
    await until(() => room.game, "startGame");
    guest.ws.close();
    const early = await ctx.connect({ type: "reconnect", code, token: guest.reply.token });
    await until(() => early.got.some((m) => m.type === "roomUpdate"), "roomUpdate");
    assert.notEqual(early.reply.view.phase, "end");
    assert.equal(early.got.some((m) => m.type === "gameEnded"), false);
    early.ws.close();
    const ended = (c) => c.got.filter((m) => m.type === "gameEnded");
    await until(() => ended(host).length === 1, "決着");
    const again = await ctx.connect({ type: "reconnect", code, token: guest.reply.token });
    await until(() => ended(again).length === 1, "gameEnded");
    assert.deepEqual(ended(again)[0].result, ended(host)[0].result);
    assert.equal(ended(again)[0].view.me.id, 1);
    assert.equal(ended(host).length, 1);
  });
});

test("全員切断：議論の途中で全員が切れても、その日の投票は締め切りまで待つ", async () => {
  await withServer({ nightTimeoutMs: 60, voteTimeoutMs: 60000 }, async (ctx) => {
    const { host, guest, code, room } = await twoPlayers(ctx);
    host.send({ type: "startGame" });
    await until(() => room.game && room.game.phase === "discussion", "discussion");
    guest.ws.close();
    await until(() => !room.players[1].connected, "ゲストの切断");
    host.ws.close();
    await until(() => !room.players[0].connected, "ホストの切断");
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(room.game.day, 1);
    assert.equal(room.game.phase, "vote");
    // 戻れば、その日の投票ができる。
    const again = await ctx.connect({ type: "reconnect", code, token: host.reply.token });
    const target = room.game.players.find((p) => p.alive && p.id > 1).id;
    again.send({ type: "vote", targetId: target });
    await until(() => again.got.some((m) => m.type === "voteAccepted"), "voteAccepted");
  });
});

test("全員切断：投票に戻った人が投票せずに再び切れても、締め切りまで待つ", async () => {
  await withServer({ nightTimeoutMs: 60, voteTimeoutMs: 60000 }, async (ctx) => {
    const { host, guest, code, room } = await twoPlayers(ctx);
    host.send({ type: "startGame" });
    await until(() => room.game && room.game.phase === "discussion", "discussion");
    guest.ws.close();
    host.ws.close();
    await until(() => room.game.phase === "vote", "vote");
    const reconnect = () => ctx.connect({ type: "reconnect", code, token: host.reply.token });
    const again = await reconnect();
    assert.equal(room.game.voteAbstained.has(0), false);
    again.ws.close();
    await until(() => !room.players[0].connected, "ホストの再切断");
    assert.equal(room.game.day, 1);
    assert.equal(room.game.phase, "vote");
    assert.equal(room.game.voteAbstained.has(0), true);

    const back = await reconnect();
    const target = room.game.players.find((p) => p.alive && p.id > 1).id;
    back.send({ type: "vote", targetId: target });
    await until(() => back.got.some((m) => m.type === "voteAccepted"), "voteAccepted");
  });
});

test("全員切断：投票中に全員が切れても、その日の投票は締め切りまで待つ", async () => {
  await withServer({ nightTimeoutMs: 60, discussTimeoutMs: 40, voteTimeoutMs: 60000 }, async (ctx) => {
    const { host, guest, room } = await twoPlayers(ctx);
    host.send({ type: "startGame" });
    await until(() => room.game && room.game.phase === "vote", "vote");
    guest.ws.close();
    host.ws.close();
    await until(() => room.players.every((p) => !p.connected), "全員の切断");
    assert.equal(room.game.day, 1);
    assert.equal(room.game.phase, "vote");
    assert.equal(room.game.voteAbstained.size, 2);
  });
});

test("全員切断：締め切りを待つ間に脱落済みの人が切れても、集計を早めない", async () => {
  await withServer({ nightTimeoutMs: 100, voteTimeoutMs: 60000 }, async (ctx) => {
    const { host, guest, room } = await twoPlayers(ctx);
    host.send({ type: "startGame" });
    await until(() => room.game, "startGame");
    // ホストは脱落して見ているだけ、生存中のゲストは夜から切断中にする。
    room.game.players[0].alive = false;
    guest.ws.close();
    await until(() => room.game.phase === "vote", "vote");
    assert.equal(room.game.voteAbstained.has(1), true);
    host.ws.close();
    await until(() => !room.players[0].connected, "ホストの切断");
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(room.game.day, 1);
    assert.equal(room.game.phase, "vote");
  });
});

test("終了の合図なしで通信だけ終わっても切断に気づき、残りの人で議論が終わる", async () => {
  await withServer({ nightTimeoutMs: 60, voteTimeoutMs: 60000 }, async (ctx) => {
    const host = await ctx.connect({ type: "createRoom" });
    const room = ctx.rooms.getRoom(host.reply.code);
    // WebSocket は必ず合図を送って閉じるので、生の通信で参加する。
    const raw = net.connect({ port: ctx.port, host: "127.0.0.1", allowHalfOpen: true });
    raw.on("error", () => {});
    raw.on("data", () => {});
    try {
      raw.write(
        "GET /ws HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n" +
          "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n"
      );
      await new Promise((resolve) => raw.once("data", resolve));
      const body = Buffer.from(JSON.stringify({ type: "joinRoom", code: room.code }));
      // マスクの鍵を0にすると、本文はそのままの並びで送れる。
      raw.write(Buffer.concat([Buffer.from([0x81, 0x80 | body.length, 0, 0, 0, 0]), body]));
      await until(() => room.players.length === 2, "参加");
      host.send({ type: "startGame" });
      await until(() => room.game && room.game.phase === "discussion", "discussion");
      raw.end();
      await until(() => !room.players[1].connected, "切断");
      host.send({ type: "discussionDone" });
      await until(() => room.game.phase === "vote", "vote");
      assert.equal(room.game.voteAbstained.has(1), true);
    } finally {
      // 切断に気づけない版でもテストが固まらず不合格で終わるよう、強制切断する。
      raw.resetAndDestroy();
    }
  });
});

const heartbeatOptions = { heartbeatIntervalMs: 20, heartbeatTimeoutMs: 100 };

test("無音検知：入室後に pong を返さない席は切断扱いになる", async () => {
  await withServer(heartbeatOptions, async ({ port, rooms, connect }) => {
    const host = await connect({ type: "createRoom" });
    const code = host.reply.code;
    const room = rooms.getRoom(code);
    const socket = net.connect(port, "127.0.0.1");
    let received = Buffer.alloc(0);
    socket.on("data", chunk => { received = Buffer.concat([received, chunk]); });
    try {
      socket.write([
        "GET /ws HTTP/1.1", "Host: localhost", "Connection: Upgrade", "Upgrade: websocket",
        "Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", "", "",
      ].join("\r\n"));
      await until(() => received.includes("\r\n\r\n"), "接続の確立");
      assert.match(received.toString(), /^HTTP\/1.1 101/);
      // 入室のテキストだけをマスクして送り、以後は受信だけにする。
      const body = Buffer.from(JSON.stringify({ type: "joinRoom", code }));
      const mask = Buffer.from([1, 2, 3, 4]);
      socket.write(Buffer.concat([
        Buffer.from([0x81, 0x80 | body.length]), mask,
        body.map((byte, i) => byte ^ mask[i % 4]),
      ]));
      await until(() => room.players[1]?.connected, "入室");
      await until(() => socket.closed && !room.players[1].connected, "無音の席の切断");
      assert.ok(received.includes(Buffer.from([0x89, 0])));
      assert.ok(received.includes('{"type":"heartbeat"}'));
    } finally {
      socket.destroy();
    }
  });
});

test("無音検知：自動で pong を返すだけで接続が続く", async () => {
  await withServer(heartbeatOptions, async ({ connect, rooms }) => {
    const { ws, got, reply } = await connect({ type: "createRoom" });
    await until(() => got.filter(msg => msg.type === "heartbeat").length >= 8, "定期確認の継続");
    assert.equal(ws.readyState, WebSocket.OPEN);
    assert.equal(rooms.getRoom(reply.code).players[0].connected, true);
  });
});
