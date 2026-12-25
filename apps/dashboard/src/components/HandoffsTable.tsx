import { formatDateTime, humanizeLabel } from '../format';
import type { DashboardHandoff } from '../types';

interface HandoffsTableProps {
  handoffs: DashboardHandoff[];
  timeZone: string;
  busyId: string | null;
  onResolve: (id: string) => void;
}

export function HandoffsTable({ handoffs, timeZone, busyId, onResolve }: HandoffsTableProps) {
  if (handoffs.length === 0) {
    return <p className="empty-state">No staff handoffs yet.</p>;
  }

  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Priority</th>
            <th>Category</th>
            <th>Details</th>
            <th>Caller</th>
            <th>Status</th>
            <th>Created</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          {handoffs.map((handoff) => {
            const isResolved = handoff.status === 'RESOLVED';

            return (
              <tr key={handoff.id}>
                <td>
                  <span className={`badge priority-${handoff.priority.toLowerCase()}`}>
                    {handoff.priority}
                  </span>
                </td>
                <td>
                  <strong>{humanizeLabel(handoff.category)}</strong>
                  {handoff.booking_ref ? (
                    <div className="sub">Ref: {handoff.booking_ref}</div>
                  ) : null}
                </td>
                <td className="details-cell">{handoff.details}</td>
                <td>
                  <div>{handoff.caller_name ?? '-'}</div>
                  <div className="sub">{handoff.caller_phone ?? '-'}</div>
                  {handoff.room_number ? (
                    <div className="sub">Room {handoff.room_number}</div>
                  ) : null}
                </td>
                <td>
                  <span className={`badge status-${handoff.status.toLowerCase()}`}>
                    {handoff.status}
                  </span>
                </td>
                <td className="sub">{formatDateTime(handoff.created_at, timeZone)}</td>
                <td>
                  {!isResolved ? (
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={busyId === handoff.id}
                      onClick={() => {
                        onResolve(handoff.id);
                      }}
                    >
                      {busyId === handoff.id ? 'Saving...' : 'Mark Resolved'}
                    </button>
                  ) : (
                    <span className="sub">Resolved</span>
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
