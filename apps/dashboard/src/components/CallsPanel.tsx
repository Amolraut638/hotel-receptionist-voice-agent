import { formatDateTime, formatDurationSeconds } from '../format';
import type { DashboardCallTranscript } from '../types';

interface CallsPanelProps {
  calls: DashboardCallTranscript[];
  timeZone: string;
}

export function CallsPanel({ calls, timeZone }: CallsPanelProps) {
  if (calls.length === 0) {
    return (
      <p className="empty-state">
        No call transcripts received yet. Configure Bolna&apos;s webhook URL to receive post-call
        transcripts.
      </p>
    );
  }

  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Call Time</th>
            <th>Call ID</th>
            <th>Status</th>
            <th>Duration</th>
            <th>Transcript (Masked Phones)</th>
          </tr>
        </thead>
        <tbody>
          {calls.map((call) => (
            <tr key={call.id}>
              <td>{formatDateTime(call.call_time, timeZone)}</td>
              <td>
                <code className="call-id">{call.bolna_call_id}</code>
              </td>
              <td>
                <span
                  className={`badge ${
                    call.status === 'completed'
                      ? 'status-confirmed'
                      : call.status === 'failed' || call.status === 'error'
                        ? 'priority-high'
                        : 'priority-normal'
                  }`}
                >
                  {call.status.toUpperCase()}
                </span>
              </td>
              <td>{formatDurationSeconds(call.duration_seconds)}</td>
              <td className="transcript-cell">
                {call.transcript.length > 0 ? (
                  <pre className="transcript-box">{call.transcript}</pre>
                ) : (
                  <span className="sub">Transcript pending completion</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
