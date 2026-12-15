import {
  collection,
  doc,
  getDocsFromServer,
  query,
  runTransaction,
  where,
  type Firestore,
} from "firebase/firestore";

export type Cart = "Cart #1" | "Cart #2";

export type Booking = {
  id: string;
  date: string;
  period: number;
  cart: Cart;
  room: string;
  teacherName: string;
  teacherEmail: string;
  ownerUid: string;
  createdAt: string;
  seriesId?: string;
};

export type ReservationChange = { type: "room"; room: string } | { type: "cancel" };

export async function loadOwnedSeries(db: Firestore, booking: Booking, ownerUid: string) {
  if (!booking.seriesId || booking.ownerUid !== ownerUid) return [];

  const snapshot = await getDocsFromServer(query(
    collection(db, "bookings"),
    where("ownerUid", "==", ownerUid),
    where("seriesId", "==", booking.seriesId),
  ));
  return snapshot.docs
    .map((item) => ({ ...item.data(), id: item.id }) as Booking)
    .filter((item) => item.cart === booking.cart);
}

export function isSameBooking(current: Booking, expected: Booking, ownerUid: string) {
  return current.id === expected.id
    && current.ownerUid === ownerUid
    && expected.ownerUid === ownerUid
    && current.seriesId === expected.seriesId
    && current.createdAt === expected.createdAt
    && current.cart === expected.cart
    && current.date === expected.date
    && current.period === expected.period;
}

export async function applyReservationChange(
  db: Firestore,
  targets: Booking[],
  ownerUid: string,
  change: ReservationChange,
  onProgress: (processed: number) => void,
) {
  // Recheck identity inside the transaction because a canceled slot can be rebooked
  // under the same document ID while the dialog is open or while a request retries.
  const groupSize = 400;
  let skipped = 0;
  for (let offset = 0; offset < targets.length; offset += groupSize) {
    const group = targets.slice(offset, offset + groupSize);
    skipped += await runTransaction(db, async (transaction) => {
      const refs = group.map((booking) => doc(db, "bookings", booking.id));
      const snapshots = await Promise.all(refs.map((ref) => transaction.get(ref)));
      let missingOrReplaced = 0;
      snapshots.forEach((snapshot, index) => {
        const current = snapshot.data();
        if (!current || !isSameBooking({ ...current, id: snapshot.id } as Booking, group[index], ownerUid)) {
          missingOrReplaced++;
          return;
        }
        if (change.type === "cancel") transaction.delete(refs[index]);
        else if (current.room !== change.room) transaction.update(refs[index], { room: change.room });
      });
      return missingOrReplaced;
    });
    onProgress(offset + group.length);
  }
  return skipped;
}
