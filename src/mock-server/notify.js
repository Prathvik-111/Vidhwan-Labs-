// In-app notifications for the mock API (mirrors backend/app/core/notify.py).
import { clock, getDb } from "./db.js";
import { uuid } from "../shared/validation.js";

export function notifyUsers(userIds, kind, title, body = null, link = null) {
  const db = getDb();
  db.notifications ??= [];
  for (const userId of new Set(userIds)) db.notifications.push({ id: uuid(), userId, kind, title, body, link, readAt: null, createdAt: clock.iso() });
}
