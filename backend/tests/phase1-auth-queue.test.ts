import "./setup-env.js";
import test from "node:test";
import assert from "node:assert/strict";
import request from "supertest";

import { createApp } from "../src/app.js";
import { closeDatabase, initDatabase, query } from "../src/db/client.js";
import { closeRedis } from "../src/cache/redis.js";
import { seedDatabase } from "../src/db/seed.js";

const app = createApp();

test.before(async () => {
  await initDatabase();
  await seedDatabase({
    seatsPerSection: 25,
    onlyShowId: "show-diljit-ludhiana",
  });
});

test.after(async () => {
  await closeDatabase();
  await closeRedis();
});

test("GET /health reports database and redis ready", async () => {
  const res = await request(app).get("/health");
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "ok");
  assert.ok(res.body.database);
  assert.ok(res.body.redis);
});

test("Seeded show contains seats across sections", async () => {
  const res = await query<{ count: string }>(
    "SELECT COUNT(*)::text AS count FROM seats WHERE show_id = $1",
    ["show-diljit-ludhiana"]
  );
  assert.equal(Number(res.rows[0].count), 500);
});

test("Google auth providers endpoint and demo Google sign-in + /me", async () => {
  const providersRes = await request(app).get("/api/auth/providers");
  assert.equal(providersRes.status, 200);
  assert.equal(providersRes.body.demoAllowed, true);

  const authRes = await request(app).post("/api/auth/google/demo").send({
    email: "moksh.google@example.com",
    name: "Moksh",
  });
  assert.equal(authRes.status, 200);
  assert.equal(authRes.body.user.email, "moksh.google@example.com");
  assert.ok(authRes.body.token);

  const unauthMe = await request(app).get("/api/auth/me");
  assert.equal(unauthMe.status, 401);

  const authMe = await request(app)
    .get("/api/auth/me")
    .set("Authorization", `Bearer ${authRes.body.token}`);
  assert.equal(authMe.status, 200);
  assert.equal(authMe.body.user.email, "moksh.google@example.com");
});

test("Virtual waiting room issues signed admission pass and rejects tampered passes", async () => {
  const authRes = await request(app).post("/api/auth/google/demo").send({
    email: "moksh.google@example.com",
    name: "Moksh",
  });
  const jwtToken = authRes.body.token as string;

  const joinRes = await request(app)
    .post("/api/queue/show-diljit-ludhiana/join")
    .set("Authorization", `Bearer ${jwtToken}`);
  assert.equal(joinRes.status, 200);
  assert.equal(joinRes.body.admitted, true);
  assert.ok(joinRes.body.admissionToken);

  const okPass = await request(app)
    .get("/api/queue/show-diljit-ludhiana/verify-pass")
    .set("Authorization", `Bearer ${jwtToken}`)
    .set("x-admission-token", joinRes.body.admissionToken);
  assert.equal(okPass.status, 200);
  assert.equal(okPass.body.valid, true);

  const noPass = await request(app)
    .get("/api/queue/show-diljit-ludhiana/verify-pass")
    .set("Authorization", `Bearer ${jwtToken}`);
  assert.equal(noPass.status, 423);

  const wrongShow = await request(app)
    .get("/api/queue/show-aandam-bhakti/verify-pass")
    .set("Authorization", `Bearer ${jwtToken}`)
    .set("x-admission-token", joinRes.body.admissionToken);
  assert.equal(wrongShow.status, 423);
});
