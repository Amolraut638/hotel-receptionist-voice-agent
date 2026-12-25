import { useState, type SubmitEvent } from 'react';
import { formatDateTime } from '../format';
import type { DashboardFaq, DashboardFaqsPayload, UpsertFaqPayload } from '../types';

interface FaqsPanelProps {
  payload: DashboardFaqsPayload | null;
  timeZone: string;
  busy: boolean;
  onCreateFaq: (data: UpsertFaqPayload) => Promise<boolean>;
  onUpdateFaq: (id: string, data: UpsertFaqPayload) => Promise<boolean>;
  onDeleteFaq: (id: string) => Promise<void>;
}

interface FaqFormState {
  mode: 'create' | 'edit';
  id: string | null;
  topic: string;
  keywordsText: string;
  question: string;
  answer: string;
  isActive: boolean;
}

export function FaqsPanel({
  payload,
  timeZone,
  busy,
  onCreateFaq,
  onUpdateFaq,
  onDeleteFaq,
}: FaqsPanelProps) {
  const [form, setForm] = useState<FaqFormState | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  if (!payload) {
    return <p className="empty-state">Loading hotel FAQs...</p>;
  }

  function openNewForm(): void {
    setFormError(null);
    setForm({
      mode: 'create',
      id: null,
      topic: '',
      keywordsText: '',
      question: '',
      answer: '',
      isActive: true,
    });
  }

  function openEditForm(faq: DashboardFaq): void {
    setFormError(null);
    setForm({
      mode: 'edit',
      id: faq.id,
      topic: faq.topic,
      keywordsText: faq.keywords.join(', '),
      question: faq.question,
      answer: faq.answer,
      isActive: faq.is_active,
    });
  }

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!form) return;
    setFormError(null);

    const keywords = form.keywordsText
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);

    if (form.topic.trim().length < 2) {
      setFormError('Topic must be at least 2 characters.');
      return;
    }
    if (form.question.trim().length < 3 || form.answer.trim().length < 3) {
      setFormError('Question and answer must each be at least 3 characters.');
      return;
    }

    const requestBody: UpsertFaqPayload = {
      topic: form.topic.trim(),
      keywords,
      question: form.question.trim(),
      answer: form.answer.trim(),
      is_active: form.isActive,
    };

    const saved =
      form.mode === 'create'
        ? await onCreateFaq(requestBody)
        : form.id
          ? await onUpdateFaq(form.id, requestBody)
          : false;

    if (saved) {
      setForm(null);
    }
  }

  return (
    <div className="section-stack">
      <div className="panel-section">
        <div className="section-head">
          <div>
            <h2>Hotel FAQs & Verified Facts</h2>
            <p className="muted">
              Core facts ({payload.hotel_facts.city} · Check-in {payload.hotel_facts.check_in_time}{' '}
              / Check-out {payload.hotel_facts.check_out_time} · {payload.hotel_facts.timezone}) are
              answered directly alongside active FAQs below.
            </p>
          </div>
          <button type="button" className="btn-primary" disabled={busy} onClick={openNewForm}>
            Add FAQ
          </button>
        </div>
      </div>

      {form ? (
        <form
          className="editor-card"
          onSubmit={(e) => {
            void handleSubmit(e);
          }}
        >
          <div className="editor-head">
            <h3>{form.mode === 'create' ? 'Add New FAQ' : 'Edit FAQ'}</h3>
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={() => {
                setForm(null);
              }}
            >
              Cancel
            </button>
          </div>
          <div className="editor-grid">
            <label className="field">
              <span>Topic Slug (e.g. breakfast, airport_pickup)</span>
              <input
                type="text"
                required
                value={form.topic}
                onChange={(e) => {
                  setForm({ ...form, topic: e.target.value });
                }}
              />
            </label>
            <label className="field">
              <span>Keywords (comma separated)</span>
              <input
                type="text"
                value={form.keywordsText}
                placeholder="breakfast, nashta, buffet"
                onChange={(e) => {
                  setForm({ ...form, keywordsText: e.target.value });
                }}
              />
            </label>
          </div>
          <label className="field editor-full">
            <span>Question</span>
            <input
              type="text"
              required
              value={form.question}
              onChange={(e) => {
                setForm({ ...form, question: e.target.value });
              }}
            />
          </label>
          <label className="field editor-full">
            <span>Verified Answer (spoken by the voice agent)</span>
            <textarea
              rows={3}
              required
              value={form.answer}
              onChange={(e) => {
                setForm({ ...form, answer: e.target.value });
              }}
            />
          </label>
          <label className="filter-toggle editor-checkbox">
            <input
              type="checkbox"
              checked={form.isActive}
              onChange={(e) => {
                setForm({ ...form, isActive: e.target.checked });
              }}
            />
            <span>Active (enabled for live calls)</span>
          </label>
          {formError ? (
            <div className="alert-error" role="alert">
              {formError}
            </div>
          ) : null}
          <div className="editor-actions">
            <button type="submit" className="btn-primary" disabled={busy}>
              {busy ? 'Saving...' : 'Save FAQ'}
            </button>
          </div>
        </form>
      ) : null}

      {payload.faqs.length === 0 ? (
        <p className="empty-state">No hotel FAQs added yet.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Topic</th>
                <th>Question & Keywords</th>
                <th>Answer</th>
                <th>Status</th>
                <th>Updated</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {payload.faqs.map((faq) => (
                <tr key={faq.id}>
                  <td>
                    <strong>{faq.topic}</strong>
                  </td>
                  <td>
                    <div>{faq.question}</div>
                    {faq.keywords.length > 0 ? (
                      <div className="sub">Keywords: {faq.keywords.join(', ')}</div>
                    ) : null}
                  </td>
                  <td className="details-cell">{faq.answer}</td>
                  <td>
                    <span
                      className={`badge ${faq.is_active ? 'status-confirmed' : 'status-cancelled'}`}
                    >
                      {faq.is_active ? 'ACTIVE' : 'DISABLED'}
                    </span>
                  </td>
                  <td className="sub">{formatDateTime(faq.updated_at, timeZone)}</td>
                  <td>
                    <div className="row-actions">
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={busy}
                        onClick={() => {
                          openEditForm(faq);
                        }}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={busy}
                        onClick={() => {
                          void onDeleteFaq(faq.id);
                        }}
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
