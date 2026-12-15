import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mock, test } from "node:test";
import { fileURLToPath } from "node:url";

if (typeof mock.module === "function") {
  await runTests();
} else {
  test("reservation management behavior", () => {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    execFileSync(process.execPath, ["--experimental-test-module-mocks", "--test", fileURLToPath(import.meta.url)], { env });
  });
}

async function runTests() {
  const records = new Map();
  let transactionCount = 0;
  let failOn = 0;

  mock.module("firebase/firestore", { namedExports: {
    collection: (_db, path) => path,
    doc: (_db, _path, id) => id,
    query: (_collection, ...filters) => filters,
    where: (field, _operator, value) => [field, value],
    getDocsFromServer: async (filters) => ({
      docs: [...records].filter(([, item]) => filters.every(([field, value]) => item[field] === value))
        .map(([id, item]) => ({ id, data: () => item })),
    }),
    runTransaction: async (_db, operation) => {
      if (++transactionCount === failOn) throw new Error("Connection lost");
      const writes = [];
      const result = await operation({
        get: async (id) => ({ id, data: () => records.get(id) }),
        update: (id, patch) => writes.push(() => records.set(id, { ...records.get(id), ...patch })),
        delete: (id) => writes.push(() => records.delete(id)),
      });
      writes.forEach((write) => write());
      return result;
    },
  } });

  const { applyReservationChange, loadOwnedSeries } = await import("../app/lib/reservation-management.ts");
  const db = {};
  const owner = "owner-a";
  const slot = (id, overrides = {}) => ({
    id, ownerUid: owner, seriesId: "series-a", createdAt: "original", cart: "Cart #1",
    date: "2026-12-15", period: 8, room: "250", ...overrides,
  });

  test("series loads across weeks and is scoped to the owner, series, and cart", async () => {
    records.clear();
    const first = slot("first");
    const later = slot("later", { date: "2027-01-12" });
    for (const item of [first, later, slot("different-owner", { ownerUid: "owner-b" }),
      slot("different-series", { seriesId: "series-b" }), slot("different-cart", { cart: "Cart #2" })]) {
      records.set(item.id, item);
    }
    assert.deepEqual(await loadOwnedSeries(db, first, owner), [first, later]);
    assert.deepEqual(await loadOwnedSeries(db, first, "owner-b"), []);
    assert.deepEqual(await loadOwnedSeries(db, slot("legacy", { seriesId: undefined }), owner), []);
  });

  test("room edits and cancellations leave replacement bookings untouched", async () => {
    records.clear();
    const original = slot("first");
    const ownReplacement = { ...slot("rebooked"), createdAt: "later", seriesId: "series-b" };
    const otherReplacement = { ...slot("taken"), ownerUid: "owner-b" };
    records.set(original.id, original);
    records.set(ownReplacement.id, ownReplacement);
    records.set(otherReplacement.id, otherReplacement);
    const targets = [original, slot("rebooked"), slot("taken"), slot("missing")];
    assert.equal(await applyReservationChange(db, targets, owner, { type: "room", room: "245" }, () => {}), 3);
    assert.deepEqual(records.get(original.id), { ...original, room: "245" });
    assert.equal(await applyReservationChange(db, targets, owner, { type: "cancel" }, () => {}), 3);
    assert.deepEqual([...records.values()], [ownReplacement, otherReplacement]);
  });

  test("retry after an interrupted large cancellation finishes the remaining slots safely", async () => {
    records.clear();
    transactionCount = 0;
    failOn = 2;
    const targets = Array.from({ length: 401 }, (_, index) => slot(`slot-${index}`));
    for (const item of targets) records.set(item.id, item);
    const progress = [];
    await assert.rejects(applyReservationChange(db, targets, owner, { type: "cancel" }, (count) => progress.push(count)), /Connection lost/);
    assert.deepEqual(progress, [400]);
    const replacement = slot("slot-0", { ownerUid: "owner-b" });
    records.set(replacement.id, replacement);
    assert.equal(await applyReservationChange(db, targets, owner, { type: "cancel" }, () => {}), 400);
    assert.deepEqual([...records.values()], [replacement]);
  });
}
