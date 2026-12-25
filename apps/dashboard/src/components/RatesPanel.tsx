import { useState, type SubmitEvent } from 'react';
import { formatInr } from '../format';
import type { DashboardDailyRate, DashboardRatesPayload, UpdateRatesPayload } from '../types';

interface RatesPanelProps {
  payload: DashboardRatesPayload | null;
  busy: boolean;
  onChangeRange: (startDate: string, days: number) => Promise<void>;
  onSaveRate: (payload: UpdateRatesPayload) => Promise<boolean>;
}

interface EditorState {
  roomTypeId: string;
  roomName: string;
  startDate: string;
  endDate: string;
  rate: string;
  floorRate: string;
  bargainStep: string;
  totalRooms: string;
  bookedRoomsHint: number;
  isClosed: boolean;
}

export function RatesPanel({ payload, busy, onChangeRange, onSaveRate }: RatesPanelProps) {
  const [selectedRoomFilter, setSelectedRoomFilter] = useState<string>('all');
  const [rangeStart, setRangeStart] = useState<string>(payload?.start_date ?? '');
  const [rangeDays, setRangeDays] = useState<string>(String(payload?.days ?? 14));
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  if (!payload) {
    return <p className="empty-state">Loading room rates and availability...</p>;
  }

  const effectiveStartDate = rangeStart || payload.start_date;
  const filteredRates =
    selectedRoomFilter === 'all'
      ? payload.rates
      : payload.rates.filter((row) => row.room_type_id === selectedRoomFilter);

  function startEdit(row: DashboardDailyRate): void {
    setFormError(null);
    setEditor({
      roomTypeId: row.room_type_id,
      roomName: `${row.room_name} (${row.room_code})`,
      startDate: row.date,
      endDate: row.date,
      rate: String(row.rate),
      floorRate: String(row.floor_rate),
      bargainStep: String(row.bargain_step),
      totalRooms: String(row.total_rooms),
      bookedRoomsHint: row.booked_rooms,
      isClosed: row.is_closed,
    });
  }

  function handleFilterSubmit(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    const daysNum = Number(rangeDays);
    if (!Number.isInteger(daysNum) || daysNum < 1 || daysNum > 31) {
      return;
    }
    void onChangeRange(effectiveStartDate, daysNum);
  }

  async function handleSaveSubmit(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!editor) return;
    setFormError(null);

    const rateNum = Number(editor.rate);
    const floorNum = Number(editor.floorRate);
    const stepNum = Number(editor.bargainStep);
    const totalNum = Number(editor.totalRooms);

    if (!Number.isFinite(rateNum) || rateNum < 0) {
      setFormError('Rate cannot be negative.');
      return;
    }
    if (!Number.isFinite(floorNum) || floorNum < 0) {
      setFormError('Floor price cannot be negative.');
      return;
    }
    if (Math.round(floorNum * 100) > Math.round(rateNum * 100)) {
      setFormError('Floor price cannot exceed room rate.');
      return;
    }
    if (!Number.isFinite(stepNum) || stepNum < 0) {
      setFormError('Bargain step cannot be negative.');
      return;
    }
    if (!Number.isInteger(totalNum) || totalNum < 0) {
      setFormError('Total rooms must be a non-negative whole number.');
      return;
    }
    if (totalNum < editor.bookedRoomsHint) {
      setFormError(
        `Total rooms (${String(totalNum)}) cannot drop below rooms already booked (${String(editor.bookedRoomsHint)}).`,
      );
      return;
    }
    if (editor.endDate < editor.startDate) {
      setFormError('End date must be on or after start date.');
      return;
    }

    const saved = await onSaveRate({
      room_type_id: editor.roomTypeId,
      start_date: editor.startDate,
      end_date: editor.endDate,
      rate: rateNum,
      floor_rate: floorNum,
      bargain_step: stepNum,
      total_rooms: totalNum,
      is_closed: editor.isClosed,
    });

    if (saved) {
      setEditor(null);
    }
  }

  return (
    <div className="section-stack">
      <div className="panel-section">
        <div className="section-head">
          <div>
            <h2>Date-Wise Rates, Floor Prices & Availability</h2>
            <p className="muted">
              Floor prices are restricted to logged-in staff of this hotel. Edits apply to new
              quotes only and never alter existing quotes or bookings.
            </p>
          </div>
          <form className="inline-controls" onSubmit={handleFilterSubmit}>
            <label className="inline-field">
              <span>From</span>
              <input
                type="date"
                value={effectiveStartDate}
                onChange={(e) => {
                  setRangeStart(e.target.value);
                }}
              />
            </label>
            <label className="inline-field">
              <span>Days</span>
              <select
                value={rangeDays}
                onChange={(e) => {
                  setRangeDays(e.target.value);
                }}
              >
                <option value="7">7 days</option>
                <option value="14">14 days</option>
                <option value="30">30 days</option>
              </select>
            </label>
            <label className="inline-field">
              <span>Room</span>
              <select
                value={selectedRoomFilter}
                onChange={(e) => {
                  setSelectedRoomFilter(e.target.value);
                }}
              >
                <option value="all">All rooms</option>
                {payload.room_types.map((room) => (
                  <option key={room.id} value={room.id}>
                    {room.name} ({room.code})
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" className="btn-secondary" disabled={busy}>
              Load Window
            </button>
          </form>
        </div>
      </div>

      {editor ? (
        <form
          className="editor-card"
          onSubmit={(e) => {
            void handleSaveSubmit(e);
          }}
        >
          <div className="editor-head">
            <h3>Edit Rate & Inventory — {editor.roomName}</h3>
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={() => {
                setEditor(null);
              }}
            >
              Cancel
            </button>
          </div>
          <div className="editor-grid">
            <label className="field">
              <span>Start Date</span>
              <input
                type="date"
                required
                value={editor.startDate}
                onChange={(e) => {
                  setEditor({ ...editor, startDate: e.target.value });
                }}
              />
            </label>
            <label className="field">
              <span>End Date (inclusive)</span>
              <input
                type="date"
                required
                value={editor.endDate}
                onChange={(e) => {
                  setEditor({ ...editor, endDate: e.target.value });
                }}
              />
            </label>
            <label className="field">
              <span>Nightly Rate (INR)</span>
              <input
                type="number"
                min="0"
                step="1"
                required
                value={editor.rate}
                onChange={(e) => {
                  setEditor({ ...editor, rate: e.target.value });
                }}
              />
            </label>
            <label className="field">
              <span>Floor Price (INR, Staff Only)</span>
              <input
                type="number"
                min="0"
                step="1"
                required
                value={editor.floorRate}
                onChange={(e) => {
                  setEditor({ ...editor, floorRate: e.target.value });
                }}
              />
            </label>
            <label className="field">
              <span>Bargain Step (INR)</span>
              <input
                type="number"
                min="0"
                step="1"
                required
                value={editor.bargainStep}
                onChange={(e) => {
                  setEditor({ ...editor, bargainStep: e.target.value });
                }}
              />
            </label>
            <label className="field">
              <span>Total Rooms (min {String(editor.bookedRoomsHint)} booked)</span>
              <input
                type="number"
                min={editor.bookedRoomsHint}
                step="1"
                required
                value={editor.totalRooms}
                onChange={(e) => {
                  setEditor({ ...editor, totalRooms: e.target.value });
                }}
              />
            </label>
          </div>
          <label className="filter-toggle editor-checkbox">
            <input
              type="checkbox"
              checked={editor.isClosed}
              onChange={(e) => {
                setEditor({ ...editor, isClosed: e.target.checked });
              }}
            />
            <span>Close this room for the selected dates</span>
          </label>
          {formError ? (
            <div className="alert-error" role="alert">
              {formError}
            </div>
          ) : null}
          <div className="editor-actions">
            <button type="submit" className="btn-primary" disabled={busy}>
              {busy ? 'Saving...' : 'Save Rate Changes'}
            </button>
          </div>
        </form>
      ) : null}

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Room Type</th>
              <th>Rate</th>
              <th>Floor (Staff Only)</th>
              <th>Bargain Step</th>
              <th>Booked</th>
              <th>Total Rooms</th>
              <th>Available</th>
              <th>Status</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {filteredRates.map((row) => (
              <tr key={`${row.room_type_id}:${row.date}`}>
                <td>
                  <strong>{row.date}</strong>
                  {row.has_override ? <div className="sub">Custom date</div> : null}
                </td>
                <td>
                  <div>{row.room_name}</div>
                  <div className="sub">{row.room_code}</div>
                </td>
                <td>{formatInr(row.rate)}</td>
                <td>
                  <strong>{formatInr(row.floor_rate)}</strong>
                </td>
                <td>{formatInr(row.bargain_step)}</td>
                <td>{String(row.booked_rooms)}</td>
                <td>{String(row.total_rooms)}</td>
                <td>{String(row.available_rooms)}</td>
                <td>
                  <span
                    className={`badge ${
                      row.is_closed
                        ? 'status-cancelled'
                        : row.available_rooms > 0
                          ? 'status-confirmed'
                          : 'priority-high'
                    }`}
                  >
                    {row.is_closed ? 'CLOSED' : row.available_rooms > 0 ? 'OPEN' : 'SOLD OUT'}
                  </span>
                </td>
                <td>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={busy}
                    onClick={() => {
                      startEdit(row);
                    }}
                  >
                    Edit
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
