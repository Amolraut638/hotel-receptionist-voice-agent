import { formatDateTime, formatHoldCountdown, formatInr } from '../format';
import type { DashboardBooking } from '../types';

interface BookingsTableProps {
  bookings: DashboardBooking[];
  timeZone: string;
  nowMs: number;
  busyId: string | null;
  onConfirm: (id: string) => void;
}

const CONFIRMABLE_STATUSES = new Set([
  'REQUESTED',
  'CHANGE_REQUESTED',
  'CANCELLATION_REQUESTED',
  'STAFF_REVIEW',
]);

export function BookingsTable({
  bookings,
  timeZone,
  nowMs,
  busyId,
  onConfirm,
}: BookingsTableProps) {
  if (bookings.length === 0) {
    return <p className="empty-state">No booking requests yet.</p>;
  }

  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Ref</th>
            <th>Guest</th>
            <th>Stay</th>
            <th>Total</th>
            <th>Status</th>
            <th>Hold Expiry</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          {bookings.map((booking) => {
            const countdown = formatHoldCountdown(booking.hold_expires_at, nowMs);
            const canConfirm = CONFIRMABLE_STATUSES.has(booking.status) && !countdown.expired;

            return (
              <tr key={booking.id}>
                <td>
                  <strong>{booking.booking_ref}</strong>
                  <div className="sub">{formatDateTime(booking.created_at, timeZone)}</div>
                </td>
                <td>
                  <div>{booking.guest_name}</div>
                  <div className="sub">{booking.guest_phone}</div>
                </td>
                <td>
                  <div>
                    {booking.room_name} ({String(booking.rooms)}{' '}
                    {booking.rooms === 1 ? 'room' : 'rooms'}, {String(booking.guests)}{' '}
                    {booking.guests === 1 ? 'guest' : 'guests'})
                  </div>
                  <div className="sub">
                    {booking.check_in_date} to {booking.check_out_date} ({String(booking.nights)}n)
                  </div>
                </td>
                <td>{formatInr(booking.total_amount)}</td>
                <td>
                  <span className={`badge status-${booking.status.toLowerCase()}`}>
                    {booking.status}
                  </span>
                </td>
                <td>
                  {booking.status === 'CONFIRMED' ? (
                    <span className="sub">
                      Confirmed {formatDateTime(booking.confirmed_at, timeZone)}
                    </span>
                  ) : booking.status === 'EXPIRED' ? (
                    <span className="badge priority-high">Hold Expired</span>
                  ) : booking.hold_expires_at ? (
                    <div>
                      <div>{formatDateTime(booking.hold_expires_at, timeZone)}</div>
                      <div className={countdown.expired ? 'text-danger' : 'sub'}>
                        {countdown.label}
                      </div>
                    </div>
                  ) : (
                    '-'
                  )}
                </td>
                <td>
                  {canConfirm ? (
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={busyId === booking.id}
                      onClick={() => {
                        onConfirm(booking.id);
                      }}
                    >
                      {busyId === booking.id ? 'Confirming...' : 'Confirm'}
                    </button>
                  ) : (
                    <span className="sub">-</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
