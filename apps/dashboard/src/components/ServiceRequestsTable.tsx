import { formatDateTime, humanizeLabel } from '../format';
import type { DashboardServiceRequest } from '../types';

interface ServiceRequestsTableProps {
  requests: DashboardServiceRequest[];
  timeZone: string;
  busyId: string | null;
  onResolve: (id: string) => void;
}

export function ServiceRequestsTable({
  requests,
  timeZone,
  busyId,
  onResolve,
}: ServiceRequestsTableProps) {
  if (requests.length === 0) {
    return <p className="empty-state">No service requests yet.</p>;
  }

  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Priority</th>
            <th>Type</th>
            <th>Details</th>
            <th>Guest</th>
            <th>Status</th>
            <th>Created</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          {requests.map((item) => {
            const canResolve = item.status === 'OPEN' || item.status === 'IN_PROGRESS';

            return (
              <tr key={item.id}>
                <td>
                  <span className={`badge priority-${item.priority.toLowerCase()}`}>
                    {item.priority}
                  </span>
                </td>
                <td>
                  <strong>{humanizeLabel(item.type)}</strong>
                  {item.booking_ref ? <div className="sub">Ref: {item.booking_ref}</div> : null}
                  {item.requested_for ? <div className="sub">For: {item.requested_for}</div> : null}
                </td>
                <td className="details-cell">{item.details}</td>
                <td>
                  <div>{item.caller_name ?? '-'}</div>
                  <div className="sub">{item.caller_phone ?? '-'}</div>
                  {item.room_number ? <div className="sub">Room {item.room_number}</div> : null}
                </td>
                <td>
                  <span className={`badge status-${item.status.toLowerCase()}`}>{item.status}</span>
                </td>
                <td className="sub">{formatDateTime(item.created_at, timeZone)}</td>
                <td>
                  {canResolve ? (
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={busyId === item.id}
                      onClick={() => {
                        onResolve(item.id);
                      }}
                    >
                      {busyId === item.id ? 'Saving...' : 'Mark Resolved'}
                    </button>
                  ) : (
                    <span className="sub">{humanizeLabel(item.status)}</span>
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
