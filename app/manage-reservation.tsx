import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Firestore } from "firebase/firestore";
import { applyReservationChange, loadOwnedSeries, type Booking, type ReservationChange } from "./lib/reservation-management";
import { formatDate } from "./lib/school-calendar";

type Props = {
  db: Firestore;
  booking: Booking;
  ownerUid: string;
  onClose: () => void;
  onComplete: (message: string) => void;
};

export function ManageReservation({ db, booking, ownerUid, onClose, onComplete }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [room, setRoom] = useState(booking.room);
  const [scope, setScope] = useState<"slot" | "series">("slot");
  const [series, setSeries] = useState<Booking[]>([]);
  const [seriesStatus, setSeriesStatus] = useState<"loading" | "ready" | "error">(booking.seriesId ? "loading" : "ready");
  const [seriesAttempt, setSeriesAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [processed, setProcessed] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    if (!booking.seriesId) return;
    let active = true;
    loadOwnedSeries(db, booking, ownerUid).then(
      (items) => {
        if (!active) return;
        setSeries(items);
        setSeriesStatus("ready");
      },
      () => {
        if (active) setSeriesStatus("error");
      },
    );
    return () => { active = false; };
  }, [db, booking, ownerUid, seriesAttempt]);

  const seriesDates = [...new Set(series.map((item) => item.date))].sort();
  const targets = scope === "series" ? series : [booking];
  const targetLabel = scope === "series"
    ? `all ${targets.length} slots in this series (${formatDate(seriesDates[0])} to ${formatDate(seriesDates[seriesDates.length - 1])})`
    : `${booking.cart} on ${formatDate(booking.date)}, period ${booking.period}`;

  async function save(change: ReservationChange) {
    if (saving || targets.length === 0) return;
    setError("");
    if (change.type === "room" && !change.room) {
      setError("Enter the room where you’ll use the cart.");
      return;
    }
    if (change.type === "cancel" && !window.confirm(`Cancel ${targetLabel}?`)) return;

    setSaving(true);
    setProcessed(0);
    let completed = 0;
    try {
      const skipped = await applyReservationChange(db, targets, ownerUid, change, (count) => {
        completed = count;
        setProcessed(count);
      });
      const count = targets.length - skipped;
      const verb = change.type === "cancel" ? "Canceled" : `Saved room ${change.room} for`;
      const summary = count ? `${verb} ${count} ${count === 1 ? "slot" : "slots"}.` : "No active slots were changed.";
      onComplete(`${summary}${skipped ? ` ${skipped} ${skipped === 1 ? "slot was" : "slots were"} already removed or rebooked.` : ""}`);
    } catch {
      setError(completed
        ? `Processed ${completed} of ${targets.length} slots before the operation stopped. Repeat the same action to finish the remaining slots.`
        : "We couldn’t confirm the change. Try again.");
    } finally {
      setSaving(false);
    }
  }

  function saveRoom(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void save({ type: "room", room: room.trim() });
  }

  return (
    <dialog
      ref={dialog}
      className="booking-modal manage-reservation"
      aria-labelledby="manage-reservation-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!saving) onClose();
      }}
    >
      <h2 id="manage-reservation-title">Manage reservation</h2>
      <p className="modal-intro">{booking.cart} · {formatDate(booking.date)} · Period {booking.period}</p>
      <form onSubmit={saveRoom}>
        {series.length > 1 && (
          <label>
            Apply changes to
            <select value={scope} disabled={saving} onChange={(event) => {
              setScope(event.target.value === "series" ? "series" : "slot");
              setError("");
            }}>
              <option value="slot">This slot only</option>
              <option value="series">Entire series ({series.length} slots)</option>
            </select>
          </label>
        )}
        {scope === "series" && (
          <p className="reservation-summary">
            {formatDate(seriesDates[0])} to {formatDate(seriesDates[seriesDates.length - 1])} · {seriesDates.length} dates · {series.length} slots, including any past slots
          </p>
        )}
        {seriesStatus === "loading" && <p role="status">Checking for other slots in this series…</p>}
        {seriesStatus === "error" && (
          <p className="form-error" role="alert">
            Couldn’t load the series. {" "}
            <button type="button" disabled={saving} onClick={() => {
              setSeriesStatus("loading");
              setSeriesAttempt((attempt) => attempt + 1);
            }}>Retry</button>
          </p>
        )}
        <label>
          Room where you’ll use the cart
          <input value={room} onChange={(event) => setRoom(event.target.value)} maxLength={12} disabled={saving} required autoFocus />
        </label>
        {error && <p className="form-error" role="alert">{error}</p>}
        {saving && <p role="status">Processing {processed} of {targets.length} slots…</p>}
        <div className="modal-actions">
          <button className="cancel-button" type="button" disabled={saving} onClick={onClose}>Close</button>
          <button className="cancel-button danger-button" type="button" disabled={saving} onClick={() => void save({ type: "cancel" })}>
            {scope === "series" ? "Cancel series" : "Cancel slot"}
          </button>
          <button className="reserve-button" type="submit" disabled={saving}>Save room</button>
        </div>
      </form>
    </dialog>
  );
}
